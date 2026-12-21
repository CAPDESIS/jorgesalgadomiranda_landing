import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

// Regression suite for #89: api/contact.php used REMOTE_ADDR directly while
// behind Cloudflare, so every visitor through the same POP shared one
// rate-limit bucket (5 sends / 3600s) and Turnstile received the edge IP
// as remoteip. The client IP must come from CF-Connecting-IP only when
// REMOTE_ADDR is a trusted proxy address, and fail closed otherwise.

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

function resolverCall(serverLiteral: string, env: Record<string, string> = {}): string {
  return phpProbe(
    `define('JSM_CONTACT_PROXY', true); require '${join(LIB, 'ip-resolver.php')}'; echo jsm_resolve_client_ip(${serverLiteral});`,
    env,
  );
}

describe('jsm_resolve_client_ip (#89)', () => {
  run('uses CF-Connecting-IP when REMOTE_ADDR is a Cloudflare edge', () => {
    expect(
      resolverCall(`['REMOTE_ADDR' => '104.24.0.5', 'HTTP_CF_CONNECTING_IP' => '203.0.113.7']`),
    ).toBe('203.0.113.7');
  });

  run('ignores CF-Connecting-IP spoofed from an untrusted REMOTE_ADDR', () => {
    expect(
      resolverCall(`['REMOTE_ADDR' => '203.0.113.99', 'HTTP_CF_CONNECTING_IP' => '198.51.100.1']`),
    ).toBe('203.0.113.99');
  });

  run('falls back to REMOTE_ADDR when the trusted header is not a valid IP', () => {
    expect(
      resolverCall(`['REMOTE_ADDR' => '104.24.0.5', 'HTTP_CF_CONNECTING_IP' => 'not-an-ip']`),
    ).toBe('104.24.0.5');
  });

  run('trusts the header behind RFC1918 reverse proxies', () => {
    expect(
      resolverCall(`['REMOTE_ADDR' => '192.168.1.20', 'HTTP_CF_CONNECTING_IP' => '198.51.100.55']`),
    ).toBe('198.51.100.55');
  });

  run('never trusts True-Client-IP, even from a trusted edge', () => {
    expect(
      resolverCall(`['REMOTE_ADDR' => '104.24.0.5', 'HTTP_TRUE_CLIENT_IP' => '203.0.113.7']`),
    ).toBe('104.24.0.5');
  });

  run('TRUSTED_PROXIES="" disables header trust entirely (fail closed)', () => {
    expect(
      resolverCall(
        `['REMOTE_ADDR' => '104.24.0.5', 'HTTP_CF_CONNECTING_IP' => '203.0.113.7']`,
        { TRUSTED_PROXIES: '' },
      ),
    ).toBe('104.24.0.5');
  });

  run('keeps per-client rate limits independent behind the same edge', () => {
    const suffix = (process.pid % 180) + 10;
    const clientA = `203.0.113.${suffix}`;
    const clientB = `198.51.100.${suffix}`;
    const out = phpProbe(
      `define('JSM_CONTACT_PROXY', true);` +
        ` require '${join(LIB, 'ip-resolver.php')}';` +
        ` require '${join(LIB, 'rate-limit.php')}';` +
        ` $edge = '104.24.0.5';` +
        ` $a = jsm_resolve_client_ip(['REMOTE_ADDR' => $edge, 'HTTP_CF_CONNECTING_IP' => '${clientA}']);` +
        ` $b = jsm_resolve_client_ip(['REMOTE_ADDR' => $edge, 'HTTP_CF_CONNECTING_IP' => '${clientB}']);` +
        ` $r = [];` +
        ` $r[] = jsm_contact_rate_limit_allow($a, 2, 60) ? '1' : '0';` +
        ` $r[] = jsm_contact_rate_limit_allow($a, 2, 60) ? '1' : '0';` +
        ` $r[] = jsm_contact_rate_limit_allow($a, 2, 60) ? '1' : '0';` +
        ` $r[] = jsm_contact_rate_limit_allow($b, 2, 60) ? '1' : '0';` +
        ` echo implode(',', $r);`,
    );
    expect(out).toBe('1,1,0,1');
    const bucketDir = join(process.env.TMPDIR ?? '/tmp', 'jsm-contact-rate-limit');
    if (existsSync(bucketDir)) {
      for (const file of readdirSync(bucketDir)) {
        if (file.includes(clientA) || file.includes(clientB)) {
          rmSync(join(bucketDir, file), { force: true });
        }
      }
    }
  });
});
