import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

describe('package scripts for a static Hostinger site', () => {
  const pkg = JSON.parse(read('package.json')) as {
    scripts?: Record<string, string>;
  };

  test('lint and build run the static validator, not a stub echo', () => {
    expect(pkg.scripts?.lint || '').toContain('validate-static-site.py');
    expect(pkg.scripts?.build || '').toContain('validate-static-site.py');
    expect(pkg.scripts?.build || '').not.toContain('no build step required');
  });

  test('test remains bun test', () => {
    expect(pkg.scripts?.test || '').toContain('bun test');
  });
});

describe('GitHub Actions Node 24', () => {
  const dir = join(ROOT, '.github/workflows');
  const files = readdirSync(dir).filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'));

  test('there is at least one workflow', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    test(`${file} forces JS actions onto Node 24`, () => {
      const src = read(join('.github/workflows', file));
      expect(src).toContain('FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true');
    });
  }
});

describe('contact proxy and analytics contract', () => {
  test('example contact config is tracked; live php file is gitignored', () => {
    const ignore = read('.gitignore');
    expect(ignore).toContain('api/secrets.php');
    expect(read('api/secrets.example.php')).toContain('re_xxxxxxxx');
  });

  test('index.html posts to the same-origin contact proxy, not Web3Forms', () => {
    const index = read('index.html');
    expect(index).toContain('/api/contact.php');
    expect(index.toLowerCase().includes('web3forms')).toBe(false);
    expect(index.includes('YOUR_WEB3FORMS')).toBe(false);
    expect(index.includes('name="access_key"')).toBe(false);
  });

  test('contact proxy verifies Turnstile once the secret is provisioned', () => {
    const proxy = read('api/contact.php');
    expect(proxy).toContain("require __DIR__ . '/lib/contact-proxy.php'");
    expect(proxy).toContain('jsm_turnstile_should_enforce()');
    expect(proxy).toContain('jsm_turnstile_verify_result(');
    expect(read('api/secrets.example.php')).toContain('TURNSTILE_SECRET_KEY');
  });

  test('contact form attaches the widget token and CSP allows challenges', () => {
    const index = read('index.html');
    expect(index).toContain('jsm-turnstile-site-key');
    expect(index).toContain('cf-turnstile-response');
    expect(index).toContain('challenges.cloudflare.com/turnstile');
    const htaccess = read('.htaccess');
    expect(htaccess).toContain('https://challenges.cloudflare.com');
  });

  test('static validator matches the Resend proxy, not Web3Forms', () => {
    const src = read('scripts/validate-static-site.py');
    expect(src).toContain('must not reference Web3Forms');
    expect(src.includes('must keep the Web3Forms placeholder')).toBe(false);
    expect(src).toContain('/api/contact.php');
    expect(src).toContain('legal/privacy.html');
    expect(src).toContain('assets/styles.css');
  });

  test('index does not invent a fourth analytics vendor beyond umami, cloudflare, posthog', () => {
    const index = read('index.html');
    expect(index.includes('googletagmanager')).toBe(false);
    expect(index.includes('gtag(')).toBe(false);
    expect(index.includes('plausible.io')).toBe(false);
    expect(index.includes('analytics.google.com')).toBe(false);
  });

  test('deploy exclude list keeps audits markdown off Hostinger', () => {
    const src = read('.github/workflows/deploy.yml');
    expect(src).toContain('**/audits/**');
  });

  // The FTP action matches each path with multimatch {dot: true, matchBase: true}:
  // patterns apply in order and a "!" pattern removes what earlier ones matched.
  // /.pre-commit-config.yaml shipped and was served with HTTP 200 because no
  // pattern covered dotfiles in general.
  test('deploy exclude list drops every dotfile except .htaccess and .well-known', () => {
    const src = read('.github/workflows/deploy.yml');
    const block = src.split('exclude: |\n')[1]?.split('\n\n')[0] ?? '';
    const patterns = block.split('\n').map((line) => line.trim()).filter(Boolean);
    expect(patterns.length).toBeGreaterThan(10);
    // Every line of a block scalar is a pattern; a "#" line would not be a comment.
    expect(patterns.filter((p) => p.startsWith('#'))).toEqual([]);
    const dotFiles = patterns.indexOf('**/.*');
    const dotDirs = patterns.indexOf('**/.*/**');
    const keepHtaccess = patterns.indexOf('!**/.htaccess');
    const keepWellKnown = patterns.indexOf('!**/.well-known/**');
    expect(dotFiles).toBeGreaterThanOrEqual(0);
    expect(dotDirs).toBeGreaterThanOrEqual(0);
    // The exceptions only work when they come after the patterns they undo.
    expect(keepHtaccess).toBeGreaterThan(Math.max(dotFiles, dotDirs));
    expect(keepWellKnown).toBeGreaterThan(Math.max(dotFiles, dotDirs));
  });

  test('Apache denies every dotfile, including the FTP sync state', () => {
    // .ftp-deploy-sync-state.json is written by the deploy action itself, so the
    // exclude list cannot keep it off the server; it lists every deployed file
    // with its hash and was served with HTTP 200.
    const htaccess = read('.htaccess');
    expect(htaccess).toMatch(/<FilesMatch "\^\\\.">\s*\n\s*Require all denied/);
  });
});

describe('fleet runner policy for a public repository', () => {
  const dir = '.github/workflows';
  const GITHUB_HOSTED = /runs-on:\s*['"]?(ubuntu|macos|windows|blacksmith)-/;

  function runsOnLines(src: string): string[] {
    return src
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .filter((line) => line.includes('runs-on:'));
  }

  test('deploy.yml runs on a GitHub hosted runner, not on a shared fleet runner', () => {
    // C09-2: the production deploy ran on ci-runner-node-public-deploy-1, a
    // runner reachable from public repositories that runs as a user with
    // production access. A public repo must not hold deploy credentials on
    // that lane. Same pattern as omnimon_landing PR #11.
    const src = read(join(dir, 'deploy.yml'));
    const lines = runsOnLines(src);
    expect(lines.length).toBe(1);
    expect(GITHUB_HOSTED.test(lines[0])).toBe(true);
    expect(lines[0]).toContain('ubuntu-latest');
    expect(src.includes('self-hosted')).toBe(false);
    expect(src.includes('deploy-only')).toBe(false);
  });

  test('no workflow in this public repo references a self-hosted runner', () => {
    const files = readdirSync(join(ROOT, dir)).filter((n) => n.endsWith('.yml') || n.endsWith('.yaml'));
    for (const file of files) {
      for (const line of runsOnLines(read(join(dir, file)))) {
        expect(line.includes('self-hosted')).toBe(false);
      }
    }
  });

  test('every workflow declares runs-on, explicit permissions, and SHA-pinned external actions (#96)', () => {
    const files = readdirSync(join(ROOT, dir)).filter((n) => n.endsWith('.yml') || n.endsWith('.yaml'));
    expect(files.length).toBeGreaterThan(0);

    let checkedWorkflows = 0;
    let checkedActions = 0;
    const shaPin = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}$/;

    for (const file of files) {
      const src = read(join(dir, file));
      const lines = runsOnLines(src);
      expect(lines.length).toBeGreaterThan(0);
      expect(/^\s*permissions\s*:/m.test(src)).toBe(true);
      checkedWorkflows += 1;

      for (const rawLine of src.split(/\r?\n/)) {
        const stripped = rawLine.replace(/#.*$/, '');
        const match = stripped.match(/^\s*(?:-\s*)?uses:\s*['"]?([^'"\s]+)['"]?/);
        if (!match) continue;
        const target = match[1];
        if (target.startsWith('./')) continue;
        expect(shaPin.test(target)).toBe(true);
        checkedActions += 1;
      }
    }

    expect(checkedWorkflows).toBeGreaterThanOrEqual(4);
    expect(checkedActions).toBeGreaterThan(0);
  });

  test('runner label-set matcher accepts served sets and rejects missing labels (#96)', () => {
    const servedBy = [
      ['self-hosted', 'Linux', 'X64', 'deploy-only', 'public-only', 'ci-runner-node'],
      ['self-hosted', 'Linux', 'X64', 'test-light', 'public-only', 'ci-runner-node', 'capmenu-php-fast'],
    ];
    const isLabelSetServed = (wanted: string[]) =>
      wanted.length > 0 && servedBy.some((labels) => wanted.every((label) => labels.includes(label)));

    expect(isLabelSetServed(['self-hosted', 'Linux', 'X64', 'deploy-only', 'public-only'])).toBe(true);
    expect(isLabelSetServed(['self-hosted', 'Linux', 'X64', 'test-light', 'public-only'])).toBe(true);
    expect(isLabelSetServed(['self-hosted', 'Linux', 'X64', 'nonexistent-class'])).toBe(false);
    expect(isLabelSetServed(['self-hosted', 'macOS'])).toBe(false);
    expect(isLabelSetServed([])).toBe(false);
  });

  test('CI workflows use GitHub hosted runners, which is the public repo policy', () => {
    for (const file of ['ci.yml', 'gitleaks.yml', 'test.yml']) {
      const lines = runsOnLines(read(join(dir, file)));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(GITHUB_HOSTED.test(line)).toBe(true);
      }
    }
  });

  test('the coverage gate runs on main, not only on pull requests', () => {
    const src = read(join(dir, 'test.yml'));
    const triggers = src.slice(0, src.indexOf('concurrency:'));
    expect(triggers).toContain('push:');
    expect(triggers).toMatch(/push:\s*\n\s*branches:\s*\[main\]/);
  });

  test('the release policy audit is enforcing, not advisory', () => {
    const src = read(join(dir, 'release-policy.yml'));
    expect(src).toMatch(/ENFORCE:\s*'true'/);
  });
});

describe('release policy audit matcher survives an early grep exit', () => {
  // Regression for run 35266096868: workflow_has piped sed into "grep -Eiq".
  // grep exits at the first match, sed then dies of SIGPIPE writing the rest
  // of the file, and under "set -o pipefail" the pipeline reports 141, so a
  // real match read as no match. The audit then claimed deploy.yml omitted
  // public-only when the label was right there on the runs-on line. This test
  // runs the function exactly as the workflow ships it.
  const SRC = read('.github/workflows/release-policy.yml');

  function extractWorkflowHas(): string {
    const lines = SRC.split('\n');
    const start = lines.findIndex((line) => line.trim().startsWith('workflow_has()'));
    expect(start).toBeGreaterThan(-1);
    const indent = lines[start].length - lines[start].trimStart().length;
    const end = lines.findIndex((line, i) => i > start && line === `${' '.repeat(indent)}}`);
    expect(end).toBeGreaterThan(start);
    return lines
      .slice(start, end + 1)
      .map((line) => line.slice(indent))
      .join('\n');
  }

  function runMatcher(fixture: string, pattern: string): { code: number; out: string } {
    const harness = join(tmpdir(), `workflow-has-${Date.now()}-${Math.random()}.sh`);
    writeFileSync(
      harness,
      ['set -euo pipefail', extractWorkflowHas(), `if workflow_has "$1" "$2"; then echo MATCH; else echo NOMATCH; fi`].join(
        '\n',
      ),
      'utf8',
    );
    try {
      const proc = Bun.spawnSync(['bash', harness, fixture, pattern]);
      return { code: proc.exitCode ?? 1, out: proc.stdout.toString().trim() };
    } finally {
      rmSync(harness, { force: true });
    }
  }

  const fixture = join(tmpdir(), `release-policy-fixture-${Date.now()}.yml`);

  afterAll(() => {
    rmSync(fixture, { force: true });
  });

  test('a match on the first line of a large file still reports a match', () => {
    // The match must sit far ahead of the end of the file so grep exits long
    // before sed is done. A short fixture passes even with the broken pipe.
    writeFileSync(fixture, `    runs-on: [self-hosted, deploy-only, public-only]\n${'a: 1\n'.repeat(200000)}`, 'utf8');
    const result = runMatcher(fixture, 'public-only');
    expect(result.out).toBe('MATCH');
    expect(result.code).toBe(0);
  });

  test('a genuine absence still reports no match', () => {
    writeFileSync(fixture, `    runs-on: [self-hosted, deploy-only]\n${'a: 1\n'.repeat(200000)}`, 'utf8');
    expect(runMatcher(fixture, 'public-only').out).toBe('NOMATCH');
  });

  test('a term that appears only inside a comment does not match', () => {
    writeFileSync(fixture, '# this note mentions production\njobs:\n  build:\n    runs-on: ubuntu-latest\n', 'utf8');
    expect(runMatcher(fixture, 'production').out).toBe('NOMATCH');
  });

  test('a term on a real line still matches when a comment follows it', () => {
    writeFileSync(fixture, '    environment: production # deploy target\n', 'utf8');
    expect(runMatcher(fixture, 'environment:[[:space:]]*production').out).toBe('MATCH');
  });
})

describe('post-deploy smoke test only tolerates the documented Cloudflare 403', () => {
  // Regresion: el paso trataba "cualquier codigo que no sea 200" como el reto
  // de bot de Cloudflare y seguia adelante con un ::warning::. Con el sitio
  // devolviendo 429 durante dias, el deploy salia verde igualmente. Ahora solo
  // 403 se tolera y cualquier otro codigo falla el job. Este test extrae el
  // script tal y como se publica en el workflow y lo ejecuta con un curl falso.
  const DEPLOY = '.github/workflows/deploy.yml';
  const FAKE_SHA = '0123456789abcdef0123456789abcdef01234567';

  function extractSmokeRun(): string {
    const lines = read(DEPLOY).split('\n');
    const start = lines.findIndex((line) => line.trim() === '- name: Post-deploy smoke test');
    expect(start).toBeGreaterThan(-1);
    const runAt = lines.findIndex((line, i) => i > start && line.trim() === 'run: |');
    expect(runAt).toBeGreaterThan(start);
    const indent = lines[runAt].length - lines[runAt].trimStart().length + 2;
    const body: string[] = [];
    for (let i = runAt + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === '') {
        body.push('');
        continue;
      }
      if (line.length - line.trimStart().length < indent) break;
      body.push(line.slice(indent));
    }
    expect(body.join('\n')).toContain('HTML_CODE');
    return body.join('\n');
  }

  // curl falso: la peticion del HTML cache-busted devuelve el codigo que pide
  // el caso de prueba, version.json devuelve el sha que pide el caso, y todo
  // asset estatico devuelve 200.
  const CURL_STUB = [
    'curl() {',
    '  local out="" url="" prev=""',
    '  for a in "$@"; do',
    '    if [ "$prev" = "-o" ]; then out="$a"; fi',
    '    prev="$a"',
    '    url="$a"',
    '  done',
    '  if [[ "$url" == *"/version.json"* ]]; then',
    '    printf "%s" "{\\"sha\\":\\"$FAKE_SERVED_SHA\\",\\"built_at\\":\\"2026-09-24T00:00:00Z\\"}"',
    '    return 0',
    '  fi',
    '  if [[ "$url" == *"/?v="* ]]; then',
    '    if [ -n "$out" ]; then',
    '      {',
    '        printf "%s\\n" "<link href=\\"assets/styles.css?v=${SHA:0:7}\\">"',
    '        printf "%s\\n" "<img src=\\"assets/images/foto_perfil.png\\">"',
    '      } > "$out"',
    '    fi',
    '    printf "%s" "$FAKE_HTML_CODE"',
    '    if [ "$FAKE_HTML_CODE" = "200" ]; then return 0; fi',
    '    return 22',
    '  fi',
    // Everything else is served from the checkout, the way the origin serves
    // the release. FAKE_STALE_PATH keeps one path on old bytes.
    '  if [ -n "$out" ] && [ "$out" != /dev/null ]; then',
    '    local path="${url#https://jorgesalgadomiranda.com}"',
    '    printf "%s\\n" "$path" >> "${FAKE_REQUESTS:-/dev/null}"',
    '    path="${path%%\\?*}"',
    '    cp ".$path" "$out"',
    '    if [ "$path" = "${FAKE_STALE_PATH:-}" ]; then printf "old bytes" > "$out"; fi',
    '  fi',
    '  printf "200"',
    '}',
    'sleep() { :; }',
  ].join('\n');

  function runSmoke(
    htmlCode: string,
    servedSha: string = FAKE_SHA,
    extraEnv: Record<string, string> = {},
  ): { code: number; out: string } {
    const harness = join(tmpdir(), `jsm-smoke-${Date.now()}-${Math.random()}.sh`);
    writeFileSync(harness, `${CURL_STUB}\n${extractSmokeRun()}\n`, 'utf8');
    try {
      const proc = Bun.spawnSync(['bash', harness], {
        cwd: join(import.meta.dir, '..'),
        env: { ...process.env, SHA: FAKE_SHA, FAKE_HTML_CODE: htmlCode, FAKE_SERVED_SHA: servedSha, ...extraEnv },
      });
      return {
        code: proc.exitCode ?? 1,
        out: proc.stdout.toString() + proc.stderr.toString(),
      };
    } finally {
      rmSync(harness, { force: true });
    }
  }

  test('403 is tolerated because Cloudflare challenges the runner TLS fingerprint', () => {
    const result = runSmoke('403');
    expect(result.code).toBe(0);
    expect(result.out).toContain('::warning::');
    expect(result.out).toContain('403');
    expect(result.out).toContain('Smoke test: all');
  });

  test('429 fails the deploy instead of passing it as a bot challenge', () => {
    const result = runSmoke('429');
    expect(result.code).toBe(1);
    expect(result.out).toContain('::error::');
    expect(result.out).toContain('429');
  });

  for (const code of ['500', '502', '503', '000']) {
    test(`${code} fails the deploy`, () => {
      const result = runSmoke(code);
      expect(result.code).toBe(1);
      expect(result.out).toContain('::error::');
      expect(result.out).toContain(code);
    });
  }

  test('200 still runs the release content checks and passes', () => {
    const result = runSmoke('200');
    expect(result.code).toBe(0);
    expect(result.out).toContain('HTML content matches release');
    expect(result.out).toContain('Smoke test: all');
    expect(result.out).toContain('/version.json -> sha');
    expect(result.out).not.toContain('::error::');
    // Con HTML 200 la nota de "HTML omitido" seria mentira, no debe salir.
    expect(result.out).not.toContain('HTML content checks were skipped');
  });

  // #103: a 200 proves nothing about an image or a font that is cached for
  // months. The smoke has to ask for the versioned URL and compare the bytes.
  const MEDIA = [
    '/og.png',
    '/assets/images/foto_perfil.webp',
    '/assets/images/foto_perfil.png',
    '/assets/brands/capdesis.webp',
    '/assets/logos/flutter.svg',
    '/fonts/geist.woff2',
  ];

  test('images and fonts are requested under the ?v= of their release bytes', () => {
    const log = join(tmpdir(), `jsm-smoke-requests-${Date.now()}-${Math.random()}.log`);
    try {
      const result = runSmoke('200', FAKE_SHA, { FAKE_REQUESTS: log });
      expect(result.code).toBe(0);
      const requested = readFileSync(log, 'utf8').split('\n');
      for (const path of MEDIA) {
        const bytes = readFileSync(join(import.meta.dir, '..', path));
        const token = createHash('sha256').update(bytes).digest('hex').slice(0, 7);
        expect(requested).toContain(`${path}?v=${token}`);
      }
    } finally {
      rmSync(log, { force: true });
    }
  });

  for (const path of MEDIA) {
    test(`an old copy of ${path} fails the deploy even though it answers 200`, () => {
      const result = runSmoke('200', FAKE_SHA, { FAKE_STALE_PATH: path });
      expect(result.code).toBe(1);
      expect(result.out).toContain('::error::');
      expect(result.out).toContain(path);
      expect(result.out).toContain('release');
    });
  }

  test('a stale version.json sha fails the deploy', () => {
    const result = runSmoke('200', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(result.code).toBe(1);
    expect(result.out).toContain('::error::');
    expect(result.out).toContain('/version.json');
  });
})

describe('CSP does not allowlist a host that does not resolve', () => {
  // cdn.capdesis.com devuelve NXDOMAIN y ningun recurso del sitio lo usa.
  // Un allowlist con hosts muertos invita a que alguien registre el nombre
  // mas adelante y quede autorizado por una politica que nadie reviso.
  test('img-src does not name cdn.capdesis.com', () => {
    expect(read('.htaccess')).not.toContain('cdn.capdesis.com');
  });

  test('the capdesis images the page really hotlinks stay allowed', () => {
    const htaccess = read('.htaccess');
    expect(htaccess).toContain('img-src');
    expect(htaccess).toContain('https://capdesis.com');
    expect(read('index.html')).toContain('https://capdesis.com/images/');
  });
})

describe('main verdicts and PR supersession', () => {
  type Workflow = {
    name: string;
    on: Record<string, unknown>;
    concurrency: { group: string; 'cancel-in-progress': string };
  };

  // Interpret only the expressions used in these trusted workflows. Never
  // evaluate arbitrary YAML as JS. Group comparisons are case-insensitive.
  function run(w: Workflow, event: string, sha: string, pr = 0) {
    const isPR = event === 'pull_request';
    const ref = isPR ? 'refs/pull/' + pr + '/merge' : 'refs/heads/main';
    const terms = new Map<string, string | boolean>([
      ['github.workflow', w.name],
      ['github.event_name', event],
      ["github.event_name == 'pull_request' && github.head_ref || github.sha", isPR ? 'feature' : sha],
      ["github.event_name == 'pull_request' && github.event.pull_request.number || github.sha", isPR ? String(pr) : sha],
      ["github.event_name == 'pull_request'", isPR],
      ["github.ref != 'refs/heads/main'", ref !== 'refs/heads/main'],
    ]);
    function expand(expression: string) {
      const pieces = expression.split('${{');
      return pieces.map((part, index) => {
        if (!index) return part;
        const [key, suffix] = part.split('}}');
        if (suffix === undefined || !terms.has(key.trim())) throw new Error('Unknown expression in ' + w.name);
        return String(terms.get(key.trim())) + suffix;
      }).join('').toLowerCase();
    }
    return {
      key: expand(w.concurrency.group),
      cancel: expand(w.concurrency['cancel-in-progress']),
    };
  }

  for (const file of ['test.yml', 'gitleaks.yml', 'ci.yml']) {
    const w = Bun.YAML.parse(read('.github/workflows/' + file)) as Workflow;
    test(file + ' keeps a verdict per push across configured events', () => {
      expect(w.on).toHaveProperty('push');
      const push = run(w, 'push', 'a');
      expect(push.cancel).toBe('false');
      const groups = Object.keys(w.on).map(event => run(w, event, 'a', 1).key);
      groups.push(run(w, 'push', 'b').key);
      expect(new Set(groups).size).toBe(groups.length);
    });

    test(file + ' supersedes only earlier commits of the same PR', () => {
      const first = run(w, 'pull_request', 'a', 1);
      expect(first.cancel).toBe('true');
      expect(run(w, 'pull_request', 'b', 1).key).toBe(first.key);
      expect(run(w, 'pull_request', 'a', 2).key).not.toBe(first.key);
    });
  }
});

describe('inline cookie-banner IIFE uses no var (#117)', () => {
  test('trailing cookie IIFE declares with const/let only', () => {
    const index = read('index.html');
    const marker = '<script src="assets/js/cookie-banner.js"></script>';
    const at = index.indexOf(marker);
    expect(at).toBeGreaterThan(-1);
    const trailing = index.slice(at);
    expect(trailing).not.toMatch(/(^|\s)var\s/);
    expect(trailing).toContain("const banner = document.getElementById('cookie-banner')");
    expect(trailing).toContain('let waitingForWelcomeModal = false');
  });
});

describe('DESIGN_SYSTEM cards row matches contact-tier CSS (#117)', () => {
  test('shared-card line excludes .contact-tier (border-left only, no bg/border)', () => {
    const doc = read('docs/DESIGN_SYSTEM.md');
    const css = read('assets/styles.css');
    // Real rule: editorial row, not an enclosed card. Scope to its block so
    // unrelated rules elsewhere in the stylesheet cannot mask a regression.
    const tierAt = css.indexOf('.contact-tier {');
    expect(tierAt).toBeGreaterThan(-1);
    const tierBlock = css.slice(tierAt, css.indexOf('}', tierAt));
    expect(tierBlock).toContain('border-left: 2px solid var(--accent)');
    expect(tierBlock).toContain('background: none');
    expect(tierBlock).not.toContain('var(--bg-elev)');
    // Doc must scope the shared card tokens away from .contact-tier.
    // In the stale doc the .contact-tier table row sits BEFORE "All share:",
    // so pin that exact ordering, not the reverse.
    expect(doc).toContain('The card types above share');
    expect(doc).toContain('`.contact-tier` is the exception');
    expect(doc).not.toMatch(/\.contact-tier[^\n]*\n[\s\S]{0,200}All share:/);
  });
});
