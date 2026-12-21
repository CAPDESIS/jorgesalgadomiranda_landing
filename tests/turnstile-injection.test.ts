import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const INJECT_STEP = 'Inject production tokens (optional, skip silently if secret missing)';
const PAIR_STEP = 'Require a complete Turnstile key pair';
const ASSERT_STEP = 'Assert contact Resend secrets are live';
const GEN_RUN = 'python3 scripts/write-contact-secrets.py';

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jsm93-'));
  scratchDirs.push(dir);
  return dir;
}

// Returns the `run: |` body of the named deploy.yml step, verbatim.
function stepRun(name: string): string {
  const lines = readFileSync(join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8').split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const runAt = lines.findIndex((l, i) => i > start && /^\s+run: \|\s*$/.test(l));
  expect(runAt).toBeGreaterThan(start);
  const indent = lines[runAt + 1].match(/^\s*/)![0].length;
  const body: string[] = [];
  for (let i = runAt + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() !== '' && line.match(/^\s*/)![0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

function runStep(nameOrScript: string, cwd: string, env: Record<string, string>) {
  const script = nameOrScript.includes('\n') || nameOrScript.startsWith('python3 ') ? nameOrScript : stepRun(nameOrScript);
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv)) {
    if (key.startsWith('RESEND_') || key.startsWith('TURNSTILE_')) delete cleanEnv[key];
  }
  return spawnSync('bash', ['-c', script], { cwd, env: { ...cleanEnv, ...env }, encoding: 'utf8' });
}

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

  test('site-key injection step replaces only the turnstile meta content', () => {
    const dir = scratch();
    writeFileSync(
      join(dir, 'index.html'),
      '<meta name="jsm-turnstile-site-key" content="" />\n<meta name="other" content="keep-me" />\n',
    );
    const result = runStep(INJECT_STEP, dir, { TURNSTILE_SITE_KEY: '0x4AAAAtest' });
    expect(result.status).toBe(0);
    const out = readFileSync(join(dir, 'index.html'), 'utf8');
    expect(out).toContain('<meta name="jsm-turnstile-site-key" content="0x4AAAAtest" />');
    expect(out).toContain('<meta name="other" content="keep-me" />');
  });
});

// The tests below execute the real `run:` blocks of deploy.yml, not copies.
describe('Turnstile key pair is all-or-nothing at deploy time (#93)', () => {
  const cases: Array<[string, Record<string, string>, number]> = [
    ['both keys', { TURNSTILE_SECRET_KEY: '0x4secret', TURNSTILE_SITE_KEY: '0x4AAAAsite' }, 0],
    ['neither key', {}, 0],
    ['only the secret key', { TURNSTILE_SECRET_KEY: '0x4secret' }, 1],
    ['only the site key', { TURNSTILE_SITE_KEY: '0x4AAAAsite' }, 1],
  ];
  for (const [label, env, expected] of cases) {
    test(`pair step: ${label} exits ${expected}`, () => {
      const result = runStep(PAIR_STEP, scratch(), env);
      expect(result.status).toBe(expected);
      if (expected === 1) {
        expect(result.stdout).toContain('::error::');
        expect(result.stdout).toContain('Set both Turnstile secrets or neither');
      }
    });
  }
});

describe('Assert step accepts a Turnstile-only deploy without RESEND_API_KEY (#93)', () => {
  function assertRun(env: Record<string, string>) {
    const dir = scratch();
    mkdirSync(join(dir, 'api'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    copyFileSync(join(ROOT, 'scripts', 'write-contact-secrets.py'), join(dir, 'scripts', 'write-contact-secrets.py'));
    writeFileSync(join(dir, 'index.html'), '<form action="/api/contact.php"></form>\n');
    writeFileSync(join(dir, 'api', 'contact.php'), '<?php\n');
    const gen = runStep(GEN_RUN, dir, env);
    expect(gen.status).toBe(0);
    return runStep(ASSERT_STEP, dir, env);
  }

  test('only TURNSTILE_SECRET_KEY: secrets.php is valid and the step passes', () => {
    const result = assertRun({ TURNSTILE_SECRET_KEY: '0x4secret' });
    expect(result.status).toBe(0);
  });

  test('only RESEND_API_KEY: the step passes', () => {
    const result = assertRun({ RESEND_API_KEY: 're_test' });
    expect(result.status).toBe(0);
  });

  test('both: the step passes', () => {
    const result = assertRun({ RESEND_API_KEY: 're_test', TURNSTILE_SECRET_KEY: '0x4secret' });
    expect(result.status).toBe(0);
  });

  test('secrets configured but secrets.php missing fails closed', () => {
    const dir = scratch();
    mkdirSync(join(dir, 'api'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<form action="/api/contact.php"></form>\n');
    writeFileSync(join(dir, 'api', 'contact.php'), '<?php\n');
    const result = runStep(ASSERT_STEP, dir, { TURNSTILE_SECRET_KEY: '0x4secret' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('was not generated');
  });
});
