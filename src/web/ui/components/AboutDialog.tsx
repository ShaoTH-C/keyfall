import { useEffect, useRef } from 'react';
import type { EngineState } from '../App.tsx';

const THIRD_PARTY: [string, string, string][] = [
  ['Verovio 6.3.0', 'LGPL-3.0-or-later', '乐谱排版。原样放在 vendor/verovio-6.3.0/，可替换；源码见 github.com/rism-digital/verovio（tag version-6.3.0）'],
  ['Leipzig 字体', 'SIL OFL 1.1', '音乐符号字体，PDF 里嵌入'],
  ['PDFKit 0.20、fontkit', 'MIT', 'PDF 生成'],
  ['SVG-to-PDFKit 0.1.8', 'MIT', 'SVG 转 PDF'],
  ['mediabunny', 'MPL-2.0', '本地视频解封装'],
  ['React', 'MIT', '界面'],
  ['fflate', 'MIT', '.mxl 压缩'],
  ['FluidR3_GM 钢琴音色（Frank Wen）', 'CC BY 3.0', '回放的钢琴采样，经 gleitz/midi-js-soundfonts（仓库 MIT）转成 mp3，放在 vendor/soundfont/'],
  ['onnxruntime-web', 'MIT', '学习分割模型的推理，放在 vendor/onnxruntime/'],
];

export function AboutDialog(props: { engine: EngineState; licenses?: boolean; onClose: () => void }) {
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
        <h2 id="about-title">关于 keyfall</h2>
        <button type="button" className="btn ghost small" onClick={() => ref.current?.close()}>
          关闭
        </button>
      </div>
      <p>
        keyfall 读取瀑布流（下落音符）钢琴视频：先在画面里找到键盘，再逐帧记录落到琴键上的音符，最后推算节拍、小节、调号和左右手，排成钢琴大谱表。视频画面只在这台电脑的浏览器里处理，不会上传。
      </p>
      <p className="hint">
        识别结果需要核对：节拍和小节线是最容易判错的地方，可以在结果页的「修正」里改。排版引擎：
        {props.engine.status === 'ready' ? `Verovio ${props.engine.version}` : props.engine.status === 'failed' ? '加载失败' : '尚未加载'}。
      </p>
      <h3 ref={list}>第三方组件</h3>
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
        许可证全文：
        <a href="./vendor/verovio-6.3.0/COPYING.LESSER" target="_blank" rel="noreferrer">
          LGPL-3.0
        </a>
        、
        <a href="./vendor/verovio-6.3.0/COPYING" target="_blank" rel="noreferrer">
          GPL-3.0
        </a>
        、
        <a href="./vendor/leipzig/OFL.txt" target="_blank" rel="noreferrer">
          OFL-1.1（Leipzig）
        </a>
        。keyfall 本身以 MIT 许可发布。
      </p>
    </dialog>
  );
}
