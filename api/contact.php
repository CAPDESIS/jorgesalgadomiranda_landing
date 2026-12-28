<?php
/**
 * jorgesalgadomiranda.com contact form proxy. Resend is the only mail transport
 * (fleet policy). Keeps the Resend credentials server-side (env or deploy-injected api/secrets.php).
 */
ini_set('display_errors', '0');
error_reporting(0);

define('JSM_CONTACT_PROXY', true);

// One canonical loader (#92): every contact-proxy library is required
// exactly once, in dependency order, from api/lib/contact-proxy.php.
require __DIR__ . '/lib/contact-proxy.php';

jsm_load_secrets();

/**
 * Answer every delivery failure the same way: 503 with a generic body. The
 * transport detail goes to error_log only, never to the client.
 */
function jsm_contact_unavailable(): void
{
    http_response_code(503);
    echo json_encode(['success' => false, 'message' => 'Contact service unavailable']);
    exit;
}

header('Content-Type: application/json; charset=UTF-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

$allowed_origins = [
    'https://jorgesalgadomiranda.com',
    'https://www.jorgesalgadomiranda.com',
];

// Local dev only (#92): never key this on $_SERVER['SERVER_NAME'],
// which under UseCanonicalName Off reflects the client-supplied Host
// header. jsm_is_local_request() trusts only the cli-server SAPI or a
// loopback REMOTE_ADDR peer, matching CapdesisWebLanding (#467).
if (jsm_is_local_request()) {
    $allowed_origins[] = 'http://localhost:3000';
    $allowed_origins[] = 'http://127.0.0.1:3000';
}

$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
// A present-but-untrusted Origin is rejected before anything else (#101):
// CORS headers alone never blocked delivery, only response reading, so any
// site could send mail through this proxy. Absent Origin (non-browser
// clients) keeps flowing through the rate-limit/Turnstile checks below.
if ($origin !== '' && !in_array($origin, $allowed_origins, true)) {
    http_response_code(403);
    echo json_encode(['success' => false, 'message' => 'Forbidden origin']);
    exit;
}
if (in_array($origin, $allowed_origins, true)) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
}
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, X-Turnstile-Token');
header('Access-Control-Max-Age: 86400');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'message' => 'Method not allowed']);
    exit;
}

// Honeypot: silently succeed so bots do not learn.
if (!empty($_POST['botcheck'])) {
    http_response_code(200);
    echo json_encode(['success' => true]);
    exit;
}

// Per-IP throttle: public endpoint, cap delivery attempts (fail-closed).
// Behind Cloudflare (humans.txt): resolve the real client IP from
// CF-Connecting-IP only when REMOTE_ADDR is a trusted proxy (#89). Fails
// closed to REMOTE_ADDR otherwise, so headers cannot be spoofed.
$client_ip = jsm_resolve_client_ip();
if (!jsm_contact_rate_limit_allow($client_ip)) {
    http_response_code(429);
    echo json_encode(['success' => false, 'message' => 'Too many requests']);
    exit;
}

$validation = jsm_validate_contact_fields($_POST);
if ($validation !== true) {
    http_response_code(400);
    echo json_encode(['success' => false, 'message' => $validation]);
    exit;
}

// Turnstile: active only once TURNSTILE_SECRET_KEY is provisioned.
if (jsm_turnstile_should_enforce()) {
    $widgetToken = jsm_turnstile_extract_token($_POST, $_SERVER);
    if ($widgetToken === '') {
        http_response_code(400);
        echo json_encode(['success' => false, 'message' => 'Verification required']);
        exit;
    }
    $verify = jsm_turnstile_verify_result($widgetToken, $client_ip);
    if (!empty($verify['transport_error'])) {
        error_log('[jsm-contact] turnstile verification transport error ip=' . $client_ip);
        jsm_contact_unavailable();
    }
    if (empty($verify['ok'])) {
        error_log('[jsm-contact] turnstile verification failed ip=' . $client_ip);
        http_response_code(403);
        echo json_encode(['success' => false, 'message' => 'Verification failed']);
        exit;
    }
}

$fields = [
    'name' => is_string($_POST['name'] ?? null) ? trim($_POST['name']) : '',
    'email' => is_string($_POST['email'] ?? null) ? strtolower(trim($_POST['email'])) : '',
    'company' => is_string($_POST['company'] ?? null) ? trim($_POST['company']) : '',
    'topic' => is_string($_POST['topic'] ?? null) ? trim($_POST['topic']) : '',
    'message' => is_string($_POST['message'] ?? null) ? jsm_normalize_message($_POST['message']) : '',
    'source_page' => is_string($_POST['source_page'] ?? null) ? trim($_POST['source_page']) : '/',
    'locale' => is_string($_POST['locale'] ?? null) && trim($_POST['locale']) !== '' ? trim($_POST['locale']) : 'es',
];

// Derive the owner inbox subject server-side so callers cannot spoof it (#88).
$subject = 'New lead from jorgesalgadomiranda.com';
if ($fields['topic'] !== '') {
    $subject .= ' - ' . $fields['topic'];
}
$subject = jsm_sanitize_header_text($subject, 140);

$html = jsm_resend_contact_html($fields);
$text = jsm_resend_contact_text($fields);
$resendConfig = jsm_resend_config_from_env();

if ($resendConfig === null) {
    error_log('[jsm-contact] RESEND_API_KEY is not configured; contact delivery unavailable');
    jsm_contact_unavailable();
}

$inbox = $resendConfig['to'];
$result = jsm_resend_send_html(
    $resendConfig,
    $inbox,
    $subject,
    $html,
    $fields['email'],
    $text
);

if (!$result['ok']) {
    error_log('[jsm-contact] Resend delivery failed status=' . (int) ($result['status'] ?? 0));
    jsm_contact_unavailable();
}

http_response_code(200);
echo json_encode([
    'success' => true,
    'provider' => $result['provider'] ?? 'resend',
    'id' => is_array($result['decoded'] ?? null) ? ($result['decoded']['id'] ?? null) : null,
], JSON_UNESCAPED_UNICODE);
