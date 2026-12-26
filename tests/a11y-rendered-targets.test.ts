import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';

const ROOT = join(import.meta.dir, '..');
const CSS = readFileSync(join(ROOT, 'assets', 'styles.css'), 'utf8');
const MIN = 44;

// Widths that hit each nav breakpoint: phone (<=440), tablet and desktop.
const WIDTHS = [320, 375, 768, 1280];

/** Mounts a page at a viewport width with the site sheet plus its own <style> blocks. */
function mount(page: string, width: number) {
  const html = readFileSync(join(ROOT, page), 'utf8');
  const inline = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const body = html
    .slice(html.search(/<body\b[^>]*>/i))
    .replace(/^<body\b[^>]*>/i, '')
    .replace(/<\/body>[\s\S]*$/i, '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');
  const window = new Window({ width, height: 812 });
  const { document } = window;
  for (const css of [CSS, ...inline]) {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
  }
  document.body.className = html.match(/<body\b[^>]*class="([^"]*)"/i)?.[1] ?? '';
  document.body.innerHTML = body;
  return window;
}

/** The smallest box the cascade guarantees for an element on one axis. */
function floor(window: Window, el: any, axis: 'width' | 'height'): number {
  const style = window.getComputedStyle(el);
  // Browsers ignore width and height on an inline link or label, unless its
  // parent is flex or grid. happy-dom reports '' for their default `inline`.
  if (/^(A|LABEL)$/.test(el.tagName) && /^(inline)?$/.test(style.display)) {
    const parent = window.getComputedStyle(el.parentElement).display;
    if (!/flex|grid/.test(parent)) return 0;
  }
  const fixed = parseFloat(style.getPropertyValue(axis)) || 0;
  const min = parseFloat(style.getPropertyValue(`min-${axis}`)) || 0;
  return Math.max(fixed, min);
}

function tooSmall(page: string, selectors: Array<[string, Array<'width' | 'height'>]>) {
  const failures: string[] = [];
  for (const width of WIDTHS) {
    const window = mount(page, width);
    for (const [selector, axes] of selectors) {
      const found = [...window.document.querySelectorAll(selector)];
      if (found.length === 0) failures.push(`${page} ${selector}: no element matches`);
      for (const el of found) {
        for (const axis of axes) {
          const size = floor(window, el, axis);
          if (size < MIN) failures.push(`${page} @${width} ${selector} ${axis}=${size}`);
        }
      }
    }
    window.happyDOM.abort();
  }
  return [...new Set(failures)];
}

const BOTH: Array<'width' | 'height'> = ['width', 'height'];
const TALL: Array<'width' | 'height'> = ['height'];

describe('controls keep a 44px target at every breakpoint (#100)', () => {
  test('home: nav, drawer, welcome modal and carousel controls', () => {
    expect(
      tooSmall('index.html', [
        ['.nav-brand', BOTH],
        ['.nav-links a', TALL],
        ['#lang-toggle', TALL],
        ['#theme-toggle', BOTH],
        ['#nav-burger', BOTH],
        ['.nav-drawer-close', BOTH],
        ['.welcome-close', BOTH],
        ['.welcome-actions a', TALL],
        ['.test-nav', BOTH],
        ['.test-dot', BOTH],
      ]),
    ).toEqual([]);
  });

  test('home: footer links, open-source buttons and cookie banner', () => {
    expect(
      tooSmall('index.html', [
        ['.footer-link', BOTH],
        ['.footer-top', BOTH],
        ['.oss-btn', TALL],
        ['.cookie-banner-btn', TALL],
        ['.cookie-prefs-row', TALL],
      ]),
    ).toEqual([]);
  });

  test('404: header and footer controls', () => {
    expect(
      tooSmall('404.html', [
        ['.aux-shell-nav a', TALL],
        ['#theme-toggle', BOTH],
        ['.aux-shell-footer a', BOTH],
      ]),
    ).toEqual([]);
  });

  // [data-magnetic] turns the button into a flex box, where `place-items`
  // no longer centers the icon on the horizontal axis.
  test('home: the theme icon stays centered in its button', () => {
    for (const width of WIDTHS) {
      const window = mount('index.html', width);
      const style = window.getComputedStyle(window.document.querySelector('#theme-toggle')!);
      expect(style.getPropertyValue('justify-content')).toBe('center');
      window.happyDOM.abort();
    }
  });

  // Taller rows must not push the top of a fixed banner off a short screen.
  test('cookie banners scroll instead of growing past the viewport', () => {
    for (const [page, selector] of [
      ['index.html', '.cookie-banner'],
      ['legal/cookies.html', '.aux-cookie-banner'],
    ]) {
      const window = mount(page, 320);
      const style = window.getComputedStyle(window.document.querySelector(selector)!);
      expect(style.getPropertyValue('overflow-y')).toBe('auto');
      expect(style.getPropertyValue('max-height')).toStartWith('calc(812px');
      window.happyDOM.abort();
    }
  });

  for (const page of ['legal/privacy.html', 'legal/terms.html', 'legal/cookies.html']) {
    test(`${page}: header, footer and cookie banner controls`, () => {
      expect(
        tooSmall(page, [
          ['.aux-shell-nav a', TALL],
          ['#theme-toggle', BOTH],
          ['.legal-main > footer a', BOTH],
          ['.aux-cookie-trigger', BOTH],
          ['.aux-cookie-banner__btn', TALL],
          ['.aux-cookie-banner__prefs label', TALL],
        ]),
      ).toEqual([]);
    });
  }
});

describe('404 page keeps its own heading layout (#99)', () => {
  test('the home page .hero grid does not split the error number', () => {
    const window = mount('404.html', 1280);
    const heading = window.document.querySelector('h1.hero')!;
    const style = window.getComputedStyle(heading);
    expect(heading.textContent).toBe('404');
    expect(style.getPropertyValue('display')).toBe('block');
    expect(parseFloat(style.getPropertyValue('min-height'))).toBe(0);
    expect(parseFloat(style.getPropertyValue('padding-top'))).toBe(0);
    window.happyDOM.abort();
  });
});
