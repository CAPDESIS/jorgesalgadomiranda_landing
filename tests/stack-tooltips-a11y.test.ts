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
    const blocks = [...HTML.matchAll(/<ul class="stack-list">([\s\S]*?)<\/ul>/g)];
    expect(blocks.length).toBe(6);

    const tipIds = new Set<string>();
    const describedBy: string[] = [];
    for (const b of blocks) {
      for (const t of b[1].matchAll(/<span class="stack-tip" id="([^"]+)" role="tooltip">/g)) {
        expect(tipIds.has(t[1])).toBe(false);
        tipIds.add(t[1]);
      }
      for (const btn of b[1].matchAll(/<button type="button" class="stack-row-btn" aria-describedby="([^"]+)" aria-expanded="false">/g)) {
        describedBy.push(btn[1]);
      }
    }
    expect(tipIds.size).toBe(36);
    expect(describedBy.length).toBe(36);
    for (const id of describedBy) {
      expect(tipIds.has(id)).toBe(true);
    }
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
