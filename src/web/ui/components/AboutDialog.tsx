import { useEffect, useRef } from 'react';
import { tr } from '../../../core/lang.ts';

const THIRD_PARTY: [name: string, license: string, source?: string][] = [
  ['Verovio 6.3.0', 'LGPL-3.0-or-later', './vendor/verovio-6.3.0/SOURCE.txt'],
  [tr('Leipzig 字体', 'Leipzig font'), 'SIL OFL 1.1'],
  [tr('FluidR3_GM 钢琴音色（Frank Wen）', 'FluidR3_GM piano by Frank Wen'), 'CC BY 3.0', './vendor/soundfont/SOURCE.txt'],
  ['onnxruntime-web 1.30.0', 'MIT'],
  [tr('PDMX 数据集（Long 等）', 'PDMX dataset (Long et al.)'), 'CC BY 4.0', 'https://zenodo.org/records/15571083'],
  ['mediabunny', 'MPL-2.0', 'https://github.com/Vanilagy/mediabunny'],
  ['PDFKit, fontkit, SVG-to-PDFKit', 'MIT'],
  ['React', 'MIT'],
  ['fflate', 'MIT'],
  ['parse-xml', 'ISC'],
];

export function AboutDialog(props: { licenses?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    if (props.licenses) list.current?.scrollIntoView({ block: 'start' });
  }, [props.licenses]);
  return (
    <dialog ref={ref} className="dialog" onClose={props.onClose} aria-labelledby="about-title">
      <div className="dialog-head">
        <h2 id="about-title">{tr('关于 keyfall', 'About keyfall')}</h2>
        <button type="button" className="btn ghost small" onClick={() => ref.current?.close()}>
          {tr('关闭', 'Close')}
        </button>
      </div>
      <p>
        {tr(
          '示例视频为佩措尔德的 G 大调小步舞曲（BWV Anh. 114，已进入公有领域），画面由 keyfall 生成。',
          'The example video is the Minuet in G by Christian Petzold (BWV Anh. 114, public domain), drawn by keyfall.',
        )}
      </p>
      <h3 ref={list}>{tr('第三方组件', 'Third-party parts')}</h3>
      <table className="licenses">
        <tbody>
          {THIRD_PARTY.map(([name, license, source]) => (
            <tr key={name}>
              <th scope="row">
                {source ? (
                  <a href={source} target="_blank" rel="noreferrer">
                    {name}
                  </a>
                ) : name}
              </th>
              <td>{license}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        {tr('keyfall 本身以 MIT 许可发布。许可证全文：', 'keyfall itself is MIT licensed. Full texts: ')}
        <a href="./vendor/verovio-6.3.0/COPYING.LESSER" target="_blank" rel="noreferrer">
          LGPL-3.0
        </a>
        {tr('、', ', ')}
        <a href="./vendor/verovio-6.3.0/COPYING" target="_blank" rel="noreferrer">
          GPL-3.0
        </a>
        {tr('、', ', ')}
        <a href="./vendor/leipzig/OFL.txt" target="_blank" rel="noreferrer">
          OFL-1.1
        </a>
        {tr('、', ', ')}
        <a href="./vendor/licenses.txt" target="_blank" rel="noreferrer">
          {tr('其余各项', 'the others')}
        </a>
      </p>
    </dialog>
  );
}
