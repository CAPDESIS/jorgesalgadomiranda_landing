import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');

const PAGES = [
  { file: 'index.html', locale: 'es_MX' },
  { file: '404.html', locale: 'en_US' },
  { file: 'legal/privacy.html', locale: 'en_US' },
  { file: 'legal/terms.html', locale: 'en_US' },
  { file: 'legal/cookies.html', locale: 'en_US' },
  { file: 'cv/Jorge_Salgado_Miranda_CV_ES.html', locale: 'es_MX' },
  { file: 'cv/Jorge_Salgado_Miranda_CV_EN.html', locale: 'en_US' },
];

function getMeta(html: string, attr: 'property' | 'name', key: string): string | null {
  const re = new RegExp(`<meta\\s+[^>]*${attr}="${key}"[^>]*content="([^"]*)"`, 'i');
  const m = html.match(re);
  return m ? m[1] : null;
}

describe('social metadata parity (#122)', () => {
  for (const { file, locale } of PAGES) {
    test(`${file} declares full OG and Twitter tags with locale ${locale}`, () => {
      const html = readFileSync(join(ROOT, file), 'utf-8');
      for (const prop of ['og:type', 'og:url', 'og:title', 'og:description', 'og:locale', 'og:image']) {
        expect(getMeta(html, 'property', prop)).toBeTruthy();
      }
      for (const name of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
        expect(getMeta(html, 'name', name)).toBeTruthy();
      }
      expect(getMeta(html, 'property', 'og:locale')).toBe(locale);
    });
  }

  test('index.html social copy is unified in Spanish matching og:locale=es_MX', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf-8');
    const ogTitle = getMeta(html, 'property', 'og:title') ?? '';
    const ogDesc = getMeta(html, 'property', 'og:description') ?? '';
    const twTitle = getMeta(html, 'name', 'twitter:title') ?? '';
    const twDesc = getMeta(html, 'name', 'twitter:description') ?? '';

    expect(ogTitle).toContain('Arquitecto de Software');
    expect(twTitle).toContain('Arquitecto de Software');
    expect(ogDesc).toContain('Auditorías de arquitectura');
    expect(twDesc).toBe(ogDesc);
    expect(ogTitle).toBe(twTitle);
  });

  test('404.html omits canonical link and keeps noindex, follow', () => {
    const html = readFileSync(join(ROOT, '404.html'), 'utf-8');
    expect(html).not.toMatch(/rel="canonical"/i);
    expect(getMeta(html, 'name', 'robots')).toContain('noindex');
    expect(getMeta(html, 'name', 'robots')).toContain('follow');
  });
});
