import { describe, expect, test, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
const stylesCss = readFileSync(join(ROOT, 'assets/styles.css'), 'utf8');
const i18nJs = readFileSync(join(ROOT, 'assets/i18n.js'), 'utf8');
const consentJs = readFileSync(join(ROOT, 'assets/js/consent.js'), 'utf8');
const welcomeModalJs = readFileSync(join(ROOT, 'assets/js/welcome-modal.js'), 'utf8');
const emailValidationJs = readFileSync(join(ROOT, 'assets/js/email-validation.js'), 'utf8');
const cookieBannerJs = readFileSync(join(ROOT, 'assets/js/cookie-banner.js'), 'utf8');
const i18nUtilsJs = readFileSync(join(ROOT, 'assets/js/i18n-utils.js'), 'utf8');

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

function mountIndexDom(): void {
  const bodyMatch = indexHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  if (!bodyMatch) throw new Error('missing body in index.html');
  document.documentElement.setAttribute('lang', 'es');
  document.documentElement.setAttribute('data-lang', 'es');
  document.documentElement.setAttribute('data-theme', 'dark');
  document.documentElement.className = '';
  document.body.innerHTML = bodyMatch[1];

  const loadScript = (code: string) => {
    // eslint-disable-next-line no-new-func
    new Function(code)();
  };
  loadScript(consentJs);
  loadScript(i18nJs);
  loadScript(i18nUtilsJs);
  loadScript(welcomeModalJs);
  loadScript(emailValidationJs);
  loadScript(cookieBannerJs);
}

describe('index.html resilience (#108) & dialog coordination (#112)', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const originalGlobalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalNavigatorLangDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language')
    || Object.getOwnPropertyDescriptor(navigator, 'language');
  const originalIntersectionObserver = (globalThis as any).IntersectionObserver;
  const originalSetTimeout = globalThis.setTimeout;

  afterEach(() => {
    if (originalLocalStorageDesc) {
      Object.defineProperty(window, 'localStorage', originalLocalStorageDesc);
    }
    if (originalGlobalLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', originalGlobalLocalStorageDesc);
    }
    if (originalNavigatorLangDesc) {
      Object.defineProperty(navigator, 'language', originalNavigatorLangDesc);
    }
    (globalThis as any).IntersectionObserver = originalIntersectionObserver;
    globalThis.setTimeout = originalSetTimeout;
    document.body.innerHTML = '';
    document.documentElement.className = '';
    try {
      localStorage.clear();
    } catch {
      // ignore if overridden
    }
  });

  test('CSS gates [data-reveal] opacity behind html.js-reveal-ready and has noscript fallback (#108)', () => {
    expect(stylesCss).toContain('html.js-reveal-ready [data-reveal]');
    expect(stylesCss).not.toMatch(/^\s*\[data-reveal\]\s*\{/m);
    expect(indexHtml).toMatch(/<noscript><style>\[data-reveal\]\{opacity:1!important;transform:none!important;\}<\/style><\/noscript>/);
  });

  test('normalizes invalid localStorage.lang (es-MX) without crashing and keeps controls operable (#108)', () => {
    Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'es-MX' });
    localStorage.setItem('lang', 'es-MX');
    localStorage.setItem('theme', 'invalid-theme');
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const timers: Array<() => void> = [];
    globalThis.setTimeout = ((fn: TimerHandler) => {
      if (typeof fn === 'function') timers.push(fn as () => void);
      return timers.length;
    }) as any;

    mountIndexDom();
    const inlineScripts = extractInlineScripts(indexHtml);
    expect(() => inlineScripts.forEach((code) => new Function(code)())).not.toThrow();

    expect(document.documentElement.getAttribute('data-lang')).toBe('es');
    expect(document.documentElement.classList.contains('js-reveal-ready')).toBe(true);

    const langToggle = document.getElementById('lang-toggle')!;
    langToggle.click();
    expect(document.documentElement.getAttribute('data-lang')).toBe('en');

    const navBurger = document.getElementById('nav-burger')!;
    const navDrawer = document.getElementById('nav-drawer')!;
    navBurger.click();
    expect(navDrawer.classList.contains('open') || navBurger.getAttribute('aria-expanded') === 'true').toBe(true);
  });

  test('handles throwing localStorage getter (SecurityError) across main script and cookie actions (#108)', () => {
    const throwingGetter = () => {
      throw new DOMException('Storage disabled', 'SecurityError');
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, get: throwingGetter });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: throwingGetter });
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.setTimeout = ((fn: TimerHandler) => {
      if (typeof fn === 'function') (fn as () => void)();
      return 1;
    }) as any;

    mountIndexDom();
    const inlineScripts = extractInlineScripts(indexHtml);
    expect(() => inlineScripts.forEach((code) => new Function(code)())).not.toThrow();

    const banner = document.getElementById('cookie-banner')!;
    for (const id of ['cookie-accept', 'cookie-reject', 'cookie-save']) {
      banner.dataset.open = 'true';
      expect(() => document.getElementById(id)!.click()).not.toThrow();
      expect(banner.dataset.open).toBe('false');
    }
  });

  test('welcome-modal z-index sits strictly above cookie-banner and defers while cookie banner is open (#112)', () => {
    const cookieZ = indexHtml.match(/\.cookie-banner\s*\{[\s\S]*?z-index:\s*(\d+)/);
    const modalZ = stylesCss.match(/\.welcome-modal\s*\{[\s\S]*?z-index:\s*(\d+)/);
    expect(cookieZ).not.toBeNull();
    expect(modalZ).not.toBeNull();
    expect(Number(modalZ![1])).toBeGreaterThan(Number(cookieZ![1]));

    localStorage.clear();
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number) => {
      if (typeof fn === 'function') scheduled.push({ fn: fn as () => void, ms: ms ?? 0 });
      return scheduled.length;
    }) as any;

    mountIndexDom();
    const inlineScripts = extractInlineScripts(indexHtml);
    inlineScripts.forEach((code) => new Function(code)());

    const banner = document.getElementById('cookie-banner')!;
    const modal = document.getElementById('welcome-modal')!;

    // Trigger cookie banner (600ms) first.
    const cookieTimer = scheduled.find((t) => t.ms === 600);
    expect(cookieTimer).toBeDefined();
    cookieTimer!.fn();
    expect(banner.dataset.open).toBe('true');

    // Now trigger welcome modal (12000ms): must defer instead of overlapping.
    const modalTimer = scheduled.find((t) => t.ms === 12000);
    expect(modalTimer).toBeDefined();
    modalTimer!.fn();
    expect(modal.dataset.open).not.toBe('true');

    // Accepting cookies closes the banner and opens the deferred modal.
    document.getElementById('cookie-accept')!.click();
    expect(banner.dataset.open).toBe('false');
    expect(modal.dataset.open).toBe('true');
  });
});
