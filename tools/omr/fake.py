# a PDF can script it with a line near its top: %fake {"delay": 0.2, "empty": [2], "fail": [3]}
import json
import re
import time

from engine import Doc, EngineError, InputError, sniff

STEPS = 'CDEFGAB'


def _note(step, octave, alter, staff, kind, duration):
    alt = f'<alter>{alter}</alter>' if alter else ''
    return (f'<note><pitch><step>{step}</step>{alt}<octave>{octave}</octave></pitch><duration>{duration}</duration>'
            f'<voice>{staff}</voice><type>{kind}</type><staff>{staff}</staff></note>')


def page_xml(number, measures, bump=False):
    out = []
    for i in range(measures):
        attrs = ''
        if i == 0:
            shown = '' if number == 1 else ' print-object="no"'
            attrs = (f'<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time{shown}><beats>4</beats>'
                     '<beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line>'
                     '</clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>')
        rh = ''.join(_note(STEPS[(number + i + j) % 7], 5, 1 if bump and i == 1 and j == 0 else 0, 1, 'quarter', 1)
                     for j in range(4))
        lh = _note(STEPS[(number + i) % 7], 3, 0, 2, 'whole', 4)
        out.append(f'<measure number="{i + 1}">{attrs}{rh}<backup><duration>4</duration></backup>{lh}</measure>')
    return ('<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><identification><encoding>'
            '<software>copisteria</software></encoding></identification><part-list><score-part id="P1"><part-name>'
            f'Part 1</part-name></score-part></part-list><part id="P1">{"".join(out)}</part></score-partwise>')


EMPTY = ('<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><identification><encoding>'
         '<software>copisteria</software></encoding></identification><part-list /></score-partwise>')


class FakeEngine:
    version = 'fake'
    commit = 'fake'
    detector = '28m'
    check = '2m'
    device = 'cpu'
    loaded = False
    load_seconds = 0

    def load(self, warnings, poll=lambda: None):
        end = time.monotonic() + self.load_seconds
        while not self.loaded and time.monotonic() < end:
            time.sleep(0.05)
            poll()
        self.loaded = True

    def open(self, data, ctype):
        if sniff(data, ctype) == 'image':
            return Doc(1, data, image=True)
        if re.search(rb'/Encrypt\b', data):
            raise InputError(422, 'the PDF is password-protected')
        count = len(re.findall(rb'/Type\s*/Page(?![A-Za-z])', data))
        if not count:
            raise InputError(422, 'the PDF could not be opened (damaged, or not a PDF)')
        m = re.search(rb'^%fake (.+)$', data[:4096], re.M)
        script = json.loads(m.group(1)) if m else {}
        self.load_seconds = script.get('load', self.load_seconds)
        return Doc(count, data, script=script)

    def kinds(self, doc, numbers):
        if doc.image:
            return ['image']
        return [doc.script.get('kinds', {}).get(str(n), 'vector') for n in numbers]

    def close(self, doc):
        pass

    def read(self, doc, number, check, step, warnings):
        if doc.script.get('broken'):
            raise EngineError('the fake engine was told not to load')
        for stage in ['render', 'detect', 'read', 'write'] + (['check'] if check else []):
            step(stage)
            time.sleep(doc.script.get('delay', 0.05))
        if number in doc.script.get('fail', []):
            raise RuntimeError('the fake engine was told to fail on this page')
        if number in doc.script.get('empty', []):
            return EMPTY, EMPTY if check else None
        n = doc.script.get('measures', 4)
        return page_xml(number, n), page_xml(number, n, bump=True) if check else None

    def release(self):
        pass
