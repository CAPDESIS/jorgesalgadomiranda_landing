<?php
declare(strict_types=1);

/**
 * Contract tests for the Resend-only contact proxy.
 *
 *   php scripts/test-contact-api.php
 */
define('JSM_CONTACT_PROXY', true);

$root = dirname(__DIR__);
// Single shared loader (#92): the same require list as api/contact.php,
// so the contract suite exercises exactly what production loads.
require $root . '/api/lib/contact-proxy.php';

$failures = 0;
$jsmTestProcesses = [];
$jsmTestCleanupFiles = [];
$jsmTestCleanupDirectories = [];
$jsmTestCleaningUp = false;

function jsm_test_track_process($process): void
{
    global $jsmTestProcesses;
    if (is_resource($process)) {
        $jsmTestProcesses[] = $process;
    }
}

function jsm_test_track_cleanup_file(string $path): void
{
    global $jsmTestCleanupFiles;
    $jsmTestCleanupFiles[] = $path;
}

function jsm_test_track_cleanup_directory(string $path): void
{
    global $jsmTestCleanupDirectories;
    $jsmTestCleanupDirectories[] = $path;
}

function jsm_test_stop_process($process): void
{
    if (!is_resource($process)) {
        return;
    }

    $status = proc_get_status($process);
    if (!empty($status['running'])) {
        @proc_terminate($process, 15);
        for ($i = 0; $i < 10; $i++) {
            usleep(50000);
            $status = proc_get_status($process);
            if (empty($status['running'])) {
                break;
            }
        }
        if (!empty($status['running'])) {
            @proc_terminate($process, 9);
        }
    }

    @proc_close($process);
}

function jsm_test_cleanup(): void
{
    global $jsmTestProcesses, $jsmTestCleanupFiles, $jsmTestCleanupDirectories, $jsmTestCleaningUp;
    if ($jsmTestCleaningUp) {
        return;
    }
    $jsmTestCleaningUp = true;

    foreach ($jsmTestProcesses as $process) {
        jsm_test_stop_process($process);
    }
    foreach ($jsmTestCleanupFiles as $path) {
        @unlink($path);
    }
    foreach ($jsmTestCleanupDirectories as $path) {
        @rmdir($path);
    }
}

function jsm_test_remove_tree(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST) as $entry) {
        $entry->isDir() ? @rmdir($entry->getPathname()) : @unlink($entry->getPathname());
    }
    @rmdir($dir);
}

function jsm_test_handle_signal(int $signal): void
{
    jsm_test_cleanup();
    exit(128 + $signal);
}

/**
 * A loopback port the kernel reports as free right now (bind to port 0).
 */
function jsm_test_free_loopback_port(): int
{
    $socket = @stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
    if ($socket === false) {
        throw new RuntimeException("cannot reserve a loopback port: {$errstr}");
    }
    $name = (string) stream_socket_get_name($socket, false);
    fclose($socket);
    $port = (int) substr($name, (int) strrpos($name, ':') + 1);
    if ($port <= 0) {
        throw new RuntimeException("cannot read the reserved loopback port from '{$name}'");
    }
    return $port;
}

/**
 * Start `php -S` on a loopback port that THIS server is proven to own.
 *
 * The previous version picked random_int(21000, 45000) and called the server
 * ready as soon as a TCP connect to that port succeeded. When the port was
 * already taken, php -S exited with "Address already in use" while the connect
 * reached the other listener, so the test posted to the wrong server and failed
 * with a 404 from an unrelated mock (main run 40928363474, 2026-10-29).
 *
 * Now the kernel picks a free port, and the server only counts as ready when
 * its own log says it started on that port, the process is still running, and
 * the port accepts a connection. Losing the small race between reserving the
 * port and php -S binding it is detected the same way and retried on a new
 * port, at most $attempts times.
 *
 * @param list<string> $serverArgs arguments after `-S 127.0.0.1:<port>`
 * @param array<string, string> $env
 * @return array{process: resource, port: int, stdout: string, stderr: string}
 */
function jsm_test_start_php_server(array $serverArgs, string $cwd, array $env, int $attempts = 5): array
{
    $lastLog = '';
    for ($attempt = 1; $attempt <= $attempts; $attempt++) {
        $port = jsm_test_free_loopback_port();
        $stdout = (string) tempnam(sys_get_temp_dir(), 'jsm_srv_out_');
        $stderr = (string) tempnam(sys_get_temp_dir(), 'jsm_srv_err_');
        jsm_test_track_cleanup_file($stdout);
        jsm_test_track_cleanup_file($stderr);
        $process = proc_open(
            array_merge([PHP_BINARY, '-S', '127.0.0.1:' . $port], $serverArgs),
            [1 => ['file', $stdout, 'a'], 2 => ['file', $stderr, 'a']],
            $pipes,
            $cwd,
            $env
        );
        if (!is_resource($process)) {
            $lastLog = "attempt {$attempt}: proc_open failed";
            continue;
        }
        jsm_test_track_process($process);
        // php -S announces the address it actually bound, on stderr (stdout on
        // older builds), e.g. "Development Server (http://127.0.0.1:PORT) started".
        $startedHere = '#Development Server.*127\.0\.0\.1:' . $port . '\b#';
        $log = '';
        for ($i = 0; $i < 100; $i++) {
            usleep(50000);
            $log = (string) @file_get_contents($stderr) . (string) @file_get_contents($stdout);
            $running = !empty(proc_get_status($process)['running']);
            if (!$running) {
                break;
            }
            if (preg_match($startedHere, $log) === 1) {
                $fp = @fsockopen('127.0.0.1', $port, $errno, $errstr, 0.5);
                if ($fp) {
                    fclose($fp);
                    return ['process' => $process, 'port' => $port, 'stdout' => $stdout, 'stderr' => $stderr];
                }
            }
        }
        $lastLog = "attempt {$attempt} on port {$port}: " . trim($log);
        jsm_test_stop_process($process);
    }
    throw new RuntimeException("php -S did not start after {$attempts} attempts; last: {$lastLog}");
}

register_shutdown_function('jsm_test_cleanup');
if (function_exists('pcntl_async_signals') && function_exists('pcntl_signal')) {
    pcntl_async_signals(true);
    pcntl_signal(SIGTERM, 'jsm_test_handle_signal');
    pcntl_signal(SIGINT, 'jsm_test_handle_signal');
}

function check(string $name, bool $ok, string $details = ''): void
{
    global $failures;
    if ($ok) {
        echo "PASS: {$name}\n";
        return;
    }
    $suffix = $details !== '' ? " ({$details})" : '';
    echo "FAIL: {$name}{$suffix}\n";
    $failures++;
}

// --- Validator ---
check('valid payload accepted', jsm_validate_contact_fields([
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'company' => 'Capdesis',
    'topic' => 'architecture',
    'message' => 'Need a short architecture review for our API.',
]) === true);

check('short message rejected', jsm_validate_contact_fields([
    'name' => 'Jorge',
    'email' => 'jorge@example.com',
    'topic' => 'other',
    'message' => 'too short',
]) === 'Invalid message');

check('bad email rejected', jsm_validate_contact_fields([
    'name' => 'Jorge',
    'email' => 'not-an-email',
    'topic' => 'other',
    'message' => 'This message is long enough for validation.',
]) === 'Invalid email');

check('bad topic rejected', jsm_validate_contact_fields([
    'name' => 'Jorge',
    'email' => 'jorge@example.com',
    'topic' => 'hacking',
    'message' => 'This message is long enough for validation.',
]) === 'Invalid topic');

// Non-scalar / array inputs must fail validation without PHP warnings (#114).
$arrayWarnings = [];
set_error_handler(static function (int $errno, string $errstr) use (&$arrayWarnings): bool {
    $arrayWarnings[] = $errstr;
    return true;
});
$arrayResultName = jsm_validate_contact_fields([
    'name' => ['Alice'],
    'email' => 'jorge@example.com',
    'topic' => 'other',
    'message' => 'This message is long enough for validation.',
]);
$arrayResultCompany = jsm_validate_contact_fields([
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'company' => ['Capdesis'],
    'topic' => 'other',
    'message' => 'This message is long enough for validation.',
]);
$arrayResultEmail = jsm_validate_contact_fields([
    'name' => 'Jorge Salgado',
    'email' => ['jorge@example.com'],
    'topic' => 'other',
    'message' => 'This message is long enough for validation.',
]);
$arrayResultTopic = jsm_validate_contact_fields([
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'topic' => ['other'],
    'message' => 'This message is long enough for validation.',
]);
$arrayResultMessage = jsm_validate_contact_fields([
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'topic' => 'other',
    'message' => ['This message is long enough for validation.'],
]);
restore_error_handler();
check('array fields rejected cleanly without warnings', $arrayWarnings === []
    && $arrayResultName === 'Invalid name'
    && $arrayResultCompany === 'Invalid company'
    && $arrayResultEmail === 'Invalid email'
    && $arrayResultTopic === 'Invalid topic'
    && $arrayResultMessage === 'Invalid message',
    implode('; ', $arrayWarnings));

// UTF-8 character lengths and international/dotted names (#105).
$validBase = [
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'company' => 'Capdesis',
    'topic' => 'architecture',
    'message' => 'This message is long enough for validation.',
];
check('accepts 41-char accented name (82 bytes)', jsm_validate_contact_fields(array_merge($validBase, ['name' => str_repeat('á', 41)])) === true);
check('accepts CJK name', jsm_validate_contact_fields(array_merge($validBase, ['name' => '山田太郎'])) === true);
check('accepts dotted name', jsm_validate_contact_fields(array_merge($validBase, ['name' => 'J. R. Smith'])) === true);
check('accepts 61-char accented company (122 bytes)', jsm_validate_contact_fields(array_merge($validBase, ['company' => str_repeat('é', 61)])) === true);
check('accepts 1001-char accented message (2002 bytes)', jsm_validate_contact_fields(array_merge($validBase, ['message' => str_repeat('á', 1001)])) === true);
check('accepts 2000-char accented message', jsm_validate_contact_fields(array_merge($validBase, ['message' => str_repeat('á', 2000)])) === true);
check('rejects 81-char accented name', jsm_validate_contact_fields(array_merge($validBase, ['name' => str_repeat('á', 81)])) === 'Invalid name');
check('rejects 121-char accented company', jsm_validate_contact_fields(array_merge($validBase, ['company' => str_repeat('é', 121)])) === 'Invalid company');
check('rejects 2001-char accented message', jsm_validate_contact_fields(array_merge($validBase, ['message' => str_repeat('á', 2001)])) === 'Invalid message');
check('rejects numeric name', jsm_validate_contact_fields(array_merge($validBase, ['name' => '12345'])) === 'Invalid name');
check('rejects script tag in name', jsm_validate_contact_fields(array_merge($validBase, ['name' => '<script>alert(1)</script>'])) === 'Invalid name');
check('rejects invalid UTF-8 in message', jsm_validate_contact_fields(array_merge($validBase, ['message' => "hello world \x80\xff valid"])) === 'Invalid message');
// Browsers submit textarea line breaks as CRLF (counts 2 server-side vs 1 in
// the client maxlength=2000); normalize to LF before measuring (#92 parity
// with CapdesisWebLanding). A 2000-char LF message with 10 breaks arrives as
// 2010 raw chars and must still be accepted; 2001 normalized chars must fail.
$crlfAtLimit = str_repeat('a', 1900) . str_repeat("\r\n" . str_repeat('b', 9), 10);
check('accepts CRLF message at the 2000-char limit', jsm_validate_contact_fields(array_merge($validBase, ['message' => $crlfAtLimit])) === true);
check('rejects CRLF message over the 2000-char limit', jsm_validate_contact_fields(array_merge($validBase, ['message' => $crlfAtLimit . 'c'])) === 'Invalid message');
check('normalizes CRLF and CR in message', jsm_normalize_message("a\r\nb\rc\n") === "a\nb\nc");

// Rate-limit GC removes expired .lock files while preserving fresh ones (#115).
$gcDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'jsm-rl-gc-test-' . bin2hex(random_bytes(6));
mkdir($gcDir, 0700, true);
register_shutdown_function('jsm_test_remove_tree', $gcDir);
$now = time();
$expiredLock = $gcDir . DIRECTORY_SEPARATOR . '198.51.100.1.lock';
$freshLock = $gcDir . DIRECTORY_SEPARATOR . '198.51.100.2.lock';
file_put_contents($expiredLock, (string) ($now - 7200) . "\n");
file_put_contents($freshLock, (string) $now . "\n");
touch($expiredLock, $now - 7200);
touch($freshLock, $now);
$removed = jsm_contact_rate_limit_gc($gcDir, 3600, $now);
check('rate-limit gc removes expired locks only', $removed === 1 && !file_exists($expiredLock) && file_exists($freshLock));

// --- Resend config ---
putenv('RESEND_API_KEY');
putenv('RESEND_FROM');
putenv('RESEND_TO');
unset($_ENV['RESEND_API_KEY'], $_ENV['RESEND_FROM'], $_ENV['RESEND_TO']);
check('resend config null without key', jsm_resend_config_from_env() === null);

putenv('RESEND_API_KEY=re_test_key');
$_ENV['RESEND_API_KEY'] = 're_test_key';
putenv('RESEND_FROM=Jorge <noreply@jorgesalgadomiranda.com>');
$_ENV['RESEND_FROM'] = 'Jorge <noreply@jorgesalgadomiranda.com>';
$config = jsm_resend_config_from_env();
check('resend config loads', is_array($config) && ($config['api_key'] ?? '') === 're_test_key');
check('resend default to', is_array($config) && ($config['to'] ?? '') === 'jorgesalgadomiranda@protonmail.com');

$html = jsm_resend_contact_html([
    'name' => 'Ada',
    'email' => 'ada@example.com',
    'message' => "Hello\nWorld",
]);
check('html includes name', strpos($html, 'Ada') !== false);
check('html escapes', strpos($html, '<script>') === false);

// Mock Resend with a local PHP server
$mockDir = sys_get_temp_dir() . '/jsm_resend_mock_' . bin2hex(random_bytes(4));
mkdir($mockDir, 0700, true);
$mockRouter = $mockDir . '/router.php';
jsm_test_track_cleanup_directory($mockDir);
jsm_test_track_cleanup_file($mockRouter);
file_put_contents($mockRouter, <<<'PHP'
<?php
header('Content-Type: application/json');
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($path === '/emails' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    http_response_code(200);
    echo json_encode(['id' => 'email_test_1']);
    return true;
}
http_response_code(404);
echo json_encode(['error' => 'not found']);
return true;
PHP);

$mockPort = 0;
$mockStartError = '';
try {
    $mockServer = jsm_test_start_php_server([$mockRouter], $mockDir, ['PATH' => getenv('PATH') ?: '/usr/bin']);
    $mockPort = $mockServer['port'];
} catch (RuntimeException $e) {
    $mockStartError = $e->getMessage();
}
check('resend mock server started', $mockPort > 0, $mockStartError);

putenv('RESEND_API_BASE=http://127.0.0.1:' . $mockPort);
$_ENV['RESEND_API_BASE'] = 'http://127.0.0.1:' . $mockPort;
$config = jsm_resend_config_from_env();
$send = jsm_resend_send_html($config, 'jorgesalgadomiranda@protonmail.com', 'Test lead', $html, 'ada@example.com');
check('resend mock send ok', $send['ok'] === true, 'status=' . ($send['status'] ?? '?') . ' body=' . substr((string) ($send['body'] ?? ''), 0, 120));
check('resend mock id', ($send['decoded']['id'] ?? null) === 'email_test_1');

// --- HTTP endpoint smoke via php -S ---
// The contact rate limiter keeps 5 hits per IP per hour under sys_get_temp_dir().
// Each run gets its own TMPDIR so repeated runs never exhaust the shared counter.
$contactTmp = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'jsm-contact-test-' . bin2hex(random_bytes(6));
mkdir($contactTmp, 0700, true);
register_shutdown_function('jsm_test_remove_tree', $contactTmp);
$docroot = $root;
$env = [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'TMPDIR' => $contactTmp,
    'RESEND_API_KEY' => 're_test_key',
    'RESEND_FROM' => 'Jorge <noreply@jorgesalgadomiranda.com>',
    'RESEND_TO' => 'jorgesalgadomiranda@protonmail.com',
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $mockPort, // dead: expect 502 without fallback
];
// Start a fresh mock for the endpoint test
$mockDir2 = sys_get_temp_dir() . '/jsm_resend_mock2_' . bin2hex(random_bytes(4));
mkdir($mockDir2, 0700, true);
$mockRouter2 = $mockDir2 . '/router.php';
jsm_test_track_cleanup_directory($mockDir2);
jsm_test_track_cleanup_file($mockRouter2);
file_put_contents($mockRouter2, <<<'PHP'
<?php
header('Content-Type: application/json');
if (parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) === '/emails' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    http_response_code(200);
    echo json_encode(['id' => 'email_ep']);
    return true;
}
http_response_code(404);
echo json_encode(['error' => 'not found']);
return true;
PHP);
try {
    $mockServer2 = jsm_test_start_php_server([$mockRouter2], $mockDir2, ['PATH' => getenv('PATH') ?: '/usr/bin']);
} catch (RuntimeException $e) {
    fwrite(STDERR, 'ERROR: endpoint Resend mock did not start: ' . $e->getMessage() . "\n");
    exit(1);
}
$env['RESEND_API_BASE'] = 'http://127.0.0.1:' . $mockServer2['port'];

try {
    $contactServer = jsm_test_start_php_server(['-t', $docroot], $docroot, $env);
} catch (RuntimeException $e) {
    fwrite(STDERR, 'ERROR: contact test server did not start: ' . $e->getMessage() . "\n");
    exit(1);
}
$port = $contactServer['port'];

$payload = http_build_query([
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'company' => 'Capdesis',
    'topic' => 'security',
    'message' => 'Please review the authentication flow for our fleet apps.',
    'subject' => 'New lead from jorgesalgadomiranda.com',
]);

$ch = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Accept: application/json'],
    CURLOPT_POSTFIELDS => $payload,
    CURLOPT_TIMEOUT => 10,
]);
$body = curl_exec($ch);
$status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
$decoded = is_string($body) ? json_decode($body, true) : null;
check('contact endpoint 200', $status === 200, 'status=' . $status . ' body=' . substr((string) $body, 0, 200));
check('contact endpoint success', is_array($decoded) && ($decoded['success'] ?? false) === true);
check('contact endpoint provider resend', is_array($decoded) && ($decoded['provider'] ?? '') === 'resend');

// --- Origin allowlist (#101): a foreign Origin must never reach the mail transport ---
$ch = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Accept: application/json', 'Origin: https://evil.example'],
    CURLOPT_POSTFIELDS => $payload,
    CURLOPT_TIMEOUT => 10,
]);
$foreignBody = curl_exec($ch);
$foreignStatus = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
$foreignJson = is_string($foreignBody) ? json_decode($foreignBody, true) : null;
check('foreign origin: 403', $foreignStatus === 403, 'status=' . $foreignStatus . ' body=' . substr((string) $foreignBody, 0, 200));
check('foreign origin: not success', is_array($foreignJson) && ($foreignJson['success'] ?? true) === false);

$ch = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Accept: application/json', 'Origin: https://jorgesalgadomiranda.com'],
    CURLOPT_POSTFIELDS => $payload,
    CURLOPT_TIMEOUT => 10,
]);
$ownBody = curl_exec($ch);
$ownStatus = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
$ownJson = is_string($ownBody) ? json_decode($ownBody, true) : null;
check('own origin: 200', $ownStatus === 200, 'status=' . $ownStatus . ' body=' . substr((string) $ownBody, 0, 200));
check('own origin: success', is_array($ownJson) && ($ownJson['success'] ?? false) === true);

$ch = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST => 'OPTIONS',
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Origin: https://evil.example', 'Access-Control-Request-Method: POST'],
    CURLOPT_TIMEOUT => 10,
]);
curl_exec($ch);
$foreignPreflight = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
check('foreign preflight: 403', $foreignPreflight === 403, 'status=' . $foreignPreflight);

// honeypot
$ch = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POSTFIELDS => http_build_query([
        'name' => 'Bot',
        'email' => 'bot@example.com',
        'topic' => 'other',
        'message' => 'This would be spam content long enough.',
        'botcheck' => 'http://spam.example',
    ]),
]);
$honeypotBody = curl_exec($ch);
$honeypotStatus = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
$honeypotJson = is_string($honeypotBody) ? json_decode($honeypotBody, true) : null;
check('honeypot soft-succeeds', $honeypotStatus === 200 && ($honeypotJson['success'] ?? false) === true);


// --- Resend is the only mail transport (C07-11) ---
// Fleet policy: correo solo por Resend. No SMTP code path may remain in api/.
$smtpHits = [];
$apiTree = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root . '/api', FilesystemIterator::SKIP_DOTS));
foreach ($apiTree as $apiFile) {
    // secrets.php is generated at deploy time and gitignored; it is not code.
    if (!$apiFile->isFile() || $apiFile->getExtension() !== 'php' || $apiFile->getFilename() === 'secrets.php') {
        continue;
    }
    if (stripos((string) file_get_contents($apiFile->getPathname()), 'smtp') !== false) {
        $smtpHits[] = substr($apiFile->getPathname(), strlen($root) + 1);
    }
}
check('api/ has no SMTP transport', $smtpHits === [], implode(', ', $smtpHits));
check('api/lib/smtp-mail.php removed', !file_exists($root . '/api/lib/smtp-mail.php'));

/**
 * Start a throwaway php -S for the contact endpoint, post the payload, stop it.
 *
 * @return array{ready: bool, status: int, body: string, log: string}
 */
function jsm_test_post_contact(string $root, string $tmp, array $env, string $payload): array
{
    $env['TMPDIR'] = $tmp;
    try {
        $server = jsm_test_start_php_server(['-t', $root], $root, $env);
    } catch (RuntimeException $e) {
        return ['ready' => false, 'status' => 0, 'body' => '', 'log' => $e->getMessage()];
    }
    $proc = $server['process'];
    $port = $server['port'];
    $err = $server['stderr'];
    $ch = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
        CURLOPT_POSTFIELDS => $payload,
        CURLOPT_TIMEOUT => 10,
    ]);
    $body = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    jsm_test_stop_process($proc);
    return [
        'ready' => true,
        'status' => $status,
        'body' => is_string($body) ? $body : '',
        'log' => (string) file_get_contents($err),
    ];
}

$contactPayload = http_build_query([
    'name' => 'Jorge Salgado',
    'email' => 'jorge@example.com',
    'topic' => 'security',
    'message' => 'Please review the authentication flow for our fleet apps.',
]);

// Resend configured but unreachable: 503, generic body, error logged server-side.
$resendDown = jsm_test_post_contact($root, $contactTmp, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'RESEND_API_KEY' => 're_test_key',
    'RESEND_FROM' => 'Jorge <noreply@jorgesalgadomiranda.com>',
    'RESEND_TO' => 'jorgesalgadomiranda@protonmail.com',
    'RESEND_API_BASE' => 'http://127.0.0.1:1',
], $contactPayload);
check('resend down: server started', $resendDown['ready']);
check('resend down: 503', $resendDown['status'] === 503, 'status=' . $resendDown['status']);
$resendDownJson = json_decode($resendDown['body'], true);
check('resend down: generic message', is_array($resendDownJson)
    && ($resendDownJson['success'] ?? true) === false
    && ($resendDownJson['message'] ?? '') === 'Contact service unavailable', substr($resendDown['body'], 0, 160));
check('resend down: no transport detail leaked', stripos($resendDown['body'], '127.0.0.1') === false
    && stripos($resendDown['body'], 'smtp') === false);
check('resend down: error logged', strpos($resendDown['log'], '[jsm-contact]') !== false, substr($resendDown['log'], 0, 200));

// Only SMTP_* configured (the old fallback): must not be used. 503, no SMTP attempt.
$smtpOnly = jsm_test_post_contact($root, $contactTmp, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'SMTP_HOST' => 'smtp.example.invalid',
    'SMTP_PORT' => '465',
    'SMTP_USER' => 'user@example.com',
    'SMTP_PASS' => 'secret',
    'SMTP_FROM' => 'user@example.com',
], $contactPayload);
check('smtp only: 503', $smtpOnly['status'] === 503, 'status=' . $smtpOnly['status']);
$smtpOnlyJson = json_decode($smtpOnly['body'], true);
check('smtp only: generic message', is_array($smtpOnlyJson)
    && ($smtpOnlyJson['message'] ?? '') === 'Contact service unavailable');
check('smtp only: error logged', strpos($smtpOnly['log'], '[jsm-contact]') !== false, substr($smtpOnly['log'], 0, 200));

// --- Turnstile CORS header, cURL under allow_url_fopen=0, and 503 vs 403 (#113) ---
$corsCh = curl_init('http://127.0.0.1:' . $port . '/api/contact.php');
curl_setopt_array($corsCh, [
    CURLOPT_CUSTOMREQUEST => 'OPTIONS',
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HEADER => true,
    CURLOPT_HTTPHEADER => ['Origin: https://jorgesalgadomiranda.com', 'Access-Control-Request-Method: POST'],
    CURLOPT_TIMEOUT => 10,
]);
$corsRaw = (string) curl_exec($corsCh);
$corsStatus = (int) curl_getinfo($corsCh, CURLINFO_RESPONSE_CODE);
unset($corsCh);
check('preflight 204 allows X-Turnstile-Token', $corsStatus === 204 && stripos($corsRaw, 'X-Turnstile-Token') !== false, substr($corsRaw, 0, 300));

$tsMockScript = $contactTmp . DIRECTORY_SEPARATOR . 'turnstile_mock.php';
file_put_contents($tsMockScript, <<<'PHP'
<?php
$mode = getenv('TS_MOCK_MODE') ?: 'ok';
header('Content-Type: application/json');
if ($mode === '500') {
    http_response_code(500);
    echo json_encode(['success' => false]);
    exit;
}
if ($mode === 'reject') {
    http_response_code(200);
    echo json_encode(['success' => false, 'error-codes' => ['invalid-input-response']]);
    exit;
}
http_response_code(200);
echo json_encode(['success' => true]);
PHP
);
jsm_test_track_cleanup_file($tsMockScript);

$baseTsEnv = [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'RESEND_API_KEY' => 're_test_key',
    'RESEND_FROM' => 'Jorge <noreply@jorgesalgadomiranda.com>',
    'RESEND_TO' => 'jorgesalgadomiranda@protonmail.com',
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $mockPort,
    'TURNSTILE_SECRET_KEY' => 'ts_test_secret',
];
$tsPayload = $contactPayload . '&cf-turnstile-response=test-token';

$newTsTmp = static function (): string {
    $d = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'jsm-ts-test-' . bin2hex(random_bytes(6));
    mkdir($d, 0700, true);
    register_shutdown_function('jsm_test_remove_tree', $d);
    return $d;
};

// Turnstile succeeds via cURL even with allow_url_fopen=0.
$tsOkServer = jsm_test_start_php_server([$tsMockScript], $root, ['TS_MOCK_MODE' => 'ok']);
$tsAppServer = jsm_test_start_php_server(['-d', 'allow_url_fopen=0', '-t', $root], $root, array_merge($baseTsEnv, [
    'TMPDIR' => $newTsTmp(),
    'TURNSTILE_VERIFY_URL' => 'http://127.0.0.1:' . $tsOkServer['port'] . '/siteverify',
]));
$ch = curl_init('http://127.0.0.1:' . $tsAppServer['port'] . '/api/contact.php');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Accept: application/json'],
    CURLOPT_POSTFIELDS => $tsPayload,
    CURLOPT_TIMEOUT => 10,
]);
$tsOkBody = (string) curl_exec($ch);
$tsOkStatus = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
jsm_test_stop_process($tsAppServer['process']);
jsm_test_stop_process($tsOkServer['process']);
check('turnstile cURL succeeds with allow_url_fopen=0', $tsOkStatus === 200, 'status=' . $tsOkStatus . ' body=' . substr($tsOkBody, 0, 200));

// Turnstile transport/500 failure answers 503 (never 403).
$ts500Server = jsm_test_start_php_server([$tsMockScript], $root, ['TS_MOCK_MODE' => '500']);
$ts500Res = jsm_test_post_contact($root, $newTsTmp(), array_merge($baseTsEnv, [
    'TURNSTILE_VERIFY_URL' => 'http://127.0.0.1:' . $ts500Server['port'] . '/siteverify',
]), $tsPayload);
jsm_test_stop_process($ts500Server['process']);
check('turnstile 500 returns 503', $ts500Res['status'] === 503, 'status=' . $ts500Res['status'] . ' body=' . substr($ts500Res['body'], 0, 200));

$tsDownRes = jsm_test_post_contact($root, $newTsTmp(), array_merge($baseTsEnv, [
    'TURNSTILE_VERIFY_URL' => 'http://127.0.0.1:1/siteverify',
]), $tsPayload);
check('turnstile unreachable returns 503', $tsDownRes['status'] === 503, 'status=' . $tsDownRes['status'] . ' body=' . substr($tsDownRes['body'], 0, 200));

// Turnstile explicit rejection {"success":false} still answers 403.
$tsRejServer = jsm_test_start_php_server([$tsMockScript], $root, ['TS_MOCK_MODE' => 'reject']);
$tsRejRes = jsm_test_post_contact($root, $newTsTmp(), array_merge($baseTsEnv, [
    'TURNSTILE_VERIFY_URL' => 'http://127.0.0.1:' . $tsRejServer['port'] . '/siteverify',
]), $tsPayload);
jsm_test_stop_process($tsRejServer['process']);
check('turnstile rejection returns 403', $tsRejRes['status'] === 403, 'status=' . $tsRejRes['status'] . ' body=' . substr($tsRejRes['body'], 0, 200));

// --- #91: $_SERVER-only env resolution for jsm_env and turnstile ---
putenv('JSM_ONLY_SERVER_TEST');
unset($_ENV['JSM_ONLY_SERVER_TEST']);
$_SERVER['JSM_ONLY_SERVER_TEST'] = '  from-server  ';
check('jsm_env falls back to $_SERVER', jsm_env('JSM_ONLY_SERVER_TEST') === 'from-server');
unset($_SERVER['JSM_ONLY_SERVER_TEST']);

require_once $root . '/api/lib/turnstile.php';
putenv('TURNSTILE_SECRET_KEY');
unset($_ENV['TURNSTILE_SECRET_KEY']);
$_SERVER['TURNSTILE_SECRET_KEY'] = 'ts_server_only_secret';
check('turnstile enforces when secret is only in $_SERVER', jsm_turnstile_should_enforce() === true);
unset($_SERVER['TURNSTILE_SECRET_KEY']);
check('turnstile does not enforce when secret absent everywhere', jsm_turnstile_should_enforce() === false);

// --- #92: single shared contact-proxy implementation ---
// jsm_is_local_request must never trust SERVER_NAME (client Host header).
check('is_local_request rejects spoofed SERVER_NAME localhost from remote peer',
    jsm_is_local_request(['REMOTE_ADDR' => '203.0.113.9', 'SERVER_NAME' => 'localhost']) === false);
check('is_local_request accepts loopback peer',
    jsm_is_local_request(['REMOTE_ADDR' => '127.0.0.1']) === true
    && jsm_is_local_request(['REMOTE_ADDR' => '::1']) === true);
check('is_local_request fails closed on missing/invalid peer',
    jsm_is_local_request([]) === false
    && jsm_is_local_request(['REMOTE_ADDR' => 'not-an-ip', 'SERVER_NAME' => '127.0.0.1']) === false);
check('is_local_request rejects private LAN peer',
    jsm_is_local_request(['REMOTE_ADDR' => '192.168.1.20']) === false);
// Ported from CapdesisWebLanding contract (#92): an IPv4-mapped IPv6 loopback
// peer must unmap to 127.0.0.1 so jsm_ip_in_cidr matches 127.0.0.0/8.
check('is_local_request accepts IPv4-mapped IPv6 loopback peer',
    jsm_is_local_request(['REMOTE_ADDR' => '::ffff:127.0.0.1']) === true);
check('resolve_client_ip trusts CF-Connecting-IP from IPv4-mapped IPv6 loopback peer',
    jsm_resolve_client_ip([
        'HTTP_CF_CONNECTING_IP' => '203.0.113.13',
        'REMOTE_ADDR' => '::ffff:127.0.0.1',
    ]) === '203.0.113.13');

// jsm_env_raw tri-state: unset is null, set-empty is '', whitespace-only
// in an earlier source must not shadow a real value in a later source.
putenv('JSM_RAW_TEST_92'); unset($_ENV['JSM_RAW_TEST_92'], $_SERVER['JSM_RAW_TEST_92']);
check('jsm_env_raw returns null when unset everywhere', jsm_env_raw('JSM_RAW_TEST_92') === null);
putenv('JSM_RAW_TEST_92='); $_ENV['JSM_RAW_TEST_92'] = '';
check('jsm_env_raw returns empty string when set empty', jsm_env_raw('JSM_RAW_TEST_92') === '');
putenv('JSM_RAW_TEST_92'); unset($_ENV['JSM_RAW_TEST_92'], $_SERVER['JSM_RAW_TEST_92']);
$_ENV['JSM_RAW_TEST_92'] = 'from-env-array';
check('jsm_env_raw falls back to $_ENV', jsm_env_raw('JSM_RAW_TEST_92') === 'from-env-array');
unset($_ENV['JSM_RAW_TEST_92']);
$_SERVER['JSM_RAW_TEST_92'] = 'from-server-array';
check('jsm_env_raw falls back to $_SERVER', jsm_env_raw('JSM_RAW_TEST_92') === 'from-server-array');
unset($_SERVER['JSM_RAW_TEST_92']);
putenv('JSM_RAW_TEST_92=   '); $_ENV['JSM_RAW_TEST_92'] = 'from-env';
check('jsm_env skips whitespace-only earlier source',
    jsm_env('JSM_RAW_TEST_92') === 'from-env', var_export(jsm_env('JSM_RAW_TEST_92'), true));
putenv('JSM_RAW_TEST_92'); unset($_ENV['JSM_RAW_TEST_92'], $_SERVER['JSM_RAW_TEST_92']);

// Loader: contact.php and this suite load through one canonical file,
// and the loader does not fatally redeclare functions already loaded.
$contactSrc92 = (string) file_get_contents($root . '/api/contact.php');
check('contact.php loads via single shared loader',
    str_contains($contactSrc92, "require __DIR__ . '/lib/contact-proxy.php';"));
check('loader lists every lib exactly once in order',
    (static function () use ($root): bool {
        $src = (string) file_get_contents($root . '/api/lib/contact-proxy.php');
        $need = ['bootstrap-env.php', 'ip-resolver.php', 'contact-validator.php', 'rate-limit.php', 'turnstile.php', 'resend-mail.php'];
        $pos = -1;
        foreach ($need as $f) {
            $needle = "'" . '/' . $f . "'";
            if (substr_count($src, $needle) !== 1) {
                return false;
            }
            $p = strpos($src, $needle);
            if ($p <= $pos) {
                return false;
            }
            $pos = $p;
        }
        return true;
    })());

// Resend retry/idempotency pure helpers (#92).
check('resend retry delay is bounded and honours Retry-After cap',
    jsm_resend_retry_delay_ms(1, [], 0) === 0
    && jsm_resend_retry_delay_ms(1, [], 250) === 250
    && jsm_resend_retry_delay_ms(2, [], 250) === 500
    && jsm_resend_retry_delay_ms(1, ['retry-after' => '60'], 250) === 2000
    && jsm_resend_retry_delay_ms(1, ['retry-after' => 'bogus'], 250) === 250);
check('resend idempotency keys are unique per send',
    jsm_resend_idempotency_key() !== jsm_resend_idempotency_key()
    && str_starts_with(jsm_resend_idempotency_key(), 'jsm-contact-'));

// --- #94: disposable email rejection ---
$dispRes = jsm_validate_contact_fields(array_merge($validBase, ['email' => 'bot@mailinator.com']));
check('validator rejects disposable domain', $dispRes === 'Disposable email domains are not allowed', var_export($dispRes, true));
$dispHttp = jsm_test_post_contact($root, $newTsTmp(), $env, http_build_query(array_merge($validBase, ['email' => 'bot@yopmail.com'])));
check('endpoint rejects disposable domain with 400', $dispHttp['status'] === 400, 'status=' . $dispHttp['status'] . ' body=' . substr($dispHttp['body'], 0, 200));

// --- #88: locale/source_page/subject validation + Resend hardening ---
check('validator rejects invalid locale', jsm_validate_contact_fields(array_merge($validBase, ['locale' => 'fr'])) === 'Invalid locale');
check('validator accepts en/es/empty locale',
    jsm_validate_contact_fields(array_merge($validBase, ['locale' => 'es'])) === true
    && jsm_validate_contact_fields(array_merge($validBase, ['locale' => 'en'])) === true
    && jsm_validate_contact_fields(array_merge($validBase, ['locale' => ''])) === true);
check('validator rejects CRLF source_page', jsm_validate_contact_fields(array_merge($validBase, ['source_page' => "/\r\nX-Injected: 1"])) === 'Invalid source_page');
check('validator rejects non-relative source_page', jsm_validate_contact_fields(array_merge($validBase, ['source_page' => 'https://evil.example'])) === 'Invalid source_page');
check('validator rejects oversized source_page', jsm_validate_contact_fields(array_merge($validBase, ['source_page' => '/' . str_repeat('a', 125)])) === 'Invalid source_page');
check('validator rejects CRLF subject', jsm_validate_contact_fields(array_merge($validBase, ['subject' => "Hi\r\nBcc: victim@example.com"])) === 'Invalid subject');
check('sanitize_header_text strips control chars and caps length',
    jsm_sanitize_header_text("Hello\r\n\tWorld!", 20) === 'Hello World!'
    && jsm_sanitize_header_text("Hello\r\n\tWorld\x00!", 11) === 'Hello World');

// Resend hardening mock: captures headers & body, supports mode=no_id and mode=retry_503.
$hardMockDir = sys_get_temp_dir() . '/jsm_resend_hard_' . bin2hex(random_bytes(4));
mkdir($hardMockDir, 0700, true);
$hardCapture = $hardMockDir . '/capture.json';
$hardCounter = $hardMockDir . '/count.txt';
$hardRouter = $hardMockDir . '/router.php';
jsm_test_track_cleanup_directory($hardMockDir);
jsm_test_track_cleanup_file($hardCapture);
jsm_test_track_cleanup_file($hardCapture . '.keys');
jsm_test_track_cleanup_file($hardCounter);
jsm_test_track_cleanup_file($hardRouter);
file_put_contents($hardRouter, <<<'PHP'
<?php
header('Content-Type: application/json');
$mode = getenv('HARD_MODE') ?: 'ok';
$capture = getenv('HARD_CAPTURE');
$counterFile = getenv('HARD_COUNTER');
$count = is_file($counterFile) ? (int) file_get_contents($counterFile) : 0;
$count++;
file_put_contents($counterFile, (string) $count);
$payload = [
    'method' => $_SERVER['REQUEST_METHOD'] ?? '',
    'user_agent' => $_SERVER['HTTP_USER_AGENT'] ?? '',
    'idempotency_key' => $_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? '',
    'body' => json_decode((string) file_get_contents('php://input'), true),
    'count' => $count,
];
file_put_contents($capture, json_encode($payload));
file_put_contents($capture . '.keys', ($_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? '') . "\n", FILE_APPEND);
if ($mode === 'no_id') {
    http_response_code(200);
    echo json_encode(['status' => 'queued']);
    return true;
}
if ($mode === 'retry_503' && $count === 1) {
    http_response_code(503);
    echo json_encode(['error' => 'temporary']);
    return true;
}
if ($mode === 'always_503') {
    http_response_code(503);
    echo json_encode(['error' => 'down']);
    return true;
}
if ($mode === 'retry_429' && $count === 1) {
    header('Retry-After: 1');
    http_response_code(429);
    echo json_encode(['error' => 'slow down']);
    return true;
}
http_response_code(200);
echo json_encode(['id' => 're_hardened_' . $count]);
return true;
PHP);

// 1) Verify User-Agent, text alternative body, and server-derived subject (ignores spoofed subject).
file_put_contents($hardCounter, '0');
$hardOkServer = jsm_test_start_php_server([$hardRouter], $hardMockDir, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'HARD_MODE' => 'ok',
    'HARD_CAPTURE' => $hardCapture,
    'HARD_COUNTER' => $hardCounter,
]);
$spoofHttp = jsm_test_post_contact($root, $newTsTmp(), array_merge($env, [
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $hardOkServer['port'],
]), http_build_query(array_merge($validBase, [
    'subject' => 'SPOOFED INVOICE',
    'source_page' => '/?lang=es',
    'locale' => 'es',
])));
jsm_test_stop_process($hardOkServer['process']);
$captured = is_file($hardCapture) ? json_decode((string) file_get_contents($hardCapture), true) : [];
check('endpoint succeeds with hardened resend mock', $spoofHttp['status'] === 200, 'status=' . $spoofHttp['status']);
check('resend sends User-Agent header', is_string($captured['user_agent'] ?? null) && str_contains($captured['user_agent'], 'jsm-contact-proxy'), var_export($captured['user_agent'] ?? null, true));
check('resend sends Idempotency-Key header (#92)', is_string($captured['idempotency_key'] ?? null) && str_starts_with($captured['idempotency_key'], 'jsm-contact-'), var_export($captured['idempotency_key'] ?? null, true));
check('resend sends non-empty plain-text body', is_string($captured['body']['text'] ?? null) && str_contains($captured['body']['text'], 'Jorge Salgado'));
check('endpoint derives subject server-side (blocks spoof)', ($captured['body']['subject'] ?? '') === 'New lead from jorgesalgadomiranda.com - architecture', var_export($captured['body']['subject'] ?? null, true));

// 2) 200 without id fails closed (ok=false -> HTTP 503).
file_put_contents($hardCounter, '0');
$hardNoIdServer = jsm_test_start_php_server([$hardRouter], $hardMockDir, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'HARD_MODE' => 'no_id',
    'HARD_CAPTURE' => $hardCapture,
    'HARD_COUNTER' => $hardCounter,
]);
$noIdHttp = jsm_test_post_contact($root, $newTsTmp(), array_merge($env, [
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $hardNoIdServer['port'],
]), http_build_query($validBase));
jsm_test_stop_process($hardNoIdServer['process']);
check('200 without resend id fails closed with 503', $noIdHttp['status'] === 503, 'status=' . $noIdHttp['status']);

// 3) Transient 503 retries and succeeds; the same Idempotency-Key is
// reused across attempts of one logical send (#92).
file_put_contents($hardCounter, '0');
@unlink($hardCapture . '.keys');
$hardRetryServer = jsm_test_start_php_server([$hardRouter], $hardMockDir, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'HARD_MODE' => 'retry_503',
    'HARD_CAPTURE' => $hardCapture,
    'HARD_COUNTER' => $hardCounter,
]);
$retryHttp = jsm_test_post_contact($root, $newTsTmp(), array_merge($env, [
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $hardRetryServer['port'],
]), http_build_query($validBase));
jsm_test_stop_process($hardRetryServer['process']);
$retryCount = is_file($hardCounter) ? (int) file_get_contents($hardCounter) : 0;
check('transient 503 retries and succeeds', $retryHttp['status'] === 200 && $retryCount === 2, 'status=' . $retryHttp['status'] . ' count=' . $retryCount);
$retryKeys = is_file($hardCapture . '.keys') ? array_values(array_filter(explode("\n", trim((string) file_get_contents($hardCapture . '.keys'))))) : [];
check('resend reuses one Idempotency-Key across retries (#92)',
    $retryCount === 2 && count($retryKeys) === 2 && $retryKeys[0] !== '' && $retryKeys[0] === $retryKeys[1],
    implode(',', $retryKeys));

// 4) Persistent 503 stops at the 3-attempt cap and fails closed (#92).
file_put_contents($hardCounter, '0');
@unlink($hardCapture . '.keys');
$hardDownServer = jsm_test_start_php_server([$hardRouter], $hardMockDir, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'HARD_MODE' => 'always_503',
    'HARD_CAPTURE' => $hardCapture,
    'HARD_COUNTER' => $hardCounter,
]);
$downHttp = jsm_test_post_contact($root, $newTsTmp(), array_merge($env, [
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $hardDownServer['port'],
    'RESEND_RETRY_BASE_DELAY_MS' => '0',
]), http_build_query($validBase));
jsm_test_stop_process($hardDownServer['process']);
$downCount = is_file($hardCounter) ? (int) file_get_contents($hardCounter) : 0;
$downKeys = is_file($hardCapture . '.keys') ? array_values(array_filter(explode("\n", trim((string) file_get_contents($hardCapture . '.keys'))))) : [];
check('persistent 503 stops at the 3-attempt cap with 503',
    $downHttp['status'] === 503 && $downCount === 3, 'status=' . $downHttp['status'] . ' count=' . $downCount);
check('persistent 503 reuses one Idempotency-Key across all attempts (#92)',
    count($downKeys) === 3 && $downKeys[0] !== '' && $downKeys[0] === $downKeys[1] && $downKeys[1] === $downKeys[2],
    implode(',', $downKeys));

// 5) 429 with Retry-After is retried and then succeeds (#92).
file_put_contents($hardCounter, '0');
@unlink($hardCapture . '.keys');
$hard429Server = jsm_test_start_php_server([$hardRouter], $hardMockDir, [
    'PATH' => getenv('PATH') ?: '/usr/bin',
    'HARD_MODE' => 'retry_429',
    'HARD_CAPTURE' => $hardCapture,
    'HARD_COUNTER' => $hardCounter,
]);
$http429 = jsm_test_post_contact($root, $newTsTmp(), array_merge($env, [
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $hard429Server['port'],
    'RESEND_RETRY_BASE_DELAY_MS' => '0',
]), http_build_query($validBase));
jsm_test_stop_process($hard429Server['process']);
$http429Count = is_file($hardCounter) ? (int) file_get_contents($hardCounter) : 0;
check('429 with Retry-After retries and succeeds (#92)',
    $http429['status'] === 200 && $http429Count === 2, 'status=' . $http429['status'] . ' count=' . $http429Count);

// --- #95: HTTP method contract (405/204) and rate-limit unit + 429 burst ---
// Run in a child PHP process so TMPDIR takes effect in sys_get_temp_dir().
$rlUnitDir = $newTsTmp();
$rlScript = 'define("JSM_CONTACT_PROXY", true); require ' . var_export($root . '/api/lib/rate-limit.php', true) . ';'
    . '$r = []; for ($i = 1; $i <= 6; $i++) { $r[] = jsm_contact_rate_limit_allow("198.51.100.77", 5, 3600); }'
    . 'echo json_encode($r);';
$rlProc = proc_open(
    [PHP_BINARY, '-r', $rlScript],
    [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
    $rlPipes,
    $root,
    array_merge($env, ['TMPDIR' => $rlUnitDir])
);
fclose($rlPipes[0]);
$rlOut = (string) stream_get_contents($rlPipes[1]);
$rlErr = (string) stream_get_contents($rlPipes[2]);
fclose($rlPipes[1]);
fclose($rlPipes[2]);
$rlCode = proc_close($rlProc);
$unitResults = json_decode($rlOut, true);
check('rate-limit unit allows 5 and denies 6th',
    $rlCode === 0 && $unitResults === [true, true, true, true, true, false],
    "code=$rlCode out=$rlOut err=$rlErr");

$http95Server = jsm_test_start_php_server(['-t', $root], $root, array_merge($env, [
    'TMPDIR' => $newTsTmp(),
    'RESEND_API_BASE' => 'http://127.0.0.1:' . $mockServer2['port'],
]));
$http95Url = 'http://127.0.0.1:' . $http95Server['port'] . '/api/contact.php';

$ch = curl_init($http95Url);
curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5]);
$getBody = (string) curl_exec($ch);
$getStatus = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
check('GET /api/contact.php returns 405', $getStatus === 405 && str_contains($getBody, 'Method not allowed'), "status=$getStatus body=$getBody");

$ch = curl_init($http95Url);
curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST => 'OPTIONS',
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 5,
    CURLOPT_HTTPHEADER => ['Origin: https://jorgesalgadomiranda.com'],
]);
curl_exec($ch);
$optStatus = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
unset($ch);
check('OPTIONS /api/contact.php from allowed origin returns 204', $optStatus === 204, "status=$optStatus");

$burstStatuses = [];
for ($i = 1; $i <= 6; $i++) {
    $ch = curl_init($http95Url);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_POSTFIELDS => http_build_query($validBase),
    ]);
    curl_exec($ch);
    $burstStatuses[] = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    unset($ch);
}
jsm_test_stop_process($http95Server['process']);
check('burst POST returns five 200s then 429',
    $burstStatuses === [200, 200, 200, 200, 200, 429],
    json_encode($burstStatuses));

jsm_test_cleanup();

echo $failures === 0 ? "\nAll contact API contract tests passed.\n" : "\n{$failures} failure(s).\n";
exit($failures === 0 ? 0 : 1);
