<?php
/**
 * Thin Resend HTTP client for jorgesalgadomiranda.com contact leads.
 * Single implementation shared with CapdesisWebLanding by contract
 * (#92): same retry/idempotency behaviour, site-specific defaults
 * (recipient, subject, field labels) stay here.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

if (!function_exists('jsm_env')) {
    require_once __DIR__ . '/bootstrap-env.php';
}

/** Explicit UA so Cloudflare does not reject bare PHP cURL with 1010. */
const JSM_RESEND_USER_AGENT = 'jsm-contact-proxy/1.0';
/** Initial attempt plus two bounded retries for transient failures. */
const JSM_RESEND_MAX_ATTEMPTS = 3;
/** Default first retry delay (ms); doubles per retry. */
const JSM_RESEND_RETRY_BASE_DELAY_MS = 250;
/** Hard cap for any single retry wait (ms), including Retry-After. */
const JSM_RESEND_RETRY_MAX_DELAY_MS = 2000;

/**
 * Read Resend API key from RESEND_API_KEY or RESEND_API_KEY_FILE.
 */
function jsm_resend_read_api_key(): string
{
    $direct = jsm_env('RESEND_API_KEY');
    if ($direct !== '') {
        return $direct;
    }

    $file = jsm_env('RESEND_API_KEY_FILE');
    if ($file === '' || !is_readable($file)) {
        return '';
    }

    $contents = file_get_contents($file);
    if ($contents === false) {
        return '';
    }

    return trim($contents);
}

/**
 * @return array{api_key: string, from: string, to: string, reply_to: string, api_base: string}|null
 */
function jsm_resend_config_from_env(): ?array
{
    $apiKey = jsm_resend_read_api_key();
    if ($apiKey === '') {
        return null;
    }

    $from = jsm_env('RESEND_FROM');
    if ($from === '') {
        return null;
    }

    $to = jsm_env('RESEND_TO');
    if ($to === '') {
        $to = 'jorgesalgadomiranda@protonmail.com';
    }

    $replyTo = jsm_env('RESEND_REPLY_TO');
    $apiBase = rtrim(jsm_env('RESEND_API_BASE'), '/');
    if ($apiBase === '') {
        $apiBase = 'https://api.resend.com';
    }

    return [
        'api_key' => $apiKey,
        'from' => $from,
        'to' => $to,
        'reply_to' => $replyTo,
        'api_base' => $apiBase,
    ];
}

/**
 * @param array<string, string> $fields
 */
function jsm_resend_contact_html(array $fields): string
{
    $rows = '';
    $labels = [
        'name' => 'Name',
        'email' => 'Email',
        'company' => 'Company',
        'topic' => 'Topic',
        'message' => 'Message',
        'source_page' => 'Source page',
        'locale' => 'Locale',
    ];

    foreach ($labels as $key => $label) {
        $value = htmlspecialchars($fields[$key] ?? '', ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        if ($value === '') {
            continue;
        }
        $rows .= '<tr><td style="padding:6px 0;font-weight:600;vertical-align:top;">'
            . htmlspecialchars($label, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
            . '</td><td style="padding:6px 0;white-space:pre-wrap;">'
            . nl2br($value)
            . '</td></tr>';
    }

    return '<!DOCTYPE html><html><body style="font-family:sans-serif;color:#111;">'
        . '<h2 style="margin:0 0 16px;">New lead from jorgesalgadomiranda.com</h2>'
        . '<table style="border-collapse:collapse;width:100%;max-width:640px;">'
        . $rows
        . '</table></body></html>';
}

/**
 * Build plain-text alternative body matching jsm_resend_contact_html() (#88).
 *
 * @param array<string, string> $fields
 */
function jsm_resend_contact_text(array $fields): string
{
    $lines = ['New lead from jorgesalgadomiranda.com', ''];
    $labels = [
        'name' => 'Name',
        'email' => 'Email',
        'company' => 'Company',
        'topic' => 'Topic',
        'message' => 'Message',
        'source_page' => 'Source page',
        'locale' => 'Locale',
    ];
    foreach ($labels as $key => $label) {
        $value = trim((string) ($fields[$key] ?? ''));
        if ($value === '') {
            continue;
        }
        $lines[] = $label . ': ' . $value;
    }
    return implode("\n", $lines);
}

/**
 * Generate an idempotency key for one logical send. Generated once per
 * jsm_resend_send_html() call and reused across its retry attempts so
 * Resend can deduplicate an email that was accepted before a
 * transport/5xx failure (#92, ported from CapdesisWebLanding).
 */
function jsm_resend_idempotency_key(): string
{
    try {
        $random = bin2hex(random_bytes(16));
    } catch (Throwable $e) {
        $random = bin2hex(hash('sha256', uniqid('', true) . microtime(true) . getmypid(), true));
    }
    return 'jsm-contact-' . $random;
}

/**
 * Resolve the base retry delay in milliseconds.
 *
 * Optional override (tests) or RESEND_RETRY_BASE_DELAY_MS env (through
 * jsm_env, so getenv/$_ENV/$_SERVER all count) clamped to a small
 * bound so a contact request never hangs waiting on upstream backoff.
 */
function jsm_resend_retry_base_delay_ms(?int $override = null): int
{
    if ($override !== null) {
        return max(0, min(JSM_RESEND_RETRY_MAX_DELAY_MS, $override));
    }
    $raw = jsm_env('RESEND_RETRY_BASE_DELAY_MS');
    if ($raw === '' || preg_match('/^\d{1,6}$/', $raw) !== 1) {
        return JSM_RESEND_RETRY_BASE_DELAY_MS;
    }
    return max(0, min(JSM_RESEND_RETRY_MAX_DELAY_MS, (int) $raw));
}

/**
 * Bounded exponential backoff for a retryable Resend response.
 *
 * $attempt is 1-based (the attempt that just failed). Numeric
 * Retry-After is honoured only up to JSM_RESEND_RETRY_MAX_DELAY_MS.
 *
 * @param array<string, string> $headers Lowercase response header map
 */
function jsm_resend_retry_delay_ms(int $attempt, array $headers = [], ?int $baseDelayMs = null): int
{
    $base = jsm_resend_retry_base_delay_ms($baseDelayMs);
    if ($base <= 0) {
        return 0;
    }
    $exponent = max(0, min(10, $attempt - 1));
    $delay = $base * (1 << $exponent);
    $retryAfter = $headers['retry-after'] ?? null;
    if (is_string($retryAfter) && preg_match('/^\d{1,6}$/', trim($retryAfter)) === 1) {
        $seconds = (int) trim($retryAfter);
        if ($seconds >= 1) {
            $delay = max($delay, min($seconds * 1000, JSM_RESEND_RETRY_MAX_DELAY_MS));
        }
    }
    return max(0, min(JSM_RESEND_RETRY_MAX_DELAY_MS, $delay));
}

/**
 * @param array{api_key: string, from: string, to: string, reply_to: string, api_base: string} $config
 * @param callable(int): void|null $sleeper Optional delay injector for tests
 * @param int|null $baseDelayMs Optional retry base delay override (0 disables waits)
 * @return array{ok: bool, status: int, body: string, decoded: ?array, provider: string, headers: array<string, string>}
 */
function jsm_resend_send_html(array $config, string $to, string $subject, string $html, string $replyTo = '', string $text = '', ?callable $sleeper = null, ?int $baseDelayMs = null): array
{
    $to = trim($to);
    if (function_exists('jsm_sanitize_header_text')) {
        $subject = jsm_sanitize_header_text($subject, 140);
    } else {
        $subject = trim((string) preg_replace('/[\x00-\x1F\x7F]+/', ' ', $subject));
    }
    if ($to === '' || !filter_var($to, FILTER_VALIDATE_EMAIL)) {
        return ['ok' => false, 'status' => 400, 'body' => 'invalid recipient', 'decoded' => null, 'provider' => 'resend', 'headers' => []];
    }
    if ($subject === '' || $html === '') {
        return ['ok' => false, 'status' => 400, 'body' => 'missing subject or html', 'decoded' => null, 'provider' => 'resend', 'headers' => []];
    }
    if (!function_exists('curl_init')) {
        return ['ok' => false, 'status' => 500, 'body' => 'curl missing', 'decoded' => null, 'provider' => 'resend', 'headers' => []];
    }

    $plainText = trim($text) !== '' ? trim($text) : trim(strip_tags($html));
    $payload = [
        'from' => $config['from'],
        'to' => [$to],
        'subject' => $subject,
        'html' => $html,
        'text' => $plainText,
    ];
    $effectiveReplyTo = $replyTo !== '' ? $replyTo : $config['reply_to'];
    if ($effectiveReplyTo !== '') {
        $payload['reply_to'] = $effectiveReplyTo;
    }

    $json = json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($json === false) {
        return ['ok' => false, 'status' => 500, 'body' => 'json encode failed', 'decoded' => null, 'provider' => 'resend', 'headers' => []];
    }

    $sleeper = $sleeper ?? static function (int $delayMs): void {
        if ($delayMs > 0) {
            usleep($delayMs * 1000);
        }
    };
    // One idempotency key per logical send, reused across retries (#92):
    // a request that was accepted before a transport/5xx failure is
    // deduplicated by Resend instead of delivering the lead twice.
    $idempotencyKey = jsm_resend_idempotency_key();
    $requestHeaders = [
        'Accept: application/json',
        'Content-Type: application/json',
        'User-Agent: ' . JSM_RESEND_USER_AGENT,
        'Authorization: Bearer ' . $config['api_key'],
        'Idempotency-Key: ' . $idempotencyKey,
    ];

    $maxAttempts = JSM_RESEND_MAX_ATTEMPTS;
    $status = 0;
    $response = '';
    $decoded = null;
    $responseHeaders = [];
    for ($attempt = 1; $attempt <= $maxAttempts; $attempt++) {
        $responseHeaders = [];
        $ch = curl_init($config['api_base'] . '/emails');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_HTTPHEADER => $requestHeaders,
            CURLOPT_POSTFIELDS => $json,
            CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$responseHeaders): int {
                $length = strlen($line);
                $parts = explode(':', $line, 2);
                if (count($parts) === 2) {
                    $name = strtolower(trim($parts[0]));
                    $value = trim($parts[1]);
                    if ($name !== '' && $value !== '') {
                        $responseHeaders[$name] = $value;
                    }
                }
                return $length;
            },
        ]);

        $rawResponse = curl_exec($ch);
        if ($rawResponse === false) {
            $message = curl_error($ch) ?: 'Unknown Resend HTTP error';
            unset($ch);
            $status = 502;
            $response = $message;
            $decoded = null;
            if ($attempt < $maxAttempts) {
                $sleeper(jsm_resend_retry_delay_ms($attempt, $responseHeaders, $baseDelayMs));
                continue;
            }
            return ['ok' => false, 'status' => $status, 'body' => $response, 'decoded' => null, 'provider' => 'resend', 'headers' => $responseHeaders];
        }

        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        unset($ch);
        $response = (string) $rawResponse;
        $decoded = null;
        if ($response !== '') {
            $parsed = json_decode($response, true);
            if (is_array($parsed)) {
                $decoded = $parsed;
            }
        }

        // A 2xx alone is not a delivery: Resend must also return the
        // email id we can trace. Fail closed (no retry) like before.
        $hasValidId = is_array($decoded) && is_string($decoded['id'] ?? null) && trim($decoded['id']) !== '';
        if ($status >= 200 && $status < 300 && !$hasValidId) {
            return [
                'ok' => false,
                'status' => 502,
                'body' => 'Resend 2xx response without email id',
                'decoded' => $decoded,
                'provider' => 'resend',
                'headers' => $responseHeaders,
            ];
        }

        if (($status === 429 || ($status >= 500 && $status <= 599)) && $attempt < $maxAttempts) {
            $sleeper(jsm_resend_retry_delay_ms($attempt, $responseHeaders, $baseDelayMs));
            continue;
        }
        break;
    }

    $hasValidId = is_array($decoded) && is_string($decoded['id'] ?? null) && trim($decoded['id']) !== '';
    return [
        'ok' => $status >= 200 && $status < 300 && $hasValidId,
        'status' => $status,
        'body' => $response,
        'decoded' => $decoded,
        'provider' => 'resend',
        'headers' => $responseHeaders,
    ];
}
