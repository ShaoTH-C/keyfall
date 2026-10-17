import { describe, expect, it } from 'vitest';
import { verovioCheck } from '../../tools/eval/verovio.ts';

const score = (type: string) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>${type}</type></note>
    </measure>
  </part>
</score-partwise>`;

describe('verovioCheck', () => {
  it('loads a clean file without warnings', async () => {
    const r = await verovioCheck(score('whole'));
    expect(r).toMatchObject({ ok: true, pages: 1, warnings: [] });
  });

  it('collects the import warnings', async () => {
    const r = await verovioCheck(score('wholy'));
    expect(r.warnings.join(' ')).toMatch(/wholy/);
  });
});
