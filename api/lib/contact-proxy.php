<?php
/**
 * Single shared loader for the contact proxy libraries (#92).
 *
 * This file is the one canonical require list for the contact proxy:
 * api/contact.php and the contract tests include the libraries through
 * here instead of each maintaining its own copy of the require list
 * that silently drifts. The implementations themselves live exactly
 * once, in the sibling api/lib/*.php files loaded below.
 *
 * Order matters:
 *   1. bootstrap-env.php     - jsm_env()/jsm_env_raw()/jsm_load_secrets()
 *   2. ip-resolver.php       - client IP behind trusted proxies
 *   3. contact-validator.php - field validation + header sanitising
 *   4. rate-limit.php        - per-IP throttle
 *   5. turnstile.php         - Cloudflare Turnstile verification
 *   6. resend-mail.php       - Resend delivery (only mail transport)
 *
 * require_once is deliberate: a harness that already required one lib
 * file directly (for example a single-purpose probe) can still include
 * this loader without a function-redeclaration fatal.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

require_once __DIR__ . '/bootstrap-env.php';
require_once __DIR__ . '/ip-resolver.php';
require_once __DIR__ . '/contact-validator.php';
require_once __DIR__ . '/rate-limit.php';
require_once __DIR__ . '/turnstile.php';
require_once __DIR__ . '/resend-mail.php';
