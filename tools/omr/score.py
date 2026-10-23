import xml.etree.ElementTree as ET

DOCTYPE = ('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" '
           '"http://www.musicxml.org/dtds/partwise.dtd">')


def page_stats(xml):
    root = ET.fromstring(xml)
    measures = max((len(p.findall('measure')) for p in root.findall('part')), default=0)
    notes = sum(1 for n in root.iter('note') if n.find('pitch') is not None)
    return measures, notes


def join(pages):
    warnings = []
    base = out = None
    bar = 1
    for number, xml in pages:
        root = ET.fromstring(xml)
        parts = root.findall('part')
        cols = [p.findall('measure') for p in parts]
        first = base is None
        if first:
            base, out = root, parts
            for p, ms in zip(parts, cols):
                for m in ms:
                    p.remove(m)
        elif len(parts) > len(out):
            warnings.append(f'page {number} has {len(parts)} parts and the first page {len(out)}: the extra parts were left out')
        cols = cols[:len(out)] + [[] for _ in range(len(out) - len(cols))]
        width = max(len(c) for c in cols)
        if not width:
            continue
        labels = []
        for i in range(width):
            if first and i == 0 and cols[0] and cols[0][0].get('implicit') == 'yes':
                labels.append('0')
            else:
                labels.append(str(bar))
                bar += 1
        for target, ms in zip(out, cols):
            ms = ms + [ET.Element('measure') for _ in range(width - len(ms))]
            for m, label in zip(ms, labels):
                m.set('number', label)
                target.append(m)
            ms[0].insert(0, ET.Element('print', {'new-page': 'yes', 'page-number': str(number)}))
    ET.indent(base, space='  ')
    return f'<?xml version="1.0" encoding="UTF-8"?>\n{DOCTYPE}\n{ET.tostring(base, encoding="unicode")}\n', warnings
