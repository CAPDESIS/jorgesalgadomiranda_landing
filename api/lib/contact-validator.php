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
    $message = trim($rawMessage);
    $messageLen = jsm_char_len($message);
    if ($messageLen < 10 || $messageLen > 2000) {
        return 'Invalid message';
    }

    return true;
}
