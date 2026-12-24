import { describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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

  test('requires file history instead of assigning a shallow checkout date to every page', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jsm-history-'));
    try {
      const missing = runValidator(ROOT, dir);
      expect(missing.exitCode).not.toBe(0);
      expect(missing.stderr.toString()).toContain('Git history unavailable');
      const repo = join(dir, 'history');
      const clone = Bun.spawnSync([
        'git', 'clone', '--quiet', '--no-checkout', '--depth=1', pathToFileURL(ROOT).href, repo,
      ]);
      expect(clone.exitCode).toBe(0);
      const shallow = runValidator(ROOT, repo);
      expect(shallow.exitCode).not.toBe(0);
      expect(shallow.stderr.toString()).toContain('shallow');
      const fetch = Bun.spawnSync(['git', '-C', repo, 'fetch', '--quiet', '--unshallow', 'origin', 'HEAD']);
      expect(fetch.exitCode).toBe(0);
      expect(runValidator(ROOT, repo).exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  test('fails when sitemap.xml lastmod lags behind git commit date (#104)', () => {
    const dir = makeSiteCopy();
    try {
      const smPath = join(dir, 'sitemap.xml');
      const xml = readFileSync(smPath, 'utf8').replace(
        /<lastmod>[^<]+<\/lastmod>/,
        '<lastmod>1970-01-01</lastmod>',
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
