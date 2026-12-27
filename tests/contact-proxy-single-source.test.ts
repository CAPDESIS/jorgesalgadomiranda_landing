import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

// Regression suite for #92: the contact proxy must be a single shared
// implementation inside this repo (one canonical loader, one env
// reader, one Resend send path with idempotency) instead of copied
// lib files that drift. The security-relevant divergence ported from
// CapdesisWebLanding: local-dev detection must never trust
// SERVER_NAME, which reflects the client-supplied Host header under
// UseCanonicalName Off.

const ROOT = join(import.meta.dir, '..');
const LIB = join(ROOT, 'api', 'lib');
const hasPhp = spawnSync('php', ['-v'], { encoding: 'utf8' }).status === 0;
const run = hasPhp ? test : test.skip;

function phpProbe(code: string, env: Record<string, string> = {}): string {
  const cleanEnv = { ...process.env, ...env };
  for (const key of Object.keys(cleanEnv)) {
    if (key.startsWith('TRUSTED_PROXIES')) delete cleanEnv[key];
  }
  Object.assign(cleanEnv, env);
  const result = spawnSync('php', ['-r', code], { encoding: 'utf8', env: cleanEnv });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

describe('single shared contact proxy loader (#92)', () => {
  test('contact.php loads through the one canonical loader', () => {
    const proxy = readFileSync(join(ROOT, 'api', 'contact.php'), 'utf8');
    expect(proxy).toContain("require __DIR__ . '/lib/contact-proxy.php';");
    // The old per-file require list must not come back.
    expect(proxy).not.toContain("require __DIR__ . '/lib/turnstile.php'");
    expect(proxy).not.toContain("require __DIR__ . '/lib/resend-mail.php'");
    expect(proxy).not.toContain("require __DIR__ . '/lib/rate-limit.php'");
  });

  test('contact.php never trusts SERVER_NAME for local dev', () => {
    const proxy = readFileSync(join(ROOT, 'api', 'contact.php'), 'utf8');
    // Code must not read the server-name entry; comments explaining why
    // are fine and expected.
    const codeOnly = proxy
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(codeOnly).not.toContain("'SERVER_NAME'");
    expect(codeOnly).not.toContain('"SERVER_NAME"');
    expect(proxy).toContain('jsm_is_local_request()');
  });

  test('loader requires every lib exactly once, in dependency order', () => {
    const loader = readFileSync(join(LIB, 'contact-proxy.php'), 'utf8');
    const need = [
      'bootstrap-env.php',
      'ip-resolver.php',
      'contact-validator.php',
      'rate-limit.php',
      'turnstile.php',
      'resend-mail.php',
    ];
    let pos = -1;
    for (const f of need) {
      const needle = `/${f}`;
      expect(loader.split(needle).length - 1).toBe(1);
      const at = loader.indexOf(`'/${f}'`);
      expect(at).toBeGreaterThan(pos);
      pos = at;
    }
  });

  test('no lib re-implements env reading outside bootstrap-env', () => {
    // jsm_env_raw is the single tri-state reader for configuration
    // values; other libs must call it (or jsm_env) instead of
    // open-coding getenv/$_ENV/$_SERVER lookups for config keys.
    // Reading the request $server array (REMOTE_ADDR, CF header) in
    // ip-resolver is not config reading and stays allowed.
    for (const f of ['resend-mail.php', 'turnstile.php']) {
      const src = readFileSync(join(LIB, f), 'utf8');
      expect(src).not.toContain("getenv('");
      expect(src).not.toContain('getenv("');
      expect(src).not.toContain("$_ENV['");
      expect(src).not.toContain('$_SERVER[\'');
    }
    const ipResolver = readFileSync(join(LIB, 'ip-resolver.php'), 'utf8');
    expect(ipResolver).toContain("jsm_env_raw('TRUSTED_PROXIES')");
    expect(ipResolver).not.toContain("getenv('TRUSTED_PROXIES')");
    expect(ipResolver).not.toContain("$_ENV['TRUSTED_PROXIES']");
    expect(ipResolver).not.toContain("$_SERVER['TRUSTED_PROXIES']");
  });

  test('resend sends carry an Idempotency-Key and bounded retries', () => {
    const src = readFileSync(join(LIB, 'resend-mail.php'), 'utf8');
    expect(src).toContain("'Idempotency-Key: '");
    expect(src).toContain('JSM_RESEND_MAX_ATTEMPTS');
    expect(src).toContain('jsm_resend_retry_delay_ms(');
  });
});

describe('jsm_is_local_request (#92, ported #467 guard)', () => {
  function isLocal(serverLiteral: string): string {
    return phpProbe(
      `define('JSM_CONTACT_PROXY', true); require '${join(LIB, 'contact-proxy.php')}'; echo jsm_is_local_request(${serverLiteral}) ? '1' : '0';`,
    );
  }

  run('rejects spoofed SERVER_NAME=localhost from a remote peer', () => {
    expect(isLocal(`['REMOTE_ADDR' => '203.0.113.9', 'SERVER_NAME' => 'localhost']`)).toBe('0');
  });

  run('accepts loopback peers', () => {
    expect(isLocal(`['REMOTE_ADDR' => '127.0.0.1']`)).toBe('1');
    expect(isLocal(`['REMOTE_ADDR' => '::1']`)).toBe('1');
  });

  run('fails closed on missing, invalid, or LAN peers', () => {
    expect(isLocal(`[]`)).toBe('0');
    expect(isLocal(`['REMOTE_ADDR' => 'not-an-ip', 'SERVER_NAME' => '127.0.0.1']`)).toBe('0');
    expect(isLocal(`['REMOTE_ADDR' => '192.168.1.20']`)).toBe('0');
  });
});

describe('jsm_env_raw tri-state (#92)', () => {
  run('distinguishes unset (null) from set-empty', () => {
    const out = phpProbe(
      `define('JSM_CONTACT_PROXY', true); require '${join(LIB, 'bootstrap-env.php')}';` +
        ` putenv('JSM_RAW_BUN_92'); unset($_ENV['JSM_RAW_BUN_92'], $_SERVER['JSM_RAW_BUN_92']);` +
        ` $a = jsm_env_raw('JSM_RAW_BUN_92') === null ? 'null' : 'set';` +
        ` putenv('JSM_RAW_BUN_92='); $b = jsm_env_raw('JSM_RAW_BUN_92') === '' ? 'empty' : 'set';` +
        ` echo $a . ',' . $b;`,
    );
    expect(out).toBe('null,empty');
  });

  run('TRUSTED_PROXIES empty still fails closed through the shared reader', () => {
    const out = phpProbe(
      `define('JSM_CONTACT_PROXY', true); require '${join(LIB, 'contact-proxy.php')}';` +
        ` echo jsm_resolve_client_ip(['REMOTE_ADDR' => '104.24.0.5', 'HTTP_CF_CONNECTING_IP' => '203.0.113.7']);`,
      { TRUSTED_PROXIES: '' },
    );
    expect(out).toBe('104.24.0.5');
  });
});
