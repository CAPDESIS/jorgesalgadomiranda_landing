<?php
/**
 * Load deploy-injected secrets into the process environment.
 *
 * Prefer getenv / Hostinger panel env when present. Fall back to
 * api/secrets.php generated at deploy time (never commit that file).
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

/**
 * @return void
 */
function jsm_load_secrets(): void
{
    $file = dirname(__DIR__) . '/secrets.php';
    if (!is_readable($file)) {
        return;
    }

    $secrets = require $file;
    if (!is_array($secrets)) {
        return;
    }

    foreach ($secrets as $key => $value) {
        if (!is_string($key) || $key === '' || !is_scalar($value)) {
            continue;
        }
        $string = trim((string) $value);
        if ($string === '') {
            continue;
        }
        if (jsm_env($key) !== '') {
            continue;
        }
        putenv($key . '=' . $string);
        $_ENV[$key] = $string;
        $_SERVER[$key] = $string;
    }
}

/**
 * Read a trimmed env string from getenv, $_ENV, or $_SERVER (#91).
 */
function jsm_env(string $key, string $default = ''): string
{
    $value = getenv($key);
    if (is_string($value) && trim($value) !== '') {
        return trim($value);
    }
    $envVal = $_ENV[$key] ?? null;
    if (is_scalar($envVal) && trim((string) $envVal) !== '') {
        return trim((string) $envVal);
    }
    $serverVal = $_SERVER[$key] ?? null;
    if (is_scalar($serverVal) && trim((string) $serverVal) !== '') {
        return trim((string) $serverVal);
    }
    return trim($default);
}
