import io
import re
import xml.etree.ElementTree as ET
import zipfile

STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
EPS = 1e-6


def read_xml_bytes(path):
    if str(path).lower().endswith(".mxl"):
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            root = None
            if "META-INF/container.xml" in names:
                c = ET.fromstring(z.read("META-INF/container.xml"))
                for rf in c.iter():
                    if rf.tag.endswith("rootfile") and rf.get("full-path"):
                        root = rf.get("full-path")
                        break
            if root is None or root not in names:
                cands = [n for n in names if not n.startswith("META-INF/") and n.lower().endswith((".xml", ".musicxml"))]
                if not cands:
                    raise ValueError("no score inside the mxl")
                root = cands[0]
            return z.read(root)
    with open(path, "rb") as f:
        return f.read()


def _text(el, tag):
    c = el.find(tag)
    return c.text.strip() if c is not None and c.text else None


def _num(el, tag, default=None):
    t = _text(el, tag)
    if t is None:
        return default
    try:
        return float(t)
    except ValueError:
        return default


def parse_bytes(data):
    root = ET.fromstring(data)
    if root.tag == "score-timewise":
        root = timewise_to_partwise(root)
    if root.tag != "score-partwise":
        raise ValueError(f"root <{root.tag}>")
    names = {}
    pl = root.find("part-list")
    if pl is not None:
        for sp in pl.iter("score-part"):
            inst = sp.find("score-instrument")
            names[sp.get("id", "")] = {
                "name": _text(sp, "part-name") or "",
                "instrument": _text(inst, "instrument-name") if inst is not None else "",
                "program": _num(sp.find("midi-instrument"), "midi-program") if sp.find("midi-instrument") is not None else None,
            }
    parts = []
    for p in root.findall("part"):
        info = names.get(p.get("id", ""), {"name": "", "instrument": "", "program": None})
        parts.append(read_part(p, info))
    ident = root.find("identification")
    composer = ""
    software = ""
    if ident is not None:
        for c in ident.findall("creator"):
            if c.get("type") == "composer" and c.text:
                composer = c.text.strip()
        enc = ident.find("encoding")
        if enc is not None:
            software = _text(enc, "software") or ""
    title = _text(root.find("work"), "work-title") if root.find("work") is not None else None
    title = title or _text(root, "movement-title") or ""
    return {"parts": parts, "software": software, "composer": composer, "title": title}


def timewise_to_partwise(root):
    by_id = {}
    order = []
    for m in root.findall("measure"):
        for p in m.findall("part"):
            pid = p.get("id", "")
            if pid not in by_id:
                by_id[pid] = ET.Element("part", {"id": pid})
                order.append(pid)
            mm = ET.SubElement(by_id[pid], "measure", dict(m.attrib))
            mm.extend(list(p))
    new = ET.Element("score-partwise")
    for tag in ("work", "movement-title", "identification", "part-list"):
        el = root.find(tag)
        if el is not None:
            new.append(el)
    for pid in order:
        new.append(by_id[pid])
    return new


def read_part(p, info):
    divisions = 1.0
    staves = 1
    measure_start = 0.0
    nominal = 4.0
    raw = []
    seq = 0
    for mi, m in enumerate(p.findall("measure")):
        cursor = 0.0
        content = 0.0
        head = None
        for el in m:
            tag = el.tag
            if tag == "attributes":
                d = _num(el, "divisions")
                if d and d > 0:
                    divisions = d
                s = _num(el, "staves")
                if s:
                    staves = max(staves, int(round(s)))
                t = el.find("time")
                if t is not None:
                    beats = _text(t, "beats")
                    bt = _num(t, "beat-type")
                    if beats and bt:
                        try:
                            n = sum(float(x) for x in beats.split("+"))
                            nominal = n * 4.0 / bt
                        except ValueError:
                            pass
            elif tag == "note":
                dur_el = el.find("duration")
                dur = float(dur_el.text) / divisions if dur_el is not None and dur_el.text else None
                chord = el.find("chord") is not None
                grace = el.find("grace") is not None
                voice = _text(el, "voice") or "1"
                if grace:
                    continue
                if chord and head is not None:
                    pos = head
                else:
                    pos = cursor
                    head = pos
                    if dur is not None:
                        cursor += max(0.0, dur)
                        content = max(content, cursor)
                pitch_el = el.find("pitch")
                if pitch_el is None or el.find("cue") is not None or el.find("rest") is not None:
                    continue
                if dur is None or dur <= EPS:
                    continue
                step = STEP.get((_text(pitch_el, "step") or "").upper())
                octave = _num(pitch_el, "octave")
                if step is None or octave is None:
                    continue
                alter = _num(pitch_el, "alter", 0.0)
                pitch = int(12 * (int(octave) + 1) + step + round(alter))
                if pitch < 0 or pitch > 127:
                    continue
                st = _num(el, "staff", 1.0)
                staff = max(1, int(round(st)))
                staves = max(staves, staff)
                ties = [t.get("type") for t in el.findall("tie")]
                if not ties:
                    for n in el.findall("notations"):
                        ties += [t.get("type") for t in n.findall("tied")]
                raw.append((measure_start + pos, dur, pitch, staff, voice, "start" in ties or "continue" in ties, "stop" in ties or "continue" in ties, seq))
                seq += 1
            elif tag == "backup":
                d = _num(el, "duration", 0.0) / divisions
                cursor = max(0.0, cursor - d)
                head = None
            elif tag == "forward":
                d = _num(el, "duration", 0.0) / divisions
                cursor += d
                content = max(content, cursor)
                head = None
        implicit = m.get("implicit") == "yes"
        if mi == 0 or implicit or content > nominal + EPS:
            length = content if content > EPS else nominal
        else:
            length = nominal
        measure_start += length
    notes, other = merge_ties(raw)
    return {"id": p.get("id", ""), "name": info.get("name", ""), "instrument": info.get("instrument", ""), "program": info.get("program"),
            "staves": staves, "notes": notes, "loose_ties": other}


def merge_ties(raw):
    raw.sort(key=lambda r: (r[0], r[7]))
    open_ties = {}
    out = []
    loose = 0
    for onset, dur, pitch, staff, voice, t_start, t_stop, _ in raw:
        key = (pitch, staff)
        lst = open_ties.get(key)
        if t_stop and lst:
            fit = None
            for o in lst:
                if abs(o[0] + o[1] - onset) <= 0.02:
                    fit = o
                    break
            if fit is not None:
                fit[1] = max(fit[1], onset + dur - fit[0])
                if not t_start:
                    lst.remove(fit)
                continue
            loose += 1
        note = [onset, dur, pitch, staff, voice]
        out.append(note)
        if t_start:
            open_ties.setdefault(key, []).append(note)
    loose += sum(len(v) for v in open_ties.values())
    return [tuple(n) for n in out], loose


PIANO = re.compile(r"piano|pno|klavier|clavier|keyboard|fortepiano|harpsichord|cembalo|organ|celesta|钢琴", re.I)


def piano_like(part):
    if PIANO.search(part["name"] or "") or PIANO.search(part["instrument"] or ""):
        return True
    pr = part.get("program")
    return pr is not None and 1 <= pr <= 8


def parse_file(path):
    return parse_bytes(read_xml_bytes(path))


def pick_grand_staff(score):
    pitched = [p for p in score["parts"] if p["notes"]]
    grand = [p for p in pitched if p["staves"] == 2]
    if not grand:
        return None, "no two-staff part"
    if len(grand) > 1:
        pl = [p for p in grand if piano_like(p)]
        if len(pl) != 1:
            return None, "several two-staff parts"
        grand = pl
    part = grand[0]
    others = sum(len(p["notes"]) for p in pitched if p is not part)
    return part, f"other parts hold {others} notes" if others else ""
