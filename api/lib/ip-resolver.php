<?php
/**
 * Resolve the real client IP from trusted proxy headers.
 *
 * Ported from CapdesisWebLanding public/api/lib/ip-resolver.php (#89).
 *
 * IMPORTANT: the PHP origin must be behind Cloudflare (or another trusted
 * proxy) that injects the CF-Connecting-IP header. If the origin is reachable
 * directly, clients can spoof CF-Connecting-IP and bypass rate limits.
 * Configure the origin web server/firewall to accept connections only from
 * Cloudflare IP ranges (https://www.cloudflare.com/ips/) or from your known
 * proxy list.
 *
 * Resolution order:
 *   1. CF-Connecting-IP, only when REMOTE_ADDR is a trusted proxy and the
 *      header contains a valid IP address.
 *   2. REMOTE_ADDR (direct connection, untrusted peer, or invalid header).
 *
 * True-Client-IP is intentionally ignored, even from trusted proxies: only
 * CF-Connecting-IP is trusted so a CDN/proxy that populates True-Client-IP
 * cannot override the validated client address.
 *
 * Set TRUSTED_PROXIES to a comma-separated CIDR list to override the
 * defaults, or to an empty value to trust no proxy headers at all.
 * The override is read through jsm_env_raw() so the empty-vs-unset
 * distinction survives (#92): empty means trust nothing, unset means
 * use the defaults above. bootstrap-env.php is loaded on demand when
 * this file is probed alone, so jsm_env_raw() always exists.
 */
if (!defined('JSM_CONTACT_PROXY')) {
    http_response_code(403);
    exit('Forbidden');
}

if (!function_exists('jsm_env_raw')) {
    require_once __DIR__ . '/bootstrap-env.php';
}

function jsm_default_trusted_cidrs(): array {
    return [
        // RFC1918 & loopback reverse-proxy ranges (Apache/Nginx/local dev)
        '10.0.0.0/8',
        '172.16.0.0/12',
        '192.168.0.0/16',
        '127.0.0.0/8',
        '::1/128',
        // Cloudflare IPv4 (https://www.cloudflare.com/ips-v4)
        '173.245.48.0/20',
        '103.21.244.0/22',
        '103.22.200.0/22',
        '103.31.4.0/22',
        '141.101.64.0/18',
        '108.162.192.0/18',
        '190.93.240.0/20',
        '188.114.96.0/20',
        '197.234.240.0/22',
        '198.41.128.0/17',
        '162.158.0.0/15',
        '104.16.0.0/13',
        '104.24.0.0/14',
        '172.64.0.0/13',
        '131.0.72.0/22',
        // Cloudflare IPv6 (https://www.cloudflare.com/ips-v6)
        '2400:cb00::/32',
        '2606:4700::/32',
        '2803:f800::/32',
        '2405:b500::/32',
        '2405:8100::/32',
        '2a06:98c0::/29',
        '2c0f:f248::/32',
    ];
}

/**
 * Parse TRUSTED_PROXIES override from environment.
 *
 * Returns null when unset (use defaults), [] when explicitly empty (trust no
 * proxy headers), or a list of CIDR/IP strings when configured.
 *
 * @return array<int, string>|null
 */
function jsm_trusted_proxies_from_env(): ?array {
    $raw = jsm_env_raw('TRUSTED_PROXIES');
    if ($raw === null) {
        return null;
    }

    if (trim($raw) === '') {
        return [];
    }

    $cidrs = [];
    foreach (explode(',', $raw) as $part) {
        $trimmed = trim($part);
        if ($trimmed !== '') {
            $cidrs[] = $trimmed;
        }
    }

    return $cidrs;
}

function jsm_normalize_ip_bytes(string $ip): ?string {
    $packed = @inet_pton($ip);
    if ($packed === false) {
        return null;
    }

    // Unmap IPv4-mapped IPv6 addresses (::ffff:a.b.c.d -> a.b.c.d) to match IPv4 CIDRs.
    if (strlen($packed) === 16 && substr($packed, 0, 12) === "\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xff") {
        return substr($packed, 12, 4);
    }

    return $packed;
}

function jsm_ip_in_cidr(string $ip, string $cidr): bool {
    $cidr = trim($cidr);
    if ($cidr === '') {
        return false;
    }

    $prefix = null;
    $networkStr = $cidr;
    if (str_contains($cidr, '/')) {
        [$networkStr, $prefixStr] = explode('/', $cidr, 2);
        if (!preg_match('/^\d+$/', $prefixStr)) {
            return false;
        }
        $prefix = (int)$prefixStr;
    }

    $ipBytes = jsm_normalize_ip_bytes($ip);
    $netBytes = jsm_normalize_ip_bytes($networkStr);
    if ($ipBytes === null || $netBytes === null) {
        return false;
    }

    $len = strlen($netBytes);
    if (strlen($ipBytes) !== $len) {
        return false;
    }

    $maxBits = $len * 8;
    if ($prefix === null) {
        $prefix = $maxBits;
    }
    if ($prefix < 0 || $prefix > $maxBits) {
        return false;
    }

    $fullBytes = intdiv($prefix, 8);
    $remBits = $prefix % 8;

    if ($fullBytes > 0 && substr($ipBytes, 0, $fullBytes) !== substr($netBytes, 0, $fullBytes)) {
        return false;
    }

    if ($remBits > 0) {
        $mask = (0xFF << (8 - $remBits)) & 0xFF;
        if ((ord($ipBytes[$fullBytes]) & $mask) !== (ord($netBytes[$fullBytes]) & $mask)) {
            return false;
        }
    }

    return true;
}

function jsm_is_trusted_proxy_ip(string $ip, array $trustedCidrs): bool {
    foreach ($trustedCidrs as $cidr) {
        if (is_string($cidr) && jsm_ip_in_cidr($ip, $cidr)) {
            return true;
        }
    }

    return false;
}

/**
 * Whether this request genuinely originates on the local machine.
 * Used only for dev carve-outs (localhost CORS origins).
 *
 * NEVER key this on $_SERVER['SERVER_NAME']: under UseCanonicalName
 * Off (Apache/LiteSpeed default) it reflects the client-supplied Host
 * header, so `Host: localhost` from anywhere on the internet would
 * pass (#467, ported from CapdesisWebLanding public/api/lib/
 * ip-resolver.php in #92). Local means only:
 *   1. the PHP built-in server SAPI (local `php -S` development), or
 *   2. a loopback REMOTE_ADDR peer (127.0.0.0/8 or ::1): the TCP peer
 *      of a same-machine request, which a remote client cannot forge.
 * Private LAN peers are NOT loopback; LAN dev goes through cli-server.
 * Missing/invalid REMOTE_ADDR fails closed (remote).
 *
 * @param array<string, mixed>|null $server Optional server array for testing.
 */
function jsm_is_local_request(?array $server = null): bool
{
    if (php_sapi_name() === 'cli-server') {
        return true;
    }
    if ($server === null) {
        $server = $_SERVER;
    }
    $remoteAddr = '';
    if (!empty($server['REMOTE_ADDR']) && is_string($server['REMOTE_ADDR'])) {
        $candidate = trim($server['REMOTE_ADDR']);
        if (filter_var($candidate, FILTER_VALIDATE_IP) !== false) {
            $remoteAddr = $candidate;
        }
    }
    if ($remoteAddr === '') {
        return false;
    }
    return jsm_ip_in_cidr($remoteAddr, '127.0.0.0/8')
        || jsm_ip_in_cidr($remoteAddr, '::1/128');
}

/**
 * @param array<string, mixed>|null $server Optional server array for testing.
 * @return string Validated client IP address or '0.0.0.0' when none is found.
 */
function jsm_resolve_client_ip(?array $server = null, ?array $trustedCidrs = null): string {
    if ($server === null) {
        $server = $_SERVER;
    }

    $remoteAddr = '';
    if (!empty($server['REMOTE_ADDR']) && is_string($server['REMOTE_ADDR'])) {
        $candidate = trim($server['REMOTE_ADDR']);
        if (filter_var($candidate, FILTER_VALIDATE_IP) !== false) {
            $remoteAddr = $candidate;
        }
    }

    if ($remoteAddr === '') {
        return '0.0.0.0';
    }

    if ($trustedCidrs === null) {
        $envCidrs = jsm_trusted_proxies_from_env();
        $trustedCidrs = $envCidrs ?? jsm_default_trusted_cidrs();
    }

    if (jsm_is_trusted_proxy_ip($remoteAddr, $trustedCidrs)) {
        if (!empty($server['HTTP_CF_CONNECTING_IP']) && is_string($server['HTTP_CF_CONNECTING_IP'])) {
            $cfIp = trim($server['HTTP_CF_CONNECTING_IP']);
            if (filter_var($cfIp, FILTER_VALIDATE_IP) !== false) {
                return $cfIp;
            }
        }
    }

    return $remoteAddr;
}
