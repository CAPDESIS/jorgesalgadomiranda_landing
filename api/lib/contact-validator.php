<?php
/**
 * Validate contact form fields before Resend delivery.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

/**
 * @param array<string, mixed> $fields
 * @return true|string True if valid, error message if invalid
 */
function jsm_validate_contact_fields(array $fields)
{
    $rawName = $fields['name'] ?? '';
    if (!is_string($rawName)) {
        return 'Invalid name';
    }
    $name = trim($rawName);
    if ($name === '' || strlen($name) < 2 || strlen($name) > 80) {
        return 'Invalid name';
    }
    if (!preg_match("/^[a-zA-ZÀ-ÿ\\x{00f1}\\x{00d1}\\s'\\-]{2,80}$/u", $name)) {
        return 'Invalid name';
    }

    $rawEmail = $fields['email'] ?? '';
    if (!is_string($rawEmail)) {
        return 'Invalid email';
    }
    $email = strtolower(trim($rawEmail));
    if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 120) {
        return 'Invalid email';
    }

    $rawCompany = $fields['company'] ?? '';
    if (!is_string($rawCompany)) {
        return 'Invalid company';
    }
    $company = trim($rawCompany);
    if (strlen($company) > 120) {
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
    if (!is_string($rawMessage)) {
        return 'Invalid message';
    }
    $message = trim($rawMessage);
    if (strlen($message) < 10 || strlen($message) > 2000) {
        return 'Invalid message';
    }

    return true;
}
