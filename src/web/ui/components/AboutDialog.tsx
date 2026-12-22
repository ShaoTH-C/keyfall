import { useEffect, useRef } from 'react';
import { tr } from '../../../core/lang.ts';

const THIRD_PARTY: [string, string, string][] = [
  [
    'Verovio 6.3.0',
    'LGPL-3.0-or-later',
    tr(
      '乐谱排版。原样放在 vendor/verovio-6.3.0/，可替换；源码见 github.com/rism-digital/verovio（tag version-6.3.0）',
      'Engraving. Unmodified in vendor/verovio-6.3.0/ and replaceable there; source at github.com/rism-digital/verovio (tag version-6.3.0)',
    ),
  ],
  [tr('Leipzig 字体', 'Leipzig font'), 'SIL OFL 1.1', tr('音乐符号，PDF 里嵌入', 'Music symbols, embedded in the PDF')],
  [
    tr('FluidR3_GM 钢琴音色（Frank Wen）', 'FluidR3_GM piano by Frank Wen'),
    'CC BY 3.0',
    tr('回放和示例视频的钢琴声，经 gleitz/midi-js-soundfonts（仓库 MIT）转成 mp3', 'The piano of the player and the example, as mp3 from gleitz/midi-js-soundfonts (repository MIT)'),
  ],
  ['onnxruntime-web 1.30.0', 'MIT', tr('在浏览器里跑 keyfall 自己训练的两个小模型', 'Runs the two small models trained for keyfall')],
  [
    tr('PDMX 数据集', 'PDMX dataset'),
    'CC BY 4.0',
    tr('分左右手的模型用它的钢琴谱训练（Long 等，zenodo.org/records/15571083）；谱子本身不在这里', 'Its piano scores trained the model that splits the hands (Long et al., zenodo.org/records/15571083); the scores are not included'),
  ],
  ['mediabunny', 'MPL-2.0', tr('打开视频文件；源码见 github.com/Vanilagy/mediabunny', 'Opens video files; source at github.com/Vanilagy/mediabunny')],
  ['PDFKit, fontkit, SVG-to-PDFKit', 'MIT', tr('生成 PDF', 'PDF export')],
  ['React', 'MIT', tr('界面', 'Interface')],
  ['fflate', 'MIT', tr('.mxl 压缩', '.mxl files')],
  ['parse-xml', 'ISC', tr('读 MusicXML', 'Reads MusicXML')],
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
          'keyfall 把瀑布流钢琴视频读成五线谱，全部在浏览器里算。节拍和小节线最容易判错，结果页的「修正」里能改。',
          'keyfall reads falling-notes piano videos into sheet music, all in the browser. The beat and the bar lines go wrong most often; fix them under "Correct" on the results page.',
        )}
      </p>
      <p>
        {tr(
          '示例视频是佩措尔德的 G 大调小步舞曲（BWV Anh. 114，已进入公有领域），画面由 keyfall 自己生成。',
          'The example is the Minuet in G by Christian Petzold (BWV Anh. 114, public domain), drawn by keyfall itself.',
        )}
      </p>
      <h3 ref={list}>{tr('第三方组件', 'Third-party parts')}</h3>
      <table className="licenses">
        <tbody>
          {THIRD_PARTY.map(([name, license, use]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{license}</td>
              <td>{use}</td>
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
