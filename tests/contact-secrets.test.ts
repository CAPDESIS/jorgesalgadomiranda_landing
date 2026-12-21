import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

// Regression suite for #86: scripts/write-contact-secrets.py used to emit
// Python dict syntax via pprint.pformat into api/secrets.php, a fatal PHP
// parse error that took /api/contact.php down (HTTP 500) on any deploy with
// RESEND_API_KEY configured. The generated file must be valid PHP and must
// round-trip values containing quotes, backslashes and $ exactly.

const ROOT = join(import.meta.dir, '..');
const hasPhp = spawnSync('php', ['-v'], { encoding: 'utf8' }).status === 0;
const run = hasPhp ? test : test.skip;

const scratchDirs: string[] = [];
afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function generateSecrets(env: Record<string, string>): { dir: string; secretsPhp: string } {
  const dir = mkdtempSync(join(tmpdir(), 'jsm86-'));
  scratchDirs.push(dir);
  mkdirSync(join(dir, 'api', 'lib'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts', 'write-contact-secrets.py'), join(dir, 'scripts', 'write-contact-secrets.py'));
  copyFileSync(join(ROOT, 'api', 'lib', 'bootstrap-env.php'), join(dir, 'api', 'lib', 'bootstrap-env.php'));
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv)) {
    if (key.startsWith('RESEND_')) delete cleanEnv[key];
  }
  const result = spawnSync('python3', ['scripts/write-contact-secrets.py'], {
    cwd: dir,
    env: { ...cleanEnv, ...env },
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  const secretsPhp = join(dir, 'api', 'secrets.php');
  expect(existsSync(secretsPhp)).toBe(true);
  return { dir, secretsPhp };
}

describe('write-contact-secrets.py (#86)', () => {
  run('generates valid PHP that round-trips tricky values exactly', () => {
    const { secretsPhp } = generateSecrets({
      RESEND_API_KEY: "re_'test\\key$prod",
      RESEND_FROM: "O'Brien <noreply@example.com>",
      RESEND_TO: 'to\\dest@example.com',
    });

    const lint = spawnSync('php', ['-l', secretsPhp], { encoding: 'utf8' });
    expect(lint.status).toBe(0);

    const source = readFileSync(secretsPhp, 'utf8');
    expect(source).toContain("'RESEND_API_KEY' =>");
    expect(source.indexOf("'RESEND_API_KEY'")).toBeLessThan(source.indexOf("'RESEND_FROM'"));

    const probe = spawnSync(
      'php',
      ['-r', `$s = require '${secretsPhp}'; echo json_encode($s, JSON_UNESCAPED_SLASHES);`],
      { encoding: 'utf8' },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout) as Record<string, string>;
    expect(parsed.RESEND_API_KEY).toBe("re_'test\\key$prod");
    expect(parsed.RESEND_FROM).toBe("O'Brien <noreply@example.com>");
    expect(parsed.RESEND_TO).toBe('to\\dest@example.com');
  });

  run('jsm_load_secrets() loads the generated file without a parse error', () => {
    const { dir } = generateSecrets({ RESEND_API_KEY: "re_'loaded\\ok$1" });
    const probe = spawnSync(
      'php',
      [
        '-r',
        `define('JSM_CONTACT_PROXY', true); require '${join(dir, 'api', 'lib', 'bootstrap-env.php')}'; jsm_load_secrets(); $v = getenv('RESEND_API_KEY'); echo $v === false ? '' : $v;`,
      ],
      {
        encoding: 'utf8',
        env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RESEND_'))),
      },
    );
    expect(probe.status).toBe(0);
    expect(probe.stdout).toBe("re_'loaded\\ok$1");
  });

  run('still defaults RESEND_FROM/RESEND_TO when only the API key is set', () => {
    const { secretsPhp } = generateSecrets({ RESEND_API_KEY: 're_plain' });
    const probe = spawnSync(
      'php',
      ['-r', `$s = require '${secretsPhp}'; echo json_encode($s, JSON_UNESCAPED_SLASHES);`],
      { encoding: 'utf8' },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout) as Record<string, string>;
    expect(parsed.RESEND_API_KEY).toBe('re_plain');
    expect(parsed.RESEND_FROM).toBe('Jorge Salgado Miranda <noreply@jorgesalgadomiranda.com>');
    expect(parsed.RESEND_TO).toBe('jorgesalgadomiranda@protonmail.com');
  });
});
