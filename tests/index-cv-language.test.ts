import { describe, expect, test, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const CV_ES = 'cv/Jorge_Salgado_Miranda_CV_ES.html';
const CV_EN = 'cv/Jorge_Salgado_Miranda_CV_EN.html';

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

describe('hero "Download CV" button follows the page language', () => {
  const heroCv = () =>
    (document.querySelector('[data-i18n="hero.cta2"]') as HTMLElement).closest('a') as HTMLAnchorElement;

  test('Spanish page opens the Spanish CV, English page the English CV, and toggling switches it', () => {
    mountIndex('es');
    expect(document.documentElement.getAttribute('data-lang')).toBe('es');
    expect(heroCv().getAttribute('href')).toBe(CV_ES);

    document.getElementById('lang-toggle')!.click();
    expect(document.documentElement.getAttribute('data-lang')).toBe('en');
    expect(heroCv().getAttribute('href')).toBe(CV_EN);

    document.getElementById('lang-toggle')!.click();
    expect(document.documentElement.getAttribute('data-lang')).toBe('es');
    expect(heroCv().getAttribute('href')).toBe(CV_ES);
  });

  test('a visitor who saved English gets the English CV on load', () => {
    mountIndex('en');
    expect(document.documentElement.getAttribute('data-lang')).toBe('en');
    expect(heroCv().getAttribute('href')).toBe(CV_EN);
  });

  test('the href shipped in the HTML (before any script runs) is already the Spanish CV', () => {
    const source = new DOMParser().parseFromString(indexHtml, 'text/html');
    const link = source.querySelector('[data-i18n="hero.cta2"]')!.closest('a')!;
    expect(link.getAttribute('href')).toBe(CV_ES);
  });

  test('both CV paths stay in the HTML as full paths so the static link check sees them', () => {
    mountIndex('es');
    const a = heroCv();
    expect(a.getAttribute('data-href-es')).toBe(CV_ES);
    expect(a.getAttribute('data-href-en')).toBe(CV_EN);
  });
});
