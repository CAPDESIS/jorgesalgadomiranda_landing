import { describe, expect, test, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
const i18nJs = readFileSync(join(ROOT, 'assets/i18n.js'), 'utf8');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function extractInlineScripts(html: string): string[] {
  const scripts: string[] = [];
  const re = /<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const open = match[0].slice(0, match[0].indexOf('>'));
    if (/\bsrc=/.test(open) || /application\/ld\+json/.test(open)) continue;
    scripts.push(match[1]);
  }
  return scripts;
}

// Mounts the real index.html body and runs the real page scripts, then returns
// so the test can drive the language toggle like a visitor would.
function mountIndex(savedLang: 'es' | 'en'): void {
  const bodyMatch = indexHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  if (!bodyMatch) throw new Error('missing body in index.html');
  localStorage.setItem('lang', savedLang);
  document.documentElement.setAttribute('lang', 'es');
  document.documentElement.setAttribute('data-lang', 'es');
  document.documentElement.setAttribute('data-theme', 'dark');
  document.body.innerHTML = bodyMatch[1];
  for (const rel of [
    'assets/js/consent.js',
    'assets/i18n.js',
    'assets/js/i18n-utils.js',
    'assets/js/welcome-modal.js',
    'assets/js/email-validation.js',
    'assets/js/cookie-banner.js'
  ]) {
    new Function(read(rel))();
  }
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Timers (welcome modal, cookie banner) are irrelevant here and must not fire.
  globalThis.setTimeout = (() => 0) as any;
  extractInlineScripts(indexHtml).forEach((code) => new Function(code)());
}

const originalIntersectionObserver = (globalThis as any).IntersectionObserver;
const originalSetTimeout = globalThis.setTimeout;

afterEach(() => {
  (globalThis as any).IntersectionObserver = originalIntersectionObserver;
  globalThis.setTimeout = originalSetTimeout;
  document.body.innerHTML = '';
  try {
    localStorage.clear();
  } catch {
    // ignore
  }
});

describe('Udemy instructor rating is one figure, in the page language', () => {
  const RATING = /(\d\.\d+)\s+(?:instructor rating|de rating de instructor)/g;
  const figures = (text: string) => Array.from(text.matchAll(RATING), (m) => m[1]);

  test('every "instructor rating" figure in index.html and assets/i18n.js is the same value', () => {
    const all = [...figures(indexHtml), ...figures(i18nJs)];
    expect(all.length).toBeGreaterThan(8);
    expect(new Set(all)).toEqual(new Set(['4.6']));
  });

  test('the Udemy testimonial card shows 4.6 in both languages and no English text on the Spanish page', () => {
    mountIndex('es');
    const card = () =>
      (document.querySelector('[data-i18n="test.src3"]') as HTMLElement).closest('figure') as HTMLElement;

    const es = card().textContent!;
    expect(figures(es)).toEqual(['4.6', '4.6']);
    expect(es).not.toContain('Udemy · 4.6 instructor rating');
    expect(es).toContain('Udemy · 4.6 de rating de instructor');

    document.getElementById('lang-toggle')!.click();
    const en = card().textContent!;
    expect(figures(en)).toEqual(['4.6', '4.6']);
    expect(en).toContain('Udemy · 4.6 instructor rating');
  });
});
