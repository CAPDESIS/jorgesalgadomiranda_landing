import { describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const VALIDATOR = join(ROOT, 'scripts', 'validate-static-site.py');

function runValidator(siteRoot: string, gitRoot: string = ROOT) {
  return Bun.spawnSync(['python3', VALIDATOR], {
    env: { ...process.env, JSM_SITE_ROOT: siteRoot, JSM_GIT_ROOT: gitRoot },
  });
}

function makeSiteCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jsm-seo-test-'));
  cpSync(ROOT, dir, {
    recursive: true,
    filter: (src) => !src.includes('/.git') && !src.includes('/node_modules'),
  });
  return dir;
}

describe('SEO hreflang/canonical (#102) and sitemap lastmod (#104)', () => {
  test('real repository passes validate-static-site.py', () => {
    const res = runValidator(ROOT, ROOT);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.toString()).toContain('Static site validation OK');
  });

  test('fails when index.html advertises hreflang="en" pointing to ?lang=en (#102)', () => {
    const dir = makeSiteCopy();
    try {
      const idxPath = join(dir, 'index.html');
      const html = readFileSync(idxPath, 'utf8').replace(
        '<link rel="alternate" hreflang="x-default" href="https://jorgesalgadomiranda.com/" />',
        '<link rel="alternate" hreflang="en" href="https://jorgesalgadomiranda.com/?lang=en" />\n<link rel="alternate" hreflang="x-default" href="https://jorgesalgadomiranda.com/" />',
      );
      writeFileSync(idxPath, html, 'utf8');
      const res = runValidator(dir, ROOT);
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr.toString() + res.stdout.toString()).toContain('#102');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('fails when sitemap.xml lastmod lags behind git commit date (#104)', () => {
    const dir = makeSiteCopy();
    try {
      const smPath = join(dir, 'sitemap.xml');
      const xml = readFileSync(smPath, 'utf8').replace(
        '<lastmod>2026-12-23</lastmod>',
        '<lastmod>2026-06-29</lastmod>',
      );
      writeFileSync(smPath, xml, 'utf8');
      const res = runValidator(dir, ROOT);
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr.toString() + res.stdout.toString()).toContain('#104');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
