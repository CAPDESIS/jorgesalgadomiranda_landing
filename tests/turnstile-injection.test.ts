import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

// Regression suite for #93: deploy.yml and write-contact-secrets.py omitted
// TURNSTILE_SECRET_KEY / TURNSTILE_SITE_KEY entirely, so Cloudflare
// Turnstile could not be enabled from GitHub Secrets and every deploy with
// RESEND_API_KEY overwrote api/secrets.php without the Turnstile secret.

const ROOT = join(import.meta.dir, '..');

const scratchDirs: string[] = [];
afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runGenerator(env: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'jsm93-'));
  scratchDirs.push(dir);
  mkdirSync(join(dir, 'api'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts', 'write-contact-secrets.py'), join(dir, 'scripts', 'write-contact-secrets.py'));
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv)) {
    if (key.startsWith('RESEND_') || key.startsWith('TURNSTILE_')) delete cleanEnv[key];
  }
  const result = spawnSync('python3', ['scripts/write-contact-secrets.py'], {
    cwd: dir,
    env: { ...cleanEnv, ...env },
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  const secretsPhp = join(dir, 'api', 'secrets.php');
  expect(existsSync(secretsPhp)).toBe(true);
  return readFileSync(secretsPhp, 'utf8');
}

describe('Turnstile secret propagation (#93)', () => {
  test('generator writes TURNSTILE_SECRET_KEY when configured', () => {
    const body = runGenerator({ TURNSTILE_SECRET_KEY: '0x4testsecret' });
    expect(body).toContain('TURNSTILE_SECRET_KEY');
    expect(body).toContain('0x4testsecret');
  });

  test('generator keeps optional mode when Turnstile is not configured', () => {
    const body = runGenerator({ RESEND_API_KEY: 're_test' });
    expect(body).not.toContain('TURNSTILE_SECRET_KEY');
    expect(body).toContain('RESEND_API_KEY');
  });

  test('deploy.yml wires both Turnstile secrets end to end', () => {
    const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');
    // Secret key reaches the generator step environment.
    expect(workflow).toContain('TURNSTILE_SECRET_KEY: ${{ secrets.TURNSTILE_SECRET_KEY }}');
    // Site key reaches the token injection step environment.
    expect(workflow).toContain('TURNSTILE_SITE_KEY: ${{ secrets.TURNSTILE_SITE_KEY }}');
    // The meta tag in index.html is filled from the site key.
    expect(workflow).toContain('jsm-turnstile-site-key');
    // Generator also runs when only Turnstile (no Resend) is configured.
    expect(workflow).toContain('"$TURNSTILE_SECRET_KEY"');
  });

  test('site-key injection replaces only the turnstile meta content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jsm93-'));
    scratchDirs.push(dir);
    const html = '<meta name="jsm-turnstile-site-key" content="" />\n<meta name="other" content="keep-me" />\n';
    const { writeFileSync } = require('node:fs') as typeof import('node:fs');
    writeFileSync(join(dir, 'index.html'), html);
    const result = spawnSync(
      'python3',
      [
        '-c',
        "import os,pathlib,re; f=pathlib.Path('index.html'); s=f.read_text(); s2=re.sub(r'(<meta name=\"jsm-turnstile-site-key\" content=\")[^\"]*(\")', lambda m: m.group(1) + os.environ['TURNSTILE_SITE_KEY'] + m.group(2), s, count=1); assert s2 != s; f.write_text(s2)",
      ],
      { cwd: dir, env: { ...process.env, TURNSTILE_SITE_KEY: '0x4AAAAtest' }, encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    const out = readFileSync(join(dir, 'index.html'), 'utf8');
    expect(out).toContain('<meta name="jsm-turnstile-site-key" content="0x4AAAAtest" />');
    expect(out).toContain('<meta name="other" content="keep-me" />');
  });
});
