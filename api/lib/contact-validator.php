<?php
/**
 * Validate contact form fields before Resend delivery.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

/**
 * Count UTF-8 characters (with PCRE fallback when mbstring is unavailable).
 */
function jsm_char_len(string $value): int
{
    if (function_exists('mb_strlen')) {
        return mb_strlen($value, 'UTF-8');
    }
    $count = preg_match_all('/./us', $value);
    return $count === false ? strlen($value) : $count;
}

/**
 * Browsers submit textarea line breaks as CRLF, which counts as two
 * characters on the server while the client counted one (same parity
 * fix as CapdesisWebLanding, #92). Normalize to LF before measuring
 * and before the text is forwarded, so a message that fits the
 * client maxlength is not rejected server-side.
 */
function jsm_normalize_message(string $message): string
{
    return trim(str_replace(["\r\n", "\r"], "\n", $message));
}

/**
 * Disposable email domain list kept in exact parity with assets/js/email-validation.js (#94).
 *
 * @return list<string>
 */
function jsm_disposable_domains(): array
{
    return [
        '10minutemail.com', '10minutemail.net', '20minutemail.com', '30minutemail.com', 'mailinator.com', 'mailinator.net', 'mailinator2.com',
        'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamail.biz', 'guerrillamail.de', 'sharklasers.com', 'grr.la',
        'yopmail.com', 'yopmail.fr', 'yopmail.net', 'cool.fr.nf', 'jetable.fr.nf', 'nospam.ze.tc', 'nomail.xl.cx', 'mega.zik.dj',
        'trashmail.com', 'trashmail.net', 'trashmail.org', 'trashmail.io', 'trashmail.de', 'trash-mail.com', 'trashinbox.com',
        'throwawaymail.com', 'throwawayemail.com', 'dispostable.com', 'getnada.com', 'nada.email', 'maildrop.cc', 'mailcatch.com',
        'fakeinbox.com', 'fakemailgenerator.com', 'fake-email.com', 'tempail.com', 'tempmail.com', 'tempmail.net', 'tempmailaddress.com',
        'tempr.email', 'tmpmail.org', 'tmpmail.net', 'tmpeml.com', 'temp-mail.org', 'temp-mail.io', 'temp-mail.ru',
        'mohmal.com', 'emailondeck.com', 'moakt.com', 'mailnesia.com', 'mailnull.com', 'mytemp.email', 'discard.email', 'burnermail.io',
        'mailtemp.info', 'emailfake.com', '10mail.org', 'anonbox.net', 'boun.cr', 'inboxbear.com', 'inboxkitten.com', 'mintemail.com',
        'mvrht.com', 'spamgourmet.com', 'spambog.com', 'spambox.us', 'guerrillamailblock.com', 'sneakemail.com', 'tempemail.co',
        'throwam.com', 'yopmail.org', 'zetmail.com',
    ];
}

/**
 * Strip ASCII control characters (including CR/LF/NUL), collapse whitespace,
 * and bound UTF-8 length for email header safety (#88).
 */
function jsm_sanitize_header_text(string $value, int $maxLen = 140): string
{
    $clean = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $value);
    if (!is_string($clean)) {
        $clean = str_replace(["\r", "\n", "\0"], ' ', $value);
    }
    $clean = trim((string) preg_replace('/\s{2,}/u', ' ', $clean));
    if (jsm_char_len($clean) > $maxLen) {
        if (function_exists('mb_substr')) {
            $clean = trim(mb_substr($clean, 0, $maxLen, 'UTF-8'));
        } else {
            $clean = trim(substr($clean, 0, $maxLen));
        }
    }
    return $clean;
}

/**
 * @param array<string, mixed> $fields
 * @return true|string True if valid, error message if invalid
 */
function jsm_validate_contact_fields(array $fields)
{
    $rawName = $fields['name'] ?? '';
    if (!is_string($rawName) || !preg_match('//u', $rawName)) {
        return 'Invalid name';
    }
    $name = trim($rawName);
    $nameLen = jsm_char_len($name);
    if ($name === '' || $nameLen < 2 || $nameLen > 80) {
        return 'Invalid name';
    }
    if (!preg_match("/^[\\p{L}\\p{M}\\s'.\\-’]{2,80}$/u", $name)) {
        return 'Invalid name';
    }

    $rawEmail = $fields['email'] ?? '';
    if (!is_string($rawEmail) || !preg_match('//u', $rawEmail)) {
        return 'Invalid email';
    }
    $email = strtolower(trim($rawEmail));
    if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 120) {
        return 'Invalid email';
    }
    $atPos = strrchr($email, '@');
    $domain = $atPos !== false ? substr($atPos, 1) : '';
    if ($domain !== '' && in_array($domain, jsm_disposable_domains(), true)) {
        return 'Disposable email domains are not allowed';
    }

    $rawCompany = $fields['company'] ?? '';
    if (!is_string($rawCompany) || !preg_match('//u', $rawCompany)) {
        return 'Invalid company';
    }
    $company = trim($rawCompany);
    if (jsm_char_len($company) > 120) {
        return 'Invalid company';
    }

    $rawTopic = $fields['topic'] ?? '';
    if (!is_string($rawTopic)) {
        return 'Invalid topic';
    }
    $topic = trim($rawTopic);
    $allowedTopics = ['architecture', 'security', 'performance', 'costs', 'mobile', 'other', ''];
    if (!in_array($topic, $allowedTopics, true)) {
        return 'Invalid topic';
    }

    $rawMessage = $fields['message'] ?? '';
    if (!is_string($rawMessage) || !preg_match('//u', $rawMessage)) {
        return 'Invalid message';
    }
    $message = jsm_normalize_message($rawMessage);
    $messageLen = jsm_char_len($message);
    if ($messageLen < 10 || $messageLen > 2000) {
        return 'Invalid message';
    }

    if (array_key_exists('locale', $fields)) {
        $rawLocale = $fields['locale'];
        if (!is_string($rawLocale) || !in_array(trim($rawLocale), ['es', 'en', ''], true)) {
            return 'Invalid locale';
        }
    }

    if (array_key_exists('source_page', $fields)) {
        $rawSource = $fields['source_page'];
        if (!is_string($rawSource) || preg_match('/[\x00-\x1F\x7F]/', $rawSource)) {
            return 'Invalid source_page';
        }
        $source = trim($rawSource);
        if ($source !== '' && (jsm_char_len($source) > 120 || !preg_match('#^/[A-Za-z0-9._/~?=&%-]*$#', $source))) {
            return 'Invalid source_page';
        }
    }

    if (array_key_exists('subject', $fields)) {
        $rawSubject = $fields['subject'];
        if (!is_string($rawSubject) || preg_match('/[\x00-\x1F\x7F]/', $rawSubject)) {
            return 'Invalid subject';
        }
        if (jsm_char_len(trim($rawSubject)) > 140) {
            return 'Invalid subject';
        }
    }

    return true;
}
