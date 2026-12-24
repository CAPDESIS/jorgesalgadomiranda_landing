import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const CSS = readFileSync(join(ROOT, 'assets', 'styles.css'), 'utf8');
const TICKETS = readFileSync(join(ROOT, 'docs', 'TICKETS.md'), 'utf8');

function extractStackController(): string {
  const start = HTML.indexOf('// ============ STACK TOOLTIPS');
  const end = HTML.indexOf('// ============ ATTRIBUTION SIGNATURE');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('stack tooltips controller markers not found in index.html');
  }
  return HTML.slice(start, end);
}

describe('Lo Más Fresh card logo (#107)', () => {
  test('renders local app-icon-img pointing to an existing WebP asset and retires T-108 from BLOCKED', () => {
    const match = HTML.match(/<div class="app-icon app-icon-lf">([\s\S]*?)<\/div>/);
    expect(match).not.toBeNull();
    expect(match![1]).toContain('class="app-icon-img"');
    const srcMatch = match![1].match(/src="([^"]+)"/);
    expect(srcMatch).not.toBeNull();
    expect(existsSync(join(ROOT, srcMatch![1]))).toBe(true);

    const blockedSection = TICKETS.split('## BLOCKED, need user action')[1]?.split('---')[0] ?? '';
    expect(blockedSection).not.toContain('T-108');
    expect(TICKETS).toContain('T-108');
  });
});

describe('Stack tooltips keyboard and touch accessibility (#109)', () => {
  test('every one of the 36 stack tips has a unique id and matching focusable button', () => {
    const template = document.createElement('template');
    template.innerHTML = HTML;
    const page = template.content;
    expect(page.querySelectorAll('ul.stack-list')).toHaveLength(6);
    const tips = page.querySelectorAll('ul.stack-list span.stack-tip');
    const buttons = page.querySelectorAll('ul.stack-list button.stack-row-btn');
    expect(tips).toHaveLength(36);
    expect(buttons).toHaveLength(36);

    const describedBy = new Set<string>();
    for (const tip of tips) {
      expect(tip.getAttribute('role')).toBe('tooltip');
      expect(tip.id).not.toBe('');
      expect(page.getElementById(tip.id)).toBe(tip);
      const button = tip.closest('li')?.querySelector('button.stack-row-btn');
      expect(button?.getAttribute('type')).toBe('button');
      expect(button?.hasAttribute('disabled')).toBe(false);
      expect(button?.getAttribute('aria-expanded')).toBe('false');
      expect(button?.getAttribute('aria-describedby')).toBe(tip.id);
      describedBy.add(tip.id);
    }
    expect(describedBy.size).toBe(36);
    expect(CSS).toContain('.stack-list li.is-open .stack-tip');
    expect(CSS).toContain('.stack-row-btn:focus-visible');
    expect(CSS).toContain('min-height: 44px;');
  });

  test('click toggles .is-open and aria-expanded, second click closes first, Escape closes', () => {
    const ulMatches = [...HTML.matchAll(/<ul class="stack-list">[\s\S]*?<\/ul>/g)];
    document.body.innerHTML = ulMatches[0][0];
    new Function(extractStackController())();

    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.stack-row-btn'));
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    const first = buttons[0];
    const second = buttons[1];
    const firstLi = first.closest('li')!;
    const secondLi = second.closest('li')!;

    first.click();
    expect(firstLi.classList.contains('is-open')).toBe(true);
    expect(first.getAttribute('aria-expanded')).toBe('true');

    second.click();
    expect(firstLi.classList.contains('is-open')).toBe(false);
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(secondLi.classList.contains('is-open')).toBe(true);
    expect(second.getAttribute('aria-expanded')).toBe('true');

    second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(secondLi.classList.contains('is-open')).toBe(false);
    expect(second.getAttribute('aria-expanded')).toBe('false');
  });
});
