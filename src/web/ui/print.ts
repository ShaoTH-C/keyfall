export function printPages(svgs: string[]): void {
  const root = document.getElementById('print-root');
  if (!root) throw new Error('#print-root missing from index.html');
  root.innerHTML = svgs.map((s) => `<div class="print-page">${s}</div>`).join('');
  const clear = () => {
    root.innerHTML = '';
  };
  addEventListener('afterprint', clear, { once: true });
  print();
}
