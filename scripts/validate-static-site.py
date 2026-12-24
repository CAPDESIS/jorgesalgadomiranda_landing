#!/usr/bin/env python3
from __future__ import annotations

from html.parser import HTMLParser
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET


ROOT = Path(os.environ.get("JSM_SITE_ROOT", Path(__file__).resolve().parents[1])).resolve()
GIT_ROOT = Path(os.environ.get("JSM_GIT_ROOT", ROOT)).resolve()
DOMAIN = "https://jorgesalgadomiranda.com/"
REQUIRED_FILES = [
    "index.html",
    "404.html",
    "robots.txt",
    "sitemap.xml",
    ".htaccess",
    "assets/styles.css",
    "assets/i18n.js",
    "legal/privacy.html",
    "legal/terms.html",
    "cv/Jorge_Salgado_Miranda_CV_EN.html",
    "cv/Jorge_Salgado_Miranda_CV_ES.html",
]


class PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.tags: list[tuple[str, dict[str, str]]] = []
        self._in_title = False
        self.title_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {name.lower(): value or "" for name, value in attrs}
        self.tags.append((tag.lower(), attr_map))
        if tag.lower() == "title":
            self._in_title = True

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title_parts.append(data.strip())

    @property
    def title(self) -> str:
        return " ".join(part for part in self.title_parts if part).strip()

    def first(self, tag: str, **attrs: str) -> dict[str, str] | None:
        for item_tag, item_attrs in self.tags:
            if item_tag != tag:
                continue
            if all(item_attrs.get(key) == value for key, value in attrs.items()):
                return item_attrs
        return None

    def all(self, tag: str, **attrs: str) -> list[dict[str, str]]:
        matches: list[dict[str, str]] = []
        for item_tag, item_attrs in self.tags:
            if item_tag != tag:
                continue
            if all(item_attrs.get(key) == value for key, value in attrs.items()):
                matches.append(item_attrs)
        return matches


def fail(message: str) -> None:
    print(f"ERROR: {message}", file=sys.stderr)
    sys.exit(1)


def parse_html(relative_path: str) -> PageParser:
    path = ROOT / relative_path
    parser = PageParser()
    parser.feed(path.read_text(encoding="utf-8"))
    return parser


for required in REQUIRED_FILES:
    if not (ROOT / required).is_file():
        fail(f"Missing required static artifact: {required}")

index = parse_html("index.html")
html = index.first("html")
if not html or html.get("lang") not in {"es", "es-MX"}:
    fail("index.html must declare a Spanish default html lang.")

if "Jorge Salgado Miranda" not in index.title:
    fail("index.html title must identify Jorge Salgado Miranda.")

description = index.first("meta", name="description")
if not description or len(description.get("content", "")) < 80:
    fail("index.html needs a substantive meta description.")

canonical = index.first("link", rel="canonical")
if not canonical or canonical.get("href") != DOMAIN:
    fail("index.html canonical URL must point to the production root.")

alternate_tags = index.all("link", rel="alternate")
alternate_map = {tag.get("hreflang"): tag.get("href") for tag in alternate_tags if tag.get("hreflang")}
if not {"es-MX", "x-default"}.issubset(alternate_map):
    fail("index.html must expose es-MX and x-default hreflang links.")
for lang, href in alternate_map.items():
    if href != canonical.get("href"):
        fail(
            f"index.html hreflang={lang!r} ({href!r}) contradicts canonical "
            f"({canonical.get('href')!r}); serve a distinct static page with its own canonical (#102)."
        )

og_image = index.first("meta", property="og:image")
if not og_image or not og_image.get("content", "").startswith(DOMAIN):
    fail("index.html must expose an absolute production og:image.")

robots_meta = index.first("meta", name="robots")
if not robots_meta or "index" not in robots_meta.get("content", ""):
    fail("index.html must explicitly allow indexing.")

index_source = (ROOT / "index.html").read_text(encoding="utf-8")
if "web3forms" in index_source.lower() or "YOUR_WEB3FORMS" in index_source:
    fail("index.html must not reference Web3Forms; contact posts to /api/contact.php.")
if "/api/contact.php" not in index_source:
    fail("index.html must post contact to /api/contact.php.")

for asset in ("assets/styles.css", "assets/i18n.js"):
    if asset not in (ROOT / "index.html").read_text(encoding="utf-8"):
        fail(f"index.html must reference {asset}.")

if "new URLSearchParams(window.location.search).get('lang')" not in index_source:
    fail("index.html must honor ?lang=es/en so hreflang alternates are deterministic.")

i18n_source = (ROOT / "assets/i18n.js").read_text(encoding="utf-8")
if "window.__I18N__ = I18N" not in i18n_source:
    fail("assets/i18n.js must expose the frozen I18N dictionary.")
try:
    en_source, rest = i18n_source.split("  es: {", 1)
except ValueError:
    fail("assets/i18n.js must contain an ES dictionary.")
en_keys = set(re.findall(r'^    "([^"]+)":', en_source, flags=re.MULTILINE))
es_keys = set(re.findall(r'^    "([^"]+)":', rest, flags=re.MULTILINE))
if not en_keys or not es_keys:
    fail("assets/i18n.js must contain EN and ES i18n keys.")
if en_keys != es_keys:
    missing_es = sorted(en_keys - es_keys)
    missing_en = sorted(es_keys - en_keys)
    fail(
        "assets/i18n.js i18n parity failed; "
        f"missing ES keys={missing_es[:5]}, missing EN keys={missing_en[:5]}"
    )

robots = (ROOT / "robots.txt").read_text(encoding="utf-8")
if f"Sitemap: {DOMAIN}sitemap.xml" not in robots:
    fail("robots.txt must point to the production sitemap.")

sitemap = (ROOT / "sitemap.xml").read_text(encoding="utf-8")
if DOMAIN not in sitemap or not re.search(r"<loc>https://jorgesalgadomiranda\.com/[^<]*</loc>", sitemap):
    fail("sitemap.xml must list production URLs.")

sm_ns = {
    "sm": "http://www.sitemaps.org/schemas/sitemap/0.9",
    "xhtml": "http://www.w3.org/1999/xhtml",
}
def git_history(*args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(GIT_ROOT), *args], capture_output=True, text=True, check=False
    )
    if result.returncode or not result.stdout.strip():
        fail("Git history unavailable. Fetch full history to check sitemap.xml lastmod (#104).")
    return result.stdout.strip()


# Linked worktrees can share a shallow boundary on an unrelated branch.
if git_history("rev-parse", "--is-shallow-repository") == "true":
    boundaries = Path(git_history("rev-parse", "--path-format=absolute", "--git-path", "shallow"))
    roots = set(git_history("rev-list", "--max-parents=0", "HEAD").splitlines())
    if roots.intersection(boundaries.read_text(encoding="ascii").splitlines()):
        fail("Git history is shallow for HEAD. Fetch full history to check sitemap.xml lastmod (#104).")

sm_root = ET.fromstring(sitemap)
for url_el in sm_root.findall("sm:url", sm_ns):
    loc = (url_el.findtext("sm:loc", default="", namespaces=sm_ns) or "").strip()
    lastmod = (url_el.findtext("sm:lastmod", default="", namespaces=sm_ns) or "").strip()
    for alt in url_el.findall("xhtml:link", sm_ns):
        alt_href = alt.get("href", "")
        if alt_href != loc:
            fail(
                f"sitemap.xml alternate hreflang={alt.get('hreflang')!r} ({alt_href!r}) "
                f"does not match canonical <loc> {loc!r} (#102)."
            )
    if loc.startswith(DOMAIN):
        rel = loc[len(DOMAIN):] or "index.html"
        if not (ROOT / rel).is_file():
            fail(f"sitemap.xml references missing file {rel!r}.")
        git_date = git_history("log", "-1", "--format=%cs", "--", rel)
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", lastmod) or lastmod < git_date:
            fail(
                f"sitemap.xml lastmod for {rel} is {lastmod!r}, older than last git commit {git_date} (#104)."
            )

for page in [
    "404.html",
    "legal/privacy.html",
    "legal/terms.html",
    "legal/cookies.html",
    "cv/Jorge_Salgado_Miranda_CV_EN.html",
    "cv/Jorge_Salgado_Miranda_CV_ES.html",
]:
    parsed = parse_html(page)
    if not parsed.first("html"):
        fail(f"{page} must contain an html root.")
    if not parsed.title:
        fail(f"{page} must contain a title.")

hex_token = re.compile(r"--[a-z0-9-]+:\s*#[0-9a-fA-F]{3,8}\b")
for aux_page in ["404.html", "legal/privacy.html", "legal/terms.html", "legal/cookies.html"]:
    aux_source = (ROOT / aux_page).read_text(encoding="utf-8")
    if not re.search(r'href="/assets/styles\.css(?:\?[^"]*)?"', aux_source):
        fail(f"{aux_page} must link the site stylesheet at /assets/styles.css.")
    if hex_token.search(aux_source.split("<body", 1)[0]):
        fail(f"{aux_page} must not declare loose hex palette tokens in the document head.")
    if "data-surface=\"aux\"" not in aux_source:
        fail(f"{aux_page} must declare data-surface=aux so site tokens apply.")

for cv_page in [
    "cv/Jorge_Salgado_Miranda_CV_EN.html",
    "cv/Jorge_Salgado_Miranda_CV_ES.html",
]:
    source = (ROOT / cv_page).read_text(encoding="utf-8")
    if re.search(r"<a\b[^>]*>\s*<button\b", source, flags=re.IGNORECASE):
        fail(f"{cv_page} must not nest a button inside a link.")
    parsed = parse_html(cv_page)
    alternates = {
        tag.get("hreflang"): tag.get("href")
        for tag in parsed.all("link", rel="alternate")
    }
    if alternates.get("es-MX") != f"{DOMAIN}cv/Jorge_Salgado_Miranda_CV_ES.html":
        fail(f"{cv_page} must link the es-MX CV alternate.")
    if alternates.get("en") != f"{DOMAIN}cv/Jorge_Salgado_Miranda_CV_EN.html":
        fail(f"{cv_page} must link the en CV alternate.")
    if alternates.get("x-default") != f"{DOMAIN}cv/Jorge_Salgado_Miranda_CV_EN.html":
        fail(f"{cv_page} must link the x-default CV alternate.")

# HTML hygiene (#116): reject concatenated quoted attributes outside script/style
# and require explicit type attributes on every <button> in index.html & cv/*.html.
_SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_TAG_RE = re.compile(r"<[a-zA-Z][a-zA-Z0-9:-]*(?:\s+(?:\"[^\"]*\"|'[^']*'|[^\"'>])*|(?:\"[^\"]*\"|'[^']*'|[^\"'>]))*>")
_CONCAT_ATTR_RE = re.compile(r'=\s*(?:"[^"]*"|\'[^\']*\')[a-zA-Z_:]')

for html_page in [
    "index.html",
    "404.html",
    "legal/privacy.html",
    "legal/terms.html",
    "legal/cookies.html",
    "cv/Jorge_Salgado_Miranda_CV_EN.html",
    "cv/Jorge_Salgado_Miranda_CV_ES.html",
]:
    raw_html = (ROOT / html_page).read_text(encoding="utf-8")
    cleaned = _SCRIPT_STYLE_RE.sub("", _COMMENT_RE.sub("", raw_html))
    for match in _TAG_RE.finditer(cleaned):
        tag_text = match.group(0)
        if _CONCAT_ATTR_RE.search(tag_text):
            fail(f"{html_page} has concatenated HTML attributes without whitespace: {tag_text[:100]}")

for button_page in [
    "index.html",
    "cv/Jorge_Salgado_Miranda_CV_EN.html",
    "cv/Jorge_Salgado_Miranda_CV_ES.html",
]:
    parsed = parse_html(button_page)
    for btn in parsed.all("button"):
        btn_type = btn.get("type", "").lower()
        if btn_type not in {"button", "submit", "reset"}:
            fail(f"{button_page} contains a <button> without a valid explicit type attribute: {btn}")

# Social metadata parity (#122): every HTML page must declare full OG/Twitter
# tags, 404.html must not emit a self-referencing canonical, and index.html
# must match its Spanish og:locale.
REQUIRED_OG = ("og:type", "og:url", "og:title", "og:description", "og:locale", "og:image")
REQUIRED_TWITTER = ("twitter:card", "twitter:title", "twitter:description", "twitter:image")
for social_page in [
    "index.html",
    "404.html",
    "legal/privacy.html",
    "legal/terms.html",
    "legal/cookies.html",
    "cv/Jorge_Salgado_Miranda_CV_EN.html",
    "cv/Jorge_Salgado_Miranda_CV_ES.html",
]:
    parsed = parse_html(social_page)
    for prop in REQUIRED_OG:
        tag = parsed.first("meta", property=prop)
        if not tag or not tag.get("content", "").strip():
            fail(f"{social_page} is missing required meta property={prop}.")
    for name in REQUIRED_TWITTER:
        tag = parsed.first("meta", name=name)
        if not tag or not tag.get("content", "").strip():
            fail(f"{social_page} is missing required meta name={name}.")

parsed_404 = parse_html("404.html")
if parsed_404.first("link", rel="canonical"):
    fail("404.html must not declare a self-referencing canonical link.")
robots_404 = parsed_404.first("meta", name="robots")
if not robots_404 or "noindex" not in robots_404.get("content", ""):
    fail("404.html must declare robots=noindex.")

parsed_index = parse_html("index.html")
if parsed_index.first("meta", property="og:locale").get("content") != "es_MX":
    fail("index.html og:locale must be es_MX.")
for tag_kind, attr, key in [
    ("meta", "property", "og:title"),
    ("meta", "property", "og:description"),
    ("meta", "name", "twitter:title"),
    ("meta", "name", "twitter:description"),
]:
    value = parsed_index.first(tag_kind, **{attr: key}).get("content", "")
    for english_marker in ("Software Architect", "Audits & Consulting", "Senior Software", "CEO of Capdesis"):
        if english_marker in value:
            fail(f"index.html {key} mixes English copy ({english_marker!r}) with og:locale=es_MX: {value!r}")

print("Static site validation OK")
