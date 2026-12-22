import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { gradeText } from '../../../src/core/arrange/grades.ts';
import { intervalName } from '../../../src/core/arrange/difficulty.ts';
import { setLang, tr } from '../../../src/core/lang.ts';
import { variantSuffix } from '../../../src/web/ui/arrange.ts';
import { explainWarning, warningItems } from '../../../src/web/ui/explain.ts';
import { keyName, signatureText } from '../../../src/web/ui/music.ts';

describe('language', () => {
  let pickLang: typeof import('../../../src/web/ui/lang.ts').pickLang;

  beforeAll(async () => {
    vi.stubGlobal('document', { documentElement: { lang: '' }, title: '', querySelector: () => null });
    ({ pickLang } = await import('../../../src/web/ui/lang.ts'));
    vi.unstubAllGlobals();
  });
  afterEach(() => setLang('zh'));

  it('follows the browser until one is picked', () => {
    expect(['zh', 'zh-CN', 'zh-TW', 'en-US', 'ja', 'zha'].map((b) => pickLang(null, b))).toEqual(['zh', 'zh', 'zh', 'en', 'en', 'en']);
    expect(pickLang('zh', 'en-GB')).toBe('zh');
    expect(pickLang('en', 'zh-CN')).toBe('en');
    expect(pickLang('fr', 'zh-CN')).toBe('zh');
  });

  it('words the same thing in both', () => {
    expect(tr('谱', 'score')).toBe('谱');
    expect([keyName(6, 'major'), keyName(-3, 'minor'), signatureText(-1)]).toEqual(['F♯ 大调', 'c 小调', '1 个降号']);
    setLang('en');
    expect(tr('谱', 'score')).toBe('score');
    expect([keyName(6, 'major'), keyName(-3, 'minor'), signatureText(-1)]).toEqual(['F♯ major', 'C minor', '1 flat']);
    expect([intervalName(16), intervalName(24), intervalName(30)]).toEqual(['a tenth', 'two octaves', 'more than 2 octaves']);
    expect(variantSuffix(2, undefined)).toBe(' (transposed +2)');
    expect(gradeText({ level: 3.2, rounded: 3, low: 2, high: 5 })).toBe('about grade 3 (ABRSM scale, most likely between grade 2 and grade 4)');
  });

  it("keeps the engine's own words for count-only notes in English", () => {
    const text = '3 bars rejected: no key light';
    expect(warningItems([text])[0]).toMatchObject({ fold: true });
    expect(explainWarning(text)).toContain('3 个可疑的音符条');
    setLang('en');
    expect(explainWarning(text)).toBe(text);
    expect(explainWarning('no keyboard found')).toBe('No keyboard found.');
  });
});
