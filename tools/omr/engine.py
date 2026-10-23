import hashlib
import io
import json
import os
import shutil
import threading
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
PINS = json.loads((HERE / 'pins.json').read_text(encoding='utf-8'))
DPI = 300
LONG_SIDE = 7000
MAX_PIXELS = 60_000_000
PDFIUM = threading.Lock()   # PDFium is not thread-safe


class InputError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class EngineError(Exception):
    pass


class Cancelled(Exception):
    pass


@dataclass
class Doc:
    count: int
    data: bytes
    image: bool = False
    pdf: object = None
    script: dict = field(default_factory=dict)


def sniff(data, ctype):
    if ctype == 'application/pdf':
        if b'%PDF-' not in data[:1024]:
            raise InputError(422, 'the PDF could not be opened (damaged, or not a PDF)')
        return 'pdf'
    if data[:8] == b'\x89PNG\r\n\x1a\n' if ctype == 'image/png' else data[:3] == b'\xff\xd8\xff':
        return 'image'
    raise InputError(422, 'the image could not be opened (damaged, or not a PNG or JPEG)')


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


class Copisteria:
    version = PINS['copisteria']['version']
    commit = PINS['copisteria']['commit'][:7]
    detector = '28m'

    def __init__(self, models):
        self.models = Path(models)
        self.check = '2m' if (self.models / PINS['models']['2m']['file']).exists() else None
        self.threads = max(1, (os.cpu_count() or 2) // 2)
        self.device = self._expected_device()
        self.loaded = False
        self.small = None

    def _expected_device(self):
        from importlib import metadata
        try:
            cuda_build = '+cu' in metadata.version('torch')
        except metadata.PackageNotFoundError:
            return 'cpu'
        hidden = os.environ.get('CUDA_VISIBLE_DEVICES') in ('', '-1')
        return 'cuda' if cuda_build and not hidden and shutil.which('nvidia-smi') else 'cpu'

    def _weights(self, name):
        pin = PINS['models'][name]
        path = self.models / pin['file']
        # torch.load unpickles, so only the pinned files
        if not path.exists() or sha256(path) != pin['sha256']:
            raise EngineError(f'{pin["file"]} is missing or damaged: run tools\\omr\\setup-helper.cmd again')
        return path

    def load(self, warnings, poll=lambda: None):
        self.poll = poll
        if self.loaded:
            return
        evidence, main = self._weights('evidence'), self._weights(self.detector)
        for var in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS'):
            os.environ.setdefault(var, str(self.threads))
        import torch
        poll()
        # copisteria would import it during page 1, and it takes seconds
        import torchvision.ops  # noqa: F401
        poll()
        from copisteria import detect, read, write
        from copisteria.revise import read_revised
        from copisteria.vision.page.staves import find_staves
        torch.set_num_threads(self.threads)
        self.torch, self.det, self.write, self.read_revised, self.find_staves = torch, detect, write, read_revised, find_staves
        # measured faster on the CPU than on the GPU
        self.model = read.load_model(str(evidence), 'cpu')
        self.device = 'cuda' if torch.cuda.is_available() else 'cpu'
        if self.device == 'cpu' and torch.version.cuda:
            warnings.append('no usable GPU (CUDA is unavailable), reading on the CPU, which is slower')
        poll()
        try:
            self.main = detect.Detector(str(main), self.device)
        except Exception as e:
            if self.device != 'cuda':
                raise
            self._to_cpu(e, warnings)
        # lets a cancel land inside a pass, one takes 12-25 s on the CPU
        torch.nn.modules.module.register_module_forward_pre_hook(lambda *_: self.poll())
        self.loaded = True

    def _to_cpu(self, error, warnings):
        warnings.append(f'the GPU failed ({str(error).splitlines()[0][:120]}), reading on the CPU, which is slower')
        self.device = 'cpu'
        self.main = self.det.Detector(str(self._weights(self.detector)), 'cpu')
        self.small = None
        self.torch.cuda.empty_cache()

    def _small(self):
        if self.small is None:
            self.small = self.det.Detector(str(self._weights('2m')), self.device)
        return self.small

    def open(self, data, ctype):
        if sniff(data, ctype) == 'image':
            from PIL import Image
            try:
                with Image.open(io.BytesIO(data)) as im:
                    w, h = im.size
            except Exception:
                raise InputError(422, 'the image could not be opened (damaged, or not a PNG or JPEG)')
            if w * h > MAX_PIXELS:
                raise InputError(422, f'the image is too large ({w} x {h} pixels)')
            return Doc(1, data, image=True)
        import pypdfium2 as pdfium
        with PDFIUM:
            try:
                pdf = pdfium.PdfDocument(data)
            except pdfium.PdfiumError as e:
                if e.err_code == pdfium.raw.FPDF_ERR_PASSWORD:
                    raise InputError(422, 'the PDF is password-protected')
                raise InputError(422, 'the PDF could not be opened (damaged, or not a PDF)')
            count = len(pdf)
        if not count:
            raise InputError(422, 'the PDF could not be opened (damaged, or not a PDF)')
        return Doc(count, data, pdf=pdf)

    def kinds(self, doc, numbers):
        if doc.image:
            return ['image']
        import pypdfium2.raw as raw
        out = []
        with PDFIUM:
            for n in numbers:
                page = doc.pdf[n - 1]
                types = {o.type for o in page.get_objects()}
                page.close()
                # scans can carry invisible OCR text, so text alone proves nothing
                out.append('scan' if raw.FPDF_PAGEOBJ_IMAGE in types and raw.FPDF_PAGEOBJ_PATH not in types else 'vector')
        return out

    def close(self, doc):
        if doc.pdf is not None:
            with PDFIUM:
                doc.pdf.close()

    def _image(self, doc, number):
        from PIL import Image, ImageOps
        if doc.image:
            with Image.open(io.BytesIO(doc.data)) as im:
                return ImageOps.exif_transpose(im).convert('L')
        with PDFIUM:
            page = doc.pdf[number - 1]
            scale = min(DPI / 72, LONG_SIDE / max(page.get_size()))
            im = page.render(scale=scale, grayscale=True).to_pil()
            page.close()
        return im

    def _detect(self, det, im, step):
        # copisteria's pipeline.detections without its page cache and a new Detector per page
        d = self.det
        ink = self.find_staves(im).spacing
        arr, s = det.prepare(im, 2048)
        first = det.run_array(arr, s)
        size = d.imgsz_for(d.staff_space(ink, d.measure_space(first)), max(im.size))
        if size == 2048:
            return first
        step('detect')
        arr, s = det.prepare(im, size)
        return det.run_array(arr, s)

    def _transcribe(self, small, im, step, warnings):
        det = self._small() if small else self.main
        try:
            dets = self._detect(det, im, step)
        except Exception as e:
            if self.device != 'cuda' or not ('CUDA' in str(e) or isinstance(e, self.torch.cuda.OutOfMemoryError)):
                raise
            self._to_cpu(e, warnings)
            dets = self._detect(self._small() if small else self.main, im, step)
        step('read')
        rd = self.read_revised(dets, im.width, im.height, self.model, device='cpu', attention=False, image=im)
        step('write')
        return self.write.write(rd, texts=None, image=im)

    def read(self, doc, number, check, step, warnings):
        step('render')
        im = self._image(doc, number)
        step('detect')
        xml = self._transcribe(False, im, step, warnings)
        if not (check and self.check):
            return xml, None
        step('check')
        try:
            return xml, self._transcribe(True, im, lambda _: step('check'), warnings)
        except Cancelled:
            raise
        except Exception as e:
            warnings.append(f'page {number}: the check reading failed ({type(e).__name__}: {str(e)[:120]})')
            return xml, None

    def release(self):
        if self.loaded and self.device == 'cuda':
            self.torch.cuda.empty_cache()
