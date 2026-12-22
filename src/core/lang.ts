export type Lang = 'zh' | 'en';

let lang: Lang = 'zh';

// once in the page, once in the worker
export function setLang(l: Lang): void {
  lang = l;
}

export function currentLang(): Lang {
  return lang;
}

export function tr(zh: string, en: string): string {
  return lang === 'zh' ? zh : en;
}
