// mimetype has to come first and stored
import { strToU8, zipSync } from 'fflate';

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container>
  <rootfiles>
    <rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/>
  </rootfiles>
</container>
`;

export function toMxl(musicxml: string): Uint8Array {
  return zipSync({
    mimetype: [strToU8('application/vnd.recordare.musicxml'), { level: 0 }],
    'META-INF/container.xml': [strToU8(CONTAINER), { level: 6 }],
    'score.musicxml': [strToU8(musicxml), { level: 6 }],
  });
}
