import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(import.meta.dir, '..', 'assets', 'styles.css'), 'utf8');

type RGB = [number, number, number];

function parseBlockTokens(selectorRe: RegExp): Record<string, string> {
  const m = CSS.match(selectorRe);
  if (!m) throw new Error(`CSS block not found: ${selectorRe}`);
  const tokens: Record<string, string> = {};
  for (const tm of m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[tm[1]] = tm[2].trim();
  }
  return tokens;
}

function oklchToLinearRgb(raw: string): RGB {
  const m = raw.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/i);
  if (!m) throw new Error(`Unparseable oklch color: ${raw}`);
  const L = parseFloat(m[1]);
  const C = parseFloat(m[2]);
  const H = (parseFloat(m[3]) * Math.PI) / 180;
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const mm = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * mm + 1.7076147010 * s;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  return [clamp(r), clamp(g), clamp(bl)];
}

function blendLinear(fg: RGB, bg: RGB, alpha: number): RGB {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function lum([r, g, b]: RGB): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: RGB, b: RGB): number {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('WCAG AA contrast tokens (#97)', () => {
  const dark = parseBlockTokens(/:root\s*\{([\s\S]*?)\}/);
  const light = parseBlockTokens(/\[data-theme="light"\]\s*\{([\s\S]*?)\}/);
  const auxLight = parseBlockTokens(/html\[data-surface="aux"\]:not\(\[data-theme="dark"\]\)\s*\{([\s\S]*?)\}/);

  test('dark and light themes keep every text pair >= 4.5:1 and status borders >= 3.0:1', () => {
    for (const [themeName, tokens] of [
      ['dark', dark],
      ['light', light],
    ] as const) {
      const bg = oklchToLinearRgb(tokens['--bg']);
      const bgElev = oklchToLinearRgb(tokens['--bg-elev']);
      const bgElev2 = oklchToLinearRgb(tokens['--bg-elev-2']);
      const fgDim = oklchToLinearRgb(tokens['--fg-dim']);
      const accent = oklchToLinearRgb(tokens['--accent']);
      const accentWarm = oklchToLinearRgb(tokens['--accent-warm']);
      const ok = oklchToLinearRgb(tokens['--status-ok']);
      const okBorder = oklchToLinearRgb(tokens['--status-ok-border']);
      const err = oklchToLinearRgb(tokens['--status-err']);
      const errBorder = oklchToLinearRgb(tokens['--status-err-border']);
      const live = oklchToLinearRgb(tokens['--status-live']);
      const codeNum = oklchToLinearRgb(tokens['--code-num']);

      // Text pairs >= 4.5:1
      const pairs: Array<[string, RGB, RGB, number]> = [
        [`${themeName} --fg-dim / --bg`, fgDim, bg, 4.5],
        [`${themeName} --fg-dim / --bg-elev`, fgDim, bgElev, 4.5],
        [`${themeName} --fg-dim / --bg-elev-2`, fgDim, bgElev2, 4.5],
        [`${themeName} --code-num / --bg-elev`, codeNum, bgElev, 4.5],
        [`${themeName} --status-ok / --bg`, ok, bg, 4.5],
        [`${themeName} --status-err / --bg`, err, bg, 4.5],
        [`${themeName} --status-live / 12% tint`, live, blendLinear(live, bgElev, 0.12), 4.5],
        [`${themeName} --accent-warm / 10% tint`, accentWarm, blendLinear(accentWarm, bgElev, 0.10), 4.5],
        [`${themeName} --accent / 12% welcome-chip`, accent, blendLinear(accent, bgElev, 0.12), 4.5],
        [`${themeName} --accent / 10% legal draft`, accent, blendLinear(accent, bg, 0.10), 4.5],
        // Border/UI pairs >= 3.0:1
        [`${themeName} --status-ok-border / --bg`, okBorder, bg, 3.0],
        [`${themeName} --status-err-border / --bg`, errBorder, bg, 3.0],
      ];

      for (const [label, fgRgb, bgRgb, floor] of pairs) {
        const ratio = contrast(fgRgb, bgRgb);
        expect(ratio, `${label} = ${ratio.toFixed(2)}:1 (want >= ${floor}:1)`).toBeGreaterThanOrEqual(floor);
      }
    }
  });

  test('aux light prefers-color-scheme block matches [data-theme="light"] tokens', () => {
    for (const key of Object.keys(light)) {
      if (key.startsWith('--shadow')) continue;
      expect(auxLight[key], `aux light missing or drifted ${key}`).toBe(light[key]);
    }
  });

  test('status and code rules consume CSS custom properties (no bare oklch literals)', () => {
    for (const re of [
      /\.code-num\s*\{[^}]*\}/,
      /\.app-status-live\s*\{[^}]*\}/,
      /\.form-hint\[data-state="error"\]\s*\{[^}]*\}/,
      /\.form-hint\[data-state="ok"\]\s*\{[^}]*\}/,
      /\.form-status\[data-state="ok"\]\s*\{[^}]*\}/,
      /\.form-status\[data-state="error"\]\s*\{[^}]*\}/,
      /\.form-field input\[aria-invalid="true"\],\s*\.form-field textarea\[aria-invalid="true"\]\s*\{[^}]*\}/,
    ]) {
      const rule = CSS.match(re)?.[0] ?? '';
      expect(rule.length).toBeGreaterThan(0);
      expect(rule).not.toContain('oklch(');
      expect(rule).toContain('var(--');
    }
  });
});
