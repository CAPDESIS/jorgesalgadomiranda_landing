import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { DISPOSABLE_DOMAINS } from '../assets/js/email-validation.js';

const ROOT = join(import.meta.dir, '..');

describe('disposable email domain parity (#94)', () => {
  test('PHP jsm_disposable_domains() matches JS DISPOSABLE_DOMAINS exactly', () => {
    const out = execFileSync(
      'php',
      [
        '-r',
        `define('JSM_CONTACT_PROXY', true); require '${join(ROOT, 'api/lib/contact-validator.php').replace(/'/g, "\\'")}'; echo json_encode(jsm_disposable_domains());`,
      ],
      { encoding: 'utf-8' },
    );
    const phpDomains = JSON.parse(out) as string[];
    const jsSorted = [...new Set(DISPOSABLE_DOMAINS)].sort();
    const phpSorted = [...new Set(phpDomains)].sort();
    expect(phpSorted).toEqual(jsSorted);
    expect(phpSorted.length).toBeGreaterThanOrEqual(70);
  });
});
