import argparse
import json
import queue
import re
import socket
import socketserver
import statistics
import sys
import threading
import time
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # -I keeps the script's own folder off sys.path

from engine import Cancelled, Copisteria, EngineError, InputError  # noqa: E402
from score import join, page_stats  # noqa: E402

PORT = 47831
MAX_PAGES = 60
MAX_BYTES = 100 * 2**20
TYPES = {'application/pdf', 'image/png', 'image/jpeg'}
SUFFIXES = {'.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'}
LOOPBACK = re.compile(r'https?://(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?')
KEEP = 8


def log(msg):
    print(time.strftime('%H:%M:%S'), msg, flush=True)


def select(spec, count, limit=None):
    if spec:
        m = re.fullmatch(r'(\d+)(?:-(\d+))?', spec)
        if not m or int(m[1]) < 1 or int(m[2] or m[1]) < int(m[1]):
            raise InputError(400, 'pages must look like 3 or 2-5')
        if int(m[2] or m[1]) > count:
            raise InputError(422, f'the file has only {count} page{"" if count == 1 else "s"}')
        numbers = list(range(int(m[1]), int(m[2] or m[1]) + 1))
    else:
        numbers = list(range(1, count + 1))
    if limit and len(numbers) > limit:
        raise InputError(422, f'{len(numbers)} pages is more than {limit} at a time: choose a page range')
    return numbers


class Job:
    def __init__(self, doc, numbers, kinds, check):
        self.id = uuid.uuid4().hex[:12]
        self.doc, self.numbers, self.kinds, self.check = doc, numbers, kinds, check
        self.state = 'queued'
        self.page = self.done = 0
        self.stage = None
        self.t0 = self.t1 = self.page_t0 = None
        self.marks = []
        self.pages = []
        self.timings = []
        self.warnings = []
        self.error = None
        self.result = None
        self.cancel = threading.Event()

    def poll(self):
        if self.cancel.is_set():
            raise Cancelled

    def step(self, stage):
        self.poll()
        self.stage = stage
        self.marks.append((stage, time.monotonic()))

    def status(self):
        now = time.monotonic()
        eta = None
        if self.state == 'done':
            eta = 0.0
        elif self.state == 'running' and self.pages:
            left = statistics.fmean(p['seconds'] for p in self.pages) * (len(self.numbers) - self.done)
            eta = round(max(0.0, left - (now - self.page_t0)), 1)
        return {'state': self.state, 'page': self.page, 'pages': len(self.numbers), 'stage': self.stage,
                'done': self.done, 'elapsed': round((self.t1 or now) - self.t0, 1) if self.t0 else 0.0, 'eta': eta,
                'warnings': list(self.warnings), 'error': self.error}


def run(job, engine):
    job.state, job.t0 = 'running', time.monotonic()
    main, check = [], []
    try:
        engine.load(job.warnings, job.poll)
        for i, number in enumerate(job.numbers):
            job.poll()
            job.page, job.page_t0, job.marks = i + 1, time.monotonic(), []
            try:
                xml, cxml = engine.read(job.doc, number, job.check, job.step, job.warnings)
                measures, notes = page_stats(xml)
            except (Cancelled, EngineError):
                raise
            except Exception as e:
                job.warnings.append(f'page {number} could not be read ({type(e).__name__}: {str(e)[:200]})')
                xml, cxml, measures, notes = None, None, 0, 0
            end = time.monotonic()
            if measures:
                main.append((number, xml))
                if cxml is not None and page_stats(cxml)[0]:
                    check.append((number, cxml))
            elif xml is not None:
                job.warnings.append(f'page {number}: no music found')
            spans = {}
            for (stage, t), nxt in zip(job.marks, [t for _, t in job.marks[1:]] + [end]):
                spans[stage] = round(spans.get(stage, 0.0) + nxt - t, 2)
            job.timings.append(spans)
            job.pages.append({'page': number, 'kind': job.kinds[i], 'measures': measures, 'notes': notes,
                              'seconds': round(end - job.page_t0, 1), 'skipped': not measures})
            job.done = i + 1
            log(f'page {number} ({i + 1}/{len(job.numbers)}): '
                + (f'{measures} measures, {notes} notes' if measures else 'no music') + f', {end - job.page_t0:.1f} s')
        if not main:
            raise EngineError('no music found on any page')
        musicxml, extra = join(main)
        job.warnings += extra
        job.result = {'musicxml': musicxml, 'check': join(check)[0] if check else None, 'pages': job.pages,
                      'warnings': job.warnings}
        job.state = 'done'
    except Cancelled:
        job.state = 'cancelled'
    except EngineError as e:
        job.state, job.error = 'failed', str(e)
    except Exception as e:
        job.state, job.error = 'failed', f'the helper failed ({type(e).__name__}: {str(e)[:200]})'
    finally:
        job.t1, job.stage = time.monotonic(), None
        engine.close(job.doc)
        engine.release()
        job.doc = None


class Jobs:
    def __init__(self, engine):
        self.engine = engine
        self.lock = threading.Lock()
        self.all = {}
        self.queue = queue.Queue()
        threading.Thread(target=self._work, daemon=True).start()

    def busy(self):
        return any(j.state in ('queued', 'running') and not j.cancel.is_set() for j in list(self.all.values()))

    def submit(self, data, ctype, pages, check):
        with self.lock:
            if self.busy():
                raise InputError(409, 'the helper is busy with another file')
            doc = self.engine.open(data, ctype)
            try:
                numbers = select(pages, doc.count, MAX_PAGES)
                job = Job(doc, numbers, self.engine.kinds(doc, numbers), check)
            except Exception:
                self.engine.close(doc)
                raise
            done = [j for j in self.all.values() if j.state not in ('queued', 'running')]
            for j in done[:max(0, len(done) - KEEP + 1)]:
                del self.all[j.id]
            self.all[job.id] = job
        self.queue.put(job)
        return job

    def cancel(self, job):
        with self.lock:
            if job.state == 'queued':
                job.cancel.set()
                job.state = 'cancelled'
            elif job.state == 'running':
                job.cancel.set()
            else:
                self.all.pop(job.id, None)

    def _work(self):
        while True:
            job = self.queue.get()
            with self.lock:
                if job.cancel.is_set():
                    self.engine.close(job.doc)
                    job.doc = None
                    continue
            log(f'job {job.id}: {len(job.numbers)} page{"" if len(job.numbers) == 1 else "s"}')
            run(job, self.engine)
            log(f'job {job.id}: {job.state}' + (f' ({job.error})' if job.error else '') + f', {job.t1 - job.t0:.1f} s')


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'keyfall-omr'
    sys_version = ''
    timeout = 60

    def log_message(self, fmt, *args):
        pass

    def log_request(self, code='-', size='-'):
        if isinstance(code, int) and code >= 400:
            log(f'{self.command} {self.path} -> {int(code)}')

    def _origin_ok(self, origin):
        return bool(LOOPBACK.fullmatch(origin)) or origin in self.server.origins

    def _denied(self):
        # DNS rebinding arrives with a foreign Host, another site's page with its own Origin
        if (self.headers.get('Host') or '').lower() not in self.server.hosts:
            return 403, 'unexpected Host header'
        origin = self.headers.get('Origin')
        if origin is not None and not self._origin_ok(origin):
            hint = f': start the helper with --allow-origin {origin}' if origin.startswith(('http://', 'https://')) else ''
            return 403, f'origin {origin} is not allowed{hint}'
        return None

    def _cors(self):
        origin = self.headers.get('Origin')
        if origin and self._origin_ok(origin):
            self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Vary', 'Origin')

    def _send(self, status, body, close=False):
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self._cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if close:
            self.send_header('Connection', 'close')
            self.close_connection = True
        self.end_headers()
        self.wfile.write(data)

    def _refuse(self, status, message):
        # drain a small body first, closing on unread data resets the connection
        n = self.headers.get('Content-Length', '')
        if n.isdigit() and int(n) <= 1 << 20:
            self.rfile.read(int(n))
        self._send(status, {'error': message}, close=True)

    def _job(self, path):
        m = re.fullmatch(r'/jobs/([0-9a-f]{12})(/result)?', path)
        return (self.server.jobs.all.get(m[1]), bool(m[2])) if m else (None, False)

    def do_OPTIONS(self):
        denied = self._denied()
        if denied:
            return self._refuse(*denied)
        self.send_response(204)
        self._cors()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, DELETE')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Max-Age', '600')
        if self.headers.get('Access-Control-Request-Private-Network') == 'true':
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        denied = self._denied()
        if denied:
            return self._refuse(*denied)
        path = urlsplit(self.path).path
        if path == '/health':
            return self._send(200, self.server.health())
        job, result = self._job(path)
        if job is None:
            return self._send(404, {'error': 'no such job'})
        if not result:
            return self._send(200, job.status())
        if job.state != 'done':
            return self._send(409, {'error': f'the job is {job.state}, not done'})
        return self._send(200, job.result)

    def do_DELETE(self):
        denied = self._denied()
        if denied:
            return self._refuse(*denied)
        job, result = self._job(urlsplit(self.path).path)
        if job is None or result:
            return self._send(404, {'error': 'no such job'})
        self.server.jobs.cancel(job)
        return self._send(202, job.status())

    def do_POST(self):
        denied = self._denied()
        if denied:
            return self._refuse(*denied)
        url = urlsplit(self.path)
        if url.path != '/jobs':
            return self._refuse(404, 'not found')
        ctype = (self.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        if ctype not in TYPES:
            return self._refuse(415, 'send a PDF, PNG or JPEG file')
        size = self.headers.get('Content-Length', '')
        if not size.isdigit():
            return self._refuse(411, 'Content-Length is required')
        if int(size) > MAX_BYTES:
            return self._send(413, {'error': f'the file is larger than {MAX_BYTES >> 20} MB'}, close=True)
        data = self.rfile.read(int(size))
        if len(data) < int(size):
            self.close_connection = True
            return
        q = parse_qs(url.query)
        try:
            job = self.server.jobs.submit(data, ctype, q.get('pages', [''])[0], q.get('check', ['0'])[0] == '1')
        except InputError as e:
            return self._send(e.status, {'error': str(e)})
        self._send(202, {'id': job.id, 'pages': len(job.numbers), 'kinds': job.kinds})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, port, engine, origins):
        self.engine, self.origins = engine, origins
        self.jobs = Jobs(engine)
        super().__init__(('127.0.0.1', port), Handler)
        self.hosts = {f'127.0.0.1:{self.server_port}', f'localhost:{self.server_port}'}

    def server_bind(self):
        # Windows lets another socket bind the same port otherwise, and getfqdn can stall for seconds
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

    def health(self):
        e = self.engine
        return {'api': 1, 'engine': 'copisteria', 'version': e.version, 'commit': e.commit, 'detector': e.detector,
                'check': e.check, 'device': e.device, 'busy': self.jobs.busy(), 'maxPages': MAX_PAGES,
                'maxBytes': MAX_BYTES}


def running(port):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=3) as r:
            return json.load(r).get('api') == 1
    except (OSError, ValueError):
        return False


def serve(engine, port, origins):
    try:
        server = Server(port, engine, origins)
    except OSError:
        if running(port):
            log(f'the helper is already running on http://127.0.0.1:{port}')
            return 0
        log(f'port {port} is taken by another program: start the helper with --port and another number')
        return 1
    log(f'keyfall PDF reader listening on http://127.0.0.1:{server.server_port}')
    log(f'copisteria {engine.version} ({engine.commit}), detector {engine.detector} on {engine.device}; '
        'models load with the first file')
    log('keep this window open: closing it stops the helper')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


def summary(values):
    return {'n': len(values), 'mean': round(statistics.fmean(values), 2), 'median': round(statistics.median(values), 2),
            'min': round(min(values), 2), 'max': round(max(values), 2)} if values else None


def manifest_error(cases):
    if not isinstance(cases, list):
        return 'a manifest is a list of cases, or { "cases": [...] }'
    seen = set()
    for i, case in enumerate(cases, 1):
        cid = case.get('id') if isinstance(case, dict) else None
        if not (isinstance(cid, str) and re.fullmatch(r'[\w.-]+', cid) and cid not in seen
                and isinstance(case.get('file'), str)):
            return f'case {i} of the manifest needs a "file" and an "id" of its own (letters, digits, "-", "_", ".")'
        seen.add(cid)
    return None


def batch(engine, manifest, out, check, force):
    spec = json.loads(Path(manifest).read_text(encoding='utf-8'))
    cases = spec.get('cases') if isinstance(spec, dict) else spec
    bad = manifest_error(cases)
    if bad:
        log(bad)
        return 1
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    warnings = []
    t = time.monotonic()
    try:
        engine.load(warnings)
    except EngineError as e:
        log(str(e))
        return 1
    loaded = round(time.monotonic() - t, 2)
    for w in warnings:
        log(w)
    rows, fresh = [], []
    for case in cases:
        cid = case['id']
        dest = out / f'{cid}.json'
        prev = json.loads(dest.read_text(encoding='utf-8')) if dest.exists() and not force else None
        if prev and prev['state'] == 'done':
            rows.append(prev)
            log(f'{cid}: kept from an earlier run')
            continue
        path = Path(case['file'])
        row = {'id': cid, 'file': case['file'], 'device': engine.device, 'detector': engine.detector}
        try:
            if path.suffix.lower() not in SUFFIXES:
                raise InputError(415, 'send a PDF, PNG or JPEG file')
            doc = engine.open(path.read_bytes(), SUFFIXES[path.suffix.lower()])
            try:
                pages = case.get('pages')
                numbers = select('' if pages is None else str(pages), doc.count)
                job = Job(doc, numbers, engine.kinds(doc, numbers), case.get('check', check))
            except Exception:
                engine.close(doc)
                raise
        except (InputError, OSError) as e:
            row.update(state='failed', error=str(e), pages=[], warnings=[], seconds=0)
        else:
            log(f'{cid}: {len(numbers)} page{"" if len(numbers) == 1 else "s"}')
            run(job, engine)
            row.update(state=job.state, error=job.error, check=engine.check if job.check else None,
                       pages=[dict(p, stages=s) for p, s in zip(job.pages, job.timings)], warnings=job.warnings,
                       seconds=round(job.t1 - job.t0, 1))
            if job.result:
                (out / f'{cid}.musicxml').write_text(job.result['musicxml'], encoding='utf-8', newline='\n')
                if job.result['check']:
                    (out / f'{cid}.check.musicxml').write_text(job.result['check'], encoding='utf-8', newline='\n')
            fresh += [p for p in row['pages'] if not p['skipped']]
        dest.write_text(json.dumps(row, indent=1), encoding='utf-8', newline='\n')
        rows.append(row)
    warm = fresh[1:]
    report = {'engine': {'version': engine.version, 'commit': engine.commit, 'detector': engine.detector,
                         'check': engine.check, 'device': engine.device,
                         'threads': getattr(engine, 'threads', None)},
              'load_seconds': loaded, 'warnings': warnings, 'cases': len(rows),
              'failed': [r['id'] for r in rows if r['state'] != 'done'],
              'pages': sum(len(r['pages']) for r in rows),
              'skipped': sum(p['skipped'] for r in rows for p in r['pages']),
              'warm_seconds_per_page': summary([p['seconds'] for p in warm]),
              'warm_main_seconds_per_page': summary([p['seconds'] - p['stages'].get('check', 0) for p in warm])}
    (out / 'summary.json').write_text(json.dumps(report, indent=1), encoding='utf-8', newline='\n')
    w = report['warm_seconds_per_page']
    log(f'{report["pages"]} pages in {len(rows)} cases, {len(report["failed"])} failed; device {engine.device}'
        + (f', warm median {w["median"]} s per page' if w else ''))
    return 1 if report['failed'] else 0


def origin(value):
    value = value.rstrip('/')
    if not re.fullmatch(r'https?://[^/\s]+', value):
        raise argparse.ArgumentTypeError('an origin looks like https://example.github.io')
    return value


def below_normal():
    if sys.platform == 'win32':
        import ctypes
        # -1 is the current process, 0x4000 BELOW_NORMAL_PRIORITY_CLASS
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding='utf-8', errors='replace')
    ap = argparse.ArgumentParser(description='keyfall PDF reader (copisteria)')
    ap.add_argument('--port', type=int, default=PORT)
    ap.add_argument('--allow-origin', type=origin, action='append', default=[],
                    help='also serve pages from this origin, e.g. https://example.github.io')
    ap.add_argument('--fake', action='store_true', help='canned engine for tests')
    ap.add_argument('--batch', metavar='MANIFEST')
    ap.add_argument('--out', metavar='DIR')
    ap.add_argument('--no-check', action='store_true', help='batch: skip the second reading with the small detector')
    ap.add_argument('--force', action='store_true', help='batch: redo cases that already have output')
    ap.add_argument('--verify', action='store_true')
    a = ap.parse_args(argv)
    below_normal()
    if a.fake:
        from fake import FakeEngine
        engine = FakeEngine()
    else:
        engine = Copisteria(HERE / 'models')
    if a.verify:
        warnings = []
        t = time.monotonic()
        try:
            engine.load(warnings)
        except EngineError as e:
            log(str(e))
            return 1
        print(json.dumps({'device': engine.device, 'torch': getattr(getattr(engine, 'torch', None), '__version__', None),
                          'detector': engine.detector, 'check': engine.check,
                          'load_seconds': round(time.monotonic() - t, 2), 'warnings': warnings}), flush=True)
        return 0
    if a.batch:
        if not a.out:
            ap.error('--batch needs --out')
        return batch(engine, a.batch, a.out, not a.no_check, a.force)
    return serve(engine, a.port, set(a.allow_origin))


if __name__ == '__main__':
    sys.exit(main())
