<?php
/**
 * Cloudflare Turnstile verification for the contact proxy.
 *
 * The secret is injected at deploy time (TURNSTILE_SECRET_KEY env or
 * api/secrets.php). Without a secret the check stays open (current
 * behavior: honeypot plus rate limit); provisioning the secret activates
 * enforcement. Deploy is manual, so nothing activates by surprise.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

define('JSM_TURNSTILE_VERIFY_URL', 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
define('JSM_TURNSTILE_TOKEN_FIELD', 'cf-turnstile-response');

/** @var callable|null Override in tests to stub Cloudflare siteverify. */
$GLOBALS['jsm_turnstile_verify_handler'] = null;

if (!function_exists('jsm_env')) {
    require_once __DIR__ . '/bootstrap-env.php';
}

/**
 * @return bool true when a token must be presented and verified.
 */
function jsm_turnstile_should_enforce(): bool
{
    return jsm_env('TURNSTILE_SECRET_KEY') !== '';
}

/**
 * @return string the widget token from the POST body or header, '' when absent.
 */
function jsm_turnstile_extract_token(array $post, array $server): string
{
    $headerToken = $server['HTTP_X_TURNSTILE_TOKEN'] ?? '';
    if (is_string($headerToken) && trim($headerToken) !== '') {
        return trim($headerToken);
    }
    $bodyToken = $post[JSM_TURNSTILE_TOKEN_FIELD] ?? '';
    if (is_string($bodyToken) && trim($bodyToken) !== '') {
        return trim($bodyToken);
    }

    return '';
}

/**
 * @return array{ok: bool, transport_error: bool}
 */
function jsm_turnstile_verify_result(string $token, string $clientIp): array
{
    $handler = $GLOBALS['jsm_turnstile_verify_handler'] ?? null;
    if (is_callable($handler)) {
        $result = $handler($token, $clientIp);
        if (is_array($result)) {
            return [
                'ok' => !empty($result['ok']),
                'transport_error' => !empty($result['transport_error']),
            ];
        }
        return [
            'ok' => (bool) $result,
            'transport_error' => false,
        ];
    }

    $secret = jsm_env('TURNSTILE_SECRET_KEY');
    if ($secret === '' || $token === '') {
        return ['ok' => false, 'transport_error' => false];
    }

    $verifyUrl = jsm_env('TURNSTILE_VERIFY_URL');
    if ($verifyUrl === '') {
        $verifyUrl = JSM_TURNSTILE_VERIFY_URL;
    }

    $body = http_build_query([
        'secret' => $secret,
        'response' => $token,
        'remoteip' => $clientIp,
    ]);

    $raw = false;
    $status = 0;

    if (function_exists('curl_init')) {
        $ch = curl_init($verifyUrl);
        if ($ch === false) {
            return ['ok' => false, 'transport_error' => true];
        }
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 5,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/x-www-form-urlencoded',
                'Accept: application/json',
            ],
            CURLOPT_POSTFIELDS => $body,
        ]);
        $raw = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        unset($ch);
        if ($raw === false || $status === 0 || $status >= 500) {
            return ['ok' => false, 'transport_error' => true];
        }
    } else {
        $context = stream_context_create([
            'http' => [
                'method' => 'POST',
                'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
                'content' => $body,
                'timeout' => 5,
                'ignore_errors' => true,
            ],
        ]);
        $raw = @file_get_contents($verifyUrl, false, $context);
        if ($raw === false) {
            return ['ok' => false, 'transport_error' => true];
        }
        $responseHeaders = function_exists('http_get_last_response_headers')
            ? http_get_last_response_headers()
            : null;
        if (is_array($responseHeaders)) {
            foreach ($responseHeaders as $hdr) {
                if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $hdr, $m)) {
                    $status = (int) $m[1];
                }
            }
        }
        if ($status >= 500) {
            return ['ok' => false, 'transport_error' => true];
        }
    }

    $decoded = json_decode((string) $raw, true);
    if (!is_array($decoded)) {
        return ['ok' => false, 'transport_error' => true];
    }

    return [
        'ok' => !empty($decoded['success']),
        'transport_error' => false,
    ];
}

/**
 * @return bool true only when Cloudflare accepts the token.
 */
function jsm_turnstile_verify(string $token, string $clientIp): bool
{
    return (bool) jsm_turnstile_verify_result($token, $clientIp)['ok'];
}
