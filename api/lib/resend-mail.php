<?php
/**
 * Thin Resend HTTP client for jorgesalgadomiranda.com contact leads.
 * Pattern shared with CapdesisWebLanding public/api/lib/resend-mail.php.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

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
 * @param array{api_key: string, from: string, to: string, reply_to: string, api_base: string} $config
 * @return array{ok: bool, status: int, body: string, decoded: ?array, provider: string}
 */
function jsm_resend_send_html(array $config, string $to, string $subject, string $html, string $replyTo = '', string $text = ''): array
{
    $to = trim($to);
    if (function_exists('jsm_sanitize_header_text')) {
        $subject = jsm_sanitize_header_text($subject, 140);
    } else {
        $subject = trim((string) preg_replace('/[\x00-\x1F\x7F]+/', ' ', $subject));
    }
    if ($to === '' || !filter_var($to, FILTER_VALIDATE_EMAIL)) {
        return ['ok' => false, 'status' => 400, 'body' => 'invalid recipient', 'decoded' => null, 'provider' => 'resend'];
    }
    if ($subject === '' || $html === '') {
        return ['ok' => false, 'status' => 400, 'body' => 'missing subject or html', 'decoded' => null, 'provider' => 'resend'];
    }
    if (!function_exists('curl_init')) {
        return ['ok' => false, 'status' => 500, 'body' => 'curl missing', 'decoded' => null, 'provider' => 'resend'];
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
        return ['ok' => false, 'status' => 500, 'body' => 'json encode failed', 'decoded' => null, 'provider' => 'resend'];
    }

    $maxAttempts = 2;
    $status = 0;
    $response = '';
    $decoded = null;
    for ($attempt = 1; $attempt <= $maxAttempts; $attempt++) {
        $ch = curl_init($config['api_base'] . '/emails');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_HTTPHEADER => [
                'Accept: application/json',
                'Content-Type: application/json',
                'User-Agent: jsm-contact-proxy/1.0',
                'Authorization: Bearer ' . $config['api_key'],
            ],
            CURLOPT_POSTFIELDS => $json,
        ]);

        $rawResponse = curl_exec($ch);
        if ($rawResponse === false) {
            $message = curl_error($ch) ?: 'Unknown Resend HTTP error';
            unset($ch);
            $status = 502;
            $response = $message;
            $decoded = null;
            if ($attempt < $maxAttempts) {
                usleep(50000);
                continue;
            }
            return ['ok' => false, 'status' => $status, 'body' => $response, 'decoded' => null, 'provider' => 'resend'];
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

        if (($status === 429 || $status >= 500) && $attempt < $maxAttempts) {
            usleep(50000);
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
    ];
}
