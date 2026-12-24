import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const CSS = readFileSync(join(ROOT, 'assets', 'styles.css'), 'utf8');

function extractSection(startMarker: string, endMarker: string): string {
  const start = HTML.indexOf(startMarker);
  const end = HTML.indexOf(endMarker);
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`markers not found: ${startMarker} .. ${endMarker}`);
  }
  return HTML.slice(start, end);
}

describe('Accessibility: tap targets, heading hierarchy, and reduced-motion (#100)', () => {
  test('key interactive controls meet >=44x44px target size', () => {
    const targets: Array<[RegExp, string]> = [
      [/\.toggle-theme\s*\{[^}]*\}/, '44px'],
      [/\.nav-burger\s*\{[^}]*\}/, '44px'],
      [/\.nav-drawer-close\s*\{[^}]*\}/, '44px'],
      [/\.welcome-close\s*\{[^}]*\}/, '44px'],
      [/\.test-dot\s*\{[^}]*\}/, '44px'],
    ];
    for (const [re, minSize] of targets) {
      const block = CSS.match(re)?.[0] ?? '';
      expect(block).toContain(`width: ${minSize}`);
      expect(block).toContain(`height: ${minSize}`);
    }
  });

  test('index.html starts with h1 and has no heading-level skips (e.g. h2 -> h4)', () => {
    const levels = [...HTML.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
    expect(levels.length).toBeGreaterThan(10);
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i += 1) {
      expect(levels[i]).toBeLessThanOrEqual(levels[i - 1] + 1);
    }
  });

  test('data-count, runScramble, and [data-parallax] respect prefers-reduced-motion: reduce', () => {
    const code = extractSection(
      '// ============ REVEAL + COUNT-UP + SCRAMBLE',
      '// ============ JSON PANEL TYPEWRITER',
    );
    document.body.innerHTML = `
      <div data-reveal>
        <span id="cnt" data-count="42" data-suffix="+">0</span>
        <span id="scr" data-scramble>Hello World</span>
      </div>
      <div id="px" data-parallax="0.1"></div>
    `;
    const prevMatchMedia = window.matchMedia;
    const prevIO = (globalThis as any).IntersectionObserver;
    const prevRAF = globalThis.requestAnimationFrame;
    let rafCalls = 0;
    let ioCallback: ((entries: Array<{ isIntersecting: boolean; target: Element }>) => void) | null = null;
    (window as any).matchMedia = (q: string) => ({ matches: q.includes('prefers-reduced-motion: reduce') });
    (globalThis as any).requestAnimationFrame = () => {
      rafCalls += 1;
      return rafCalls;
    };
    (globalThis as any).IntersectionObserver = class {
      constructor(cb: typeof ioCallback) {
        ioCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    try {
      const root = document.documentElement;
      new Function('root', code)(root);
      const reveal = document.querySelector('[data-reveal]')!;
      ioCallback!([{ isIntersecting: true, target: reveal }]);

      expect(rafCalls).toBe(0);
      expect(document.getElementById('cnt')!.textContent).toBe('42+');
      expect(document.getElementById('scr')!.textContent).toBe('Hello World');

      Object.defineProperty(window, 'scrollY', { value: 500, configurable: true });
      window.dispatchEvent(new Event('scroll'));
      expect((document.getElementById('px') as HTMLElement).style.transform).toBe('');
    } finally {
      window.matchMedia = prevMatchMedia;
      (globalThis as any).IntersectionObserver = prevIO;
      globalThis.requestAnimationFrame = prevRAF;
    }
  });
});
