import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../assets/js/welcome-modal.js';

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

describe('Accessibility: focus rings, modal focus return, and tab ARIA (#98)', () => {
  test('form inputs and .tech-chip-focus preserve visible :focus-visible rings', () => {
    const formFocusBlock = CSS.match(/\.form-field input:focus,[\s\S]*?\}/);
    expect(formFocusBlock).not.toBeNull();
    expect(formFocusBlock![0]).not.toContain('outline: none');
    expect(CSS).toContain('.form-field input:focus-visible');

    const chipFocusBlock = CSS.match(/\.tech-chip-focus\s*\{[\s\S]*?\}/);
    expect(chipFocusBlock).not.toBeNull();
    expect(chipFocusBlock![0]).not.toContain('opacity: 0');
    expect(CSS).toContain('.tech-chip-focus:focus-visible');
  });

  test('.test-dot tabs explicitly toggle aria-selected="true"/"false"', () => {
    const dotsMarkup = HTML.match(/<div class="test-dots"[\s\S]*?<\/div>/);
    expect(dotsMarkup).not.toBeNull();
    const initialDots = [...dotsMarkup![0].matchAll(/aria-selected="(true|false)"/g)].map((m) => m[1]);
    expect(initialDots).toEqual(['true', 'false', 'false', 'false', 'false', 'false']);

    const stageMarkup = HTML.match(/<div class="test-stage"[\s\S]*?<\/div>\s*<\/div>/);
    expect(stageMarkup).not.toBeNull();
    document.body.innerHTML = `<div class="test-stage">
      <div class="test-slide is-active"></div>
      <div class="test-slide"></div>
      <div class="test-dots" role="tablist">
        <button type="button" class="test-dot is-active" data-go="0" aria-selected="true" role="tab"></button>
        <button type="button" class="test-dot" data-go="1" aria-selected="false" role="tab"></button>
      </div>
    </div>`;
    const prevMatchMedia = window.matchMedia;
    const prevIO = (globalThis as any).IntersectionObserver;
    (window as any).matchMedia = () => ({ matches: true });
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      disconnect() {}
    };
    try {
      new Function(extractSection('// ============ TESTIMONIALS ROTATOR', '// ============ WELCOME MODAL'))();
      const dots = Array.from(document.querySelectorAll<HTMLButtonElement>('.test-dot'));
      dots[1].click();
      expect(dots[0].getAttribute('aria-selected')).toBe('false');
      expect(dots[1].getAttribute('aria-selected')).toBe('true');
      dots[0].click();
      expect(dots[0].getAttribute('aria-selected')).toBe('true');
      expect(dots[1].getAttribute('aria-selected')).toBe('false');
    } finally {
      window.matchMedia = prevMatchMedia;
      (globalThis as any).IntersectionObserver = prevIO;
    }
  });

  test('#welcome-modal restores focus to previous activeElement on close', () => {
    const prevSetTimeout = globalThis.setTimeout;
    const origClear = localStorage.clear.bind(localStorage);
    let scheduledFn: (() => void) | null = null;
    (globalThis as any).setTimeout = (fn: () => void) => {
      scheduledFn = fn;
      return 1;
    };
    origClear();
    document.body.innerHTML = `
      <button id="opener" type="button">Opener</button>
      <div class="welcome-modal" id="welcome-modal" role="dialog" aria-modal="true" aria-hidden="true">
        <button id="welcome-close" type="button">Close</button>
        <button id="welcome-dismiss" type="button">Dismiss</button>
        <button id="welcome-accept" type="button">Accept</button>
      </div>
    `;
    try {
      const opener = document.getElementById('opener') as HTMLButtonElement;
      opener.focus();
      expect(document.activeElement).toBe(opener);

      new Function(extractSection('// ============ WELCOME MODAL', '// ============ CONTACT FORM'))();
      expect(scheduledFn).not.toBeNull();
      scheduledFn!();
      expect(document.activeElement).toBe(document.getElementById('welcome-close'));

      (document.getElementById('welcome-close') as HTMLButtonElement).click();
      expect(document.activeElement).toBe(opener);
    } finally {
      globalThis.setTimeout = prevSetTimeout;
    }
  });
});
