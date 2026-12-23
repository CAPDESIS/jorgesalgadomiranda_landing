<?php
/**
 * Simple per-IP rate limiter for the contact endpoint.
 * File-backed (sys_get_temp_dir) with flock() for atomicity; fails closed.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

/**
 * Remove expired .lock files from the rate-limit directory in bounded batches
 * so unbounded IP churn cannot exhaust tempfs inodes (#115).
 *
 * @param string $dir Rate-limit directory path
 * @param int $windowSeconds Window length in seconds
 * @param int $now Current Unix timestamp
 * @param int $maxDelete Maximum files deleted per sweep
 * @return int Number of expired lock files removed
 */
function jsm_contact_rate_limit_gc(string $dir, int $windowSeconds, int $now, int $maxDelete = 64): int
{
    $entries = @scandir($dir);
    if (!is_array($entries)) {
        return 0;
    }

    $cutoff = $now - $windowSeconds;
    $deleted = 0;
    foreach ($entries as $entry) {
        if ($deleted >= $maxDelete) {
            break;
        }
        if ($entry === '.' || $entry === '..' || substr($entry, -5) !== '.lock') {
            continue;
        }
        $candidate = $dir . DIRECTORY_SEPARATOR . $entry;
        if (!is_file($candidate)) {
            continue;
        }
        $mtime = @filemtime($candidate);
        if ($mtime === false || $mtime >= $cutoff) {
            continue;
        }
        $fh = @fopen($candidate, 'r+');
        if ($fh === false) {
            continue;
        }
        if (flock($fh, LOCK_EX | LOCK_NB)) {
            $freshMtime = @filemtime($candidate);
            if ($freshMtime !== false && $freshMtime < $cutoff) {
                if (@unlink($candidate)) {
                    $deleted++;
                }
            }
            flock($fh, LOCK_UN);
        }
        fclose($fh);
    }

    return $deleted;
}

/**
 * @param string $ip Client IP (REMOTE_ADDR)
 * @param int $maxHits Maximum allowed requests per window
 * @param int $windowSeconds Window length in seconds
 * @param bool $forceGc Force a bounded GC sweep of expired .lock files
 * @return bool True when the request is within the limit
 */
function jsm_contact_rate_limit_allow($ip, $maxHits = 5, $windowSeconds = 3600, $forceGc = false)
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'jsm-contact-rate-limit';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        error_log('[jsm-contact] rate limit: cannot create dir ' . $dir);
        return false;
    }

    $now = time();
    $gcMarker = $dir . DIRECTORY_SEPARATOR . '.gc';
    $gcMtime = @filemtime($gcMarker);
    if ($forceGc || $gcMtime === false || $gcMtime < $now - 300) {
        @touch($gcMarker, $now);
        jsm_contact_rate_limit_gc($dir, $windowSeconds, $now);
    }

    $key = preg_replace('/[^A-Za-z0-9._-]/', '_', (string) $ip);
    $path = $dir . DIRECTORY_SEPARATOR . $key . '.lock';

    $handle = @fopen($path, 'c+');
    if ($handle === false) {
        error_log('[jsm-contact] rate limit: cannot open ' . $path);
        return false;
    }
    if (!flock($handle, LOCK_EX)) {
        fclose($handle);
        error_log('[jsm-contact] rate limit: cannot lock ' . $path);
        return false;
    }

    $hits = [];
    $raw = stream_get_contents($handle);
    if (is_string($raw)) {
        foreach (explode("\n", trim($raw)) as $line) {
            $ts = (int) $line;
            if ($ts > 0 && $ts > $now - $windowSeconds) {
                $hits[] = $ts;
            }
        }
    }

    $allowed = count($hits) < $maxHits;
    if ($allowed) {
        $hits[] = $now;
    }

    rewind($handle);
    ftruncate($handle, 0);
    if ($hits !== []) {
        fwrite($handle, implode("\n", $hits) . "\n");
        fflush($handle);
    }
    flock($handle, LOCK_UN);
    fclose($handle);

    return $allowed;
}
