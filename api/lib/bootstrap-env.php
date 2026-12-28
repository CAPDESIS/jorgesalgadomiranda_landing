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
 * Read the raw (untrimmed) value of an env var from getenv, $_ENV, or
 * $_SERVER, in that order. Returns null when the variable is unset in
 * every source, and the stored string (possibly empty) when it is set.
 * The empty-vs-unset distinction matters for fail-closed switches such
 * as TRUSTED_PROXIES="" (trust no proxy headers at all).
 *
 * This is the single env-reading implementation for the contact proxy
 * (#92): nothing under api/lib/ reads getenv/$_ENV/$_SERVER directly
 * for configuration values; use jsm_env_raw() for tri-state checks and
 * jsm_env() for a trimmed value with a default.
 */
function jsm_env_raw(string $key): ?string
{
    $value = getenv($key);
    if ($value !== false) {
        return (string) $value;
    }
    if (array_key_exists($key, $_ENV) && is_scalar($_ENV[$key])) {
        return (string) $_ENV[$key];
    }
    if (array_key_exists($key, $_SERVER) && is_scalar($_SERVER[$key])) {
        return (string) $_SERVER[$key];
    }
    return null;
}

/**
 * Read a trimmed env string from getenv, $_ENV, or $_SERVER (#91).
 * A source that holds only whitespace does not shadow a later source
 * that holds a real value; the default applies when no source does.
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
