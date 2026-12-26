#!/usr/bin/env bash
# Contract for the .htaccess rules that hide the leftovers of an old, badly
# nested deploy: https://jorgesalgadomiranda.com/public_html/ (a full April copy
# of the site) and /default.php (Hostinger's placeholder page).
#
# It serves the real .htaccess from an Apache container with AllowOverride All.
# The document root holds a nested public_html/ copy that has its own .htaccess
# with the rewrite engine on, which is what would silently drop a parent
# mod_rewrite rule. Those URLs must answer 404 with the site's 404 page, and the
# site itself must keep answering 200.
#
# Production runs LiteSpeed; this test exercises Apache.
#
# Usage: bash scripts/stale-copy-htaccess-test.sh [path/to/.htaccess]
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
htaccess="${1:-$root/.htaccess}"
image="${PHP_APACHE_IMAGE:-php:8.5.12-apache@sha256:e25ab14ef2cfec3bab9dd66c6cf871691146f428fbd72241b1a2c38fcacf92f5}"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/stale-copy.XXXXXXXX")
chmod 755 "$work"
container="stale-copy-$(basename "$work" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9-')"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

site="$work/docroot"
mkdir -p "$site/assets" "$site/public_html/assets"
cp "$htaccess" "$site/.htaccess"
cp "$root/404.html" "$site/404.html"
echo 'current site' > "$site/index.html"
echo 'body{}' > "$site/assets/styles.css"
echo 'not the old copy' > "$site/public_html_notes.txt"
echo 'old copy' > "$site/public_html/index.html"
echo 'old image' > "$site/public_html/assets/x.png"
printf 'RewriteEngine On\nRewriteRule ^never-requested$ - [L]\n' > "$site/public_html/.htaccess"
echo '<?php echo "placeholder";' > "$site/default.php"
chmod -R a+rX "$site"

docker run --detach --name "$container" \
  --label com.capdesis.ephemeral=ci \
  --log-driver=none \
  -v "$site:/var/www/html:ro" \
  "$image" \
  sh -c "a2enmod -q rewrite headers expires >/dev/null && sed -ri 's/AllowOverride None/AllowOverride All/g' /etc/apache2/apache2.conf && exec apache2-foreground" >/dev/null

# The client runs inside the container (php streams), so the runner needs no
# curl and no published port. X-Forwarded-Proto stands in for the edge, so the
# HTTPS redirect of the same file stays quiet.
docker exec -i "$container" php -- <<'PHP'
<?php
function get(string $path): array {
    $context = stream_context_create(['http' => [
        'ignore_errors' => true,
        'follow_location' => 0,
        'timeout' => 10,
        'header' => "X-Forwarded-Proto: https\r\n",
    ]]);
    $stream = @fopen('http://127.0.0.1' . $path, 'r', false, $context);
    if ($stream === false) {
        return [0, ''];
    }
    $head = stream_get_meta_data($stream)['wrapper_data'][0] ?? '';
    $status = preg_match('#^HTTP/\S+ (\d{3})#', $head, $m) ? (int) $m[1] : 0;
    return [$status, (string) stream_get_contents($stream)];
}
for ($i = 0; $i < 30 && get('/index.html')[0] === 0; $i++) {
    usleep(500000);
}
$notFound = file_get_contents('/var/www/html/404.html');
$fail = [];
foreach (['/', '/index.html', '/assets/styles.css', '/public_html_notes.txt'] as $path) {
    [$status] = get($path);
    if ($status !== 200) { $fail[] = "$path answered $status, want 200"; }
}
$hidden = ['/public_html', '/public_html/', '/public_html/index.html', '/public_html/assets/x.png', '/default.php', '/default.php?v=1'];
foreach ($hidden as $path) {
    [$status, $body] = get($path);
    if ($status !== 404) { $fail[] = "$path answered $status, want 404"; }
    elseif ($body !== $notFound) { $fail[] = "$path did not serve the site's 404 page"; }
}
if ($fail !== []) {
    fwrite(STDERR, "STALE-COPY-FAIL: " . implode('; ', $fail) . "\n");
    exit(1);
}
echo 'STALE-COPY-PASS site=200 hidden=404 (' . count($hidden) . " URLs)\n";
PHP
