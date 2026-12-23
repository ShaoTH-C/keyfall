// Collects the licence texts of the npm packages that end up in the build into public/vendor/licenses.txt.
//   node tools/vendor/licenses.mjs        run it after changing a dependency
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const PACKAGES = [
  'react', 'react-dom', 'scheduler', 'mediabunny', 'fflate', '@rgrove/parse-xml', 'onnxruntime-web', 'onnxruntime-common', 'svg-to-pdfkit',
  'pdfkit', 'fontkit', 'linebreak', 'png-js', 'restructure', 'brotli', 'unicode-properties', 'unicode-trie', 'dfa', 'clone', 'tiny-inflate',
  'pako', 'base64-js', 'fast-deep-equal', '@noble/hashes', '@noble/ciphers', '@swc/helpers', 'tslib',
];

const parts = PACKAGES.map((name) => {
  const dir = `${root}node_modules/${name}/`;
  const { version, license, author } = JSON.parse(readFileSync(`${dir}package.json`, 'utf8'));
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  const by = typeof author === 'string' ? author : author?.name;
  const text = file ? readFileSync(dir + file, 'utf8').trim() : `Licence: ${license ?? 'MIT'}${by ? `. Author: ${by.replace(/\s*<[^>]*>/, '')}` : ''}. The package ships no licence text.`;
  return `${name} ${version}\n\n${text.replace(/\r\n/g, '\n')}\n`;
});
writeFileSync(`${root}public/vendor/licenses.txt`, parts.join(`\n${'-'.repeat(72)}\n\n`));
console.log(`${parts.length} packages`);
