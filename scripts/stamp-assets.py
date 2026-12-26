#!/usr/bin/env python3
"""Stamp every local CSS, JS, image and font reference of the deployed site.

The site sits behind Cloudflare and the Hostinger origin ignores the query
string, so the first copy fetched for a URL stays cached for its TTL
(.htaccess: 7 days for text/css and application/javascript). A reference with
no token, or with a token that does not change when the bytes change, keeps old
bytes in caches while the HTML already points at the new layout.

This script is the ONE place that stamps. Both deploy paths call it:

  .github/workflows/deploy.yml   step "Cache-bust asset URLs"
  scripts/deploy.sh              recovery path (docs/DEPLOY.md)

Every local .css, .js or .mjs reference gets ?v=<first 7 characters of the
release SHA>. Every local image or font gets ?v=<first 7 characters of the
SHA-256 of the file>, because those are cached for months (.htaccess: 180 days
and one year) and must get a new URL exactly when their bytes change.

Where references are looked for, in every deployed *.html page: href, src,
srcset and imagesrcset attributes; <meta content> that is exactly one URL
(og:image, twitter:image); url() inside <style>; and strings that are exactly one
own-origin or root-relative URL inside JSON-LD. Plus url() in every deployed
*.css file. Meta content and JSON-LD only take image and font URLs. Nothing is
listed by hand, so a new page or asset is covered the day it is added. What does
not change:

  - external and protocol-relative URLs (https://..., //cdn...), data: and
    javascript: URLs; absolute URLs to this site's own origin do count as local
  - references to anything else (other pages, documents)
  - HTML comments and the inside of any other <script> are left byte for byte
  - pages the deploy does not upload (docs/, tests/, scripts/, audits/,
    node_modules/, coverage/, .github/ and other dot directories except
    .well-known/), the same set the upload excludes
  - line endings and every byte outside an attribute value

An existing v= parameter is replaced, so stamping twice never stacks tokens;
other query parameters and the fragment are kept.

It fails closed: a bad SHA, an unreadable page, a root that is not a directory,
a tree with no stampable reference at all, or any reference that still lacks
its token after the write (re-read from disk) exits 1, and no page is written
when any page cannot be processed.

Usage:
  python3 scripts/stamp-assets.py --root DIR --sha <40-hex release SHA>

Stdlib only: the deploy runs on a bare GitHub-hosted runner.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import posixpath
import re
import sys
from collections.abc import Callable, Iterator
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

# Mirrors the upload excludes in deploy.yml: pages there are never served.
SKIP_DIRS = frozenset(
    {".git", ".github", "node_modules", "coverage", "docs", "tests", "scripts", "audits"}
)
KEEP_DOT_DIRS = frozenset({".well-known"})

CODE_SUFFIXES = (".css", ".js", ".mjs")
MEDIA_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".svg", ".avif", ".ico", ".woff2", ".woff")
STAMPED_SUFFIXES = CODE_SUFFIXES + MEDIA_SUFFIXES
CSS_URL_RE = re.compile(r"""url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"]+))\s*\)""", re.IGNORECASE)
OWN_ORIGINS = ("https://jorgesalgadomiranda.com/", "https://www.jorgesalgadomiranda.com/")
SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.\-]*:")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")

# One URL-bearing attribute inside a start tag: quoted either way, or bare.
# A bare value runs to the next space or ">" and may hold "=" (a stamped
# "a.js?v=0123456" is a bare value), the same rule html.parser applies.
# The lookbehind keeps data-src, xlink:href and similar names out.
ATTR_RE = re.compile(
    r"""(?P<name>(?<![\w:.\-])(?:href|src|srcset|imagesrcset|content))(?P<eq>\s*=\s*)"""
    r"""(?:"(?P<dq>[^"]*)"|'(?P<sq>[^']*)'|(?P<bare>(?!["'])[^\s>]+))""",
    re.IGNORECASE,
)
# One srcset candidate: the URL, then its descriptor or the separating comma.
SRCSET_RE = re.compile(r"(?P<lead>[\s,]*)(?P<url>\S*[^\s,])(?P<tail>,+|[^,]*)")
# One JSON string that is nothing but a URL.
JSON_STRING_RE = re.compile(r'"(?P<url>[^"\\\s]+)"')


class StampError(Exception):
    pass


def fail(message: str) -> int:
    print(f"stamp-assets: error: {message}", file=sys.stderr)
    return 1


def wants_token(url: str) -> bool:
    """True for a local reference to a css or js file."""
    if not url.startswith(OWN_ORIGINS):
        if url.startswith("//") or SCHEME_RE.match(url):
            return False
    path = url.split("#", 1)[0].split("?", 1)[0]
    return path.lower().endswith(STAMPED_SUFFIXES)


def is_media(url: str) -> bool:
    """True for a local reference to an image or font file."""
    return wants_token(url) and url.split("#", 1)[0].split("?", 1)[0].lower().endswith(MEDIA_SUFFIXES)


def split_params(query: str) -> list[str]:
    return [p for p in re.split(r"&(?:amp;)?", query) if p]


def is_version(param: str) -> bool:
    return param == "v" or param.startswith("v=")


def with_token(url: str, token: str) -> str:
    rest, hash_mark, fragment = url.partition("#")
    path, question, query = rest.partition("?")
    kept = [p for p in split_params(query) if not is_version(p)] if question else []
    return f"{path}?{'&'.join(kept + ['v=' + token])}{hash_mark}{fragment}"


def has_token(url: str, token: str) -> bool:
    query = url.split("#", 1)[0].partition("?")[2]
    return f"v={token}" in split_params(query)


class StartTags(HTMLParser):
    """Collects start tags and the <style> and JSON-LD bodies, with offsets.

    html.parser hands <script> and <style> bodies over as data and comments as
    comments, so only real tags show up here.
    """

    def __init__(self, text: str) -> None:
        super().__init__(convert_charrefs=True)
        self.starts = [0]
        for index, char in enumerate(text):
            if char == "\n":
                self.starts.append(index + 1)
        self.text = text
        self.tags: list[tuple[int, str, str, list[tuple[str, str | None]]]] = []
        self.blocks: list[tuple[int, str, str]] = []
        self.block: str | None = None
        self.feed(text)
        self.close()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        raw = self.get_starttag_text() or ""
        offset = self.locate(raw, f"the <{tag}> tag")
        self.tags.append((offset, tag, raw, attrs))
        if tag == "style":
            self.block = "css"
        elif tag == "script" and dict(attrs).get("type") == "application/ld+json":
            self.block = "jsonld"

    def handle_endtag(self, tag: str) -> None:
        self.block = None

    def handle_data(self, data: str) -> None:
        if self.block:
            self.blocks.append((self.locate(data, f"the {self.block} block"), self.block, data))

    def locate(self, raw: str, what: str) -> int:
        line, column = self.getpos()
        offset = self.starts[line - 1] + column
        if self.text[offset : offset + len(raw)] != raw:
            raise StampError(f"line {line}: could not locate {what} in the source")
        return offset


def token_for_url(url: str, fallback_token: str, root: Path, owner_file: Path) -> str:
    """Use content SHA-256[:7] for local images/fonts when present; release SHA[:7] otherwise."""
    path_str = url.split("#", 1)[0].split("?", 1)[0]
    if path_str.lower().endswith(CODE_SUFFIXES):
        return fallback_token
    if url.startswith(OWN_ORIGINS):
        rel = urlsplit(url).path.lstrip("/")
        candidate = (root / rel).resolve()
    elif path_str.startswith("/"):
        candidate = (root / path_str.lstrip("/")).resolve()
    else:
        rel_dir = owner_file.parent.relative_to(root).as_posix()
        joined = posixpath.normpath(posixpath.join(rel_dir, path_str))
        candidate = (root / joined).resolve()
    try:
        if candidate.is_relative_to(root.resolve()) and candidate.is_file():
            return hashlib.sha256(candidate.read_bytes()).hexdigest()[:7]
    except OSError:
        pass
    return fallback_token


Rewrite = Callable[[str], str]


def rewrite_attribute(tag: str, name: str, value: str, rewrite: Rewrite) -> str:
    """Apply `rewrite` to each URL the attribute holds that must be stamped."""
    name = name.lower()
    if name in ("href", "src"):
        return rewrite(value) if wants_token(value) else value
    if name in ("srcset", "imagesrcset"):

        def candidate(match: re.Match[str]) -> str:
            url = match.group("url")
            return match.group("lead") + (rewrite(url) if wants_token(url) else url) + match.group("tail")

        return SRCSET_RE.sub(candidate, value)
    # content="..." is a URL only on <meta>, and only when it is nothing else.
    if name == "content" and tag == "meta" and not any(c.isspace() for c in value) and is_media(value):
        return rewrite(value)
    return value


def rewrite_css(text: str, rewrite: Rewrite) -> str:
    def replace(match: re.Match[str]) -> str:
        for idx, quote in ((1, '"'), (2, "'"), (3, "")):
            value = match.group(idx)
            if value is not None:
                break
        else:
            return match.group(0)
        if not wants_token(value):
            return match.group(0)
        return f"url({quote}{rewrite(value)}{quote})"

    return CSS_URL_RE.sub(replace, text)


def rewrite_jsonld(text: str, rewrite: Rewrite) -> str:
    def replace(match: re.Match[str]) -> str:
        url = match.group("url")
        if not (url.startswith(OWN_ORIGINS) or url.startswith("/")) or not is_media(url):
            return match.group(0)
        return f'"{rewrite(url)}"'

    return JSON_STRING_RE.sub(replace, text)


BLOCK_REWRITERS = {"css": rewrite_css, "jsonld": rewrite_jsonld}


def stamper(token: str, root: Path, owner_file: Path, seen: list[str]) -> Rewrite:
    def rewrite(url: str) -> str:
        seen.append(url)
        return with_token(url, token_for_url(url, token, root, owner_file))

    return rewrite


def stamp_text(text: str, token: str, root: Path, owner_file: Path) -> tuple[str, int]:
    edits: list[tuple[int, int, str]] = []
    seen: list[str] = []
    rewrite = stamper(token, root, owner_file, seen)
    page = StartTags(text)

    for offset, tag, raw, _attrs in page.tags:

        def attribute(match: re.Match[str]) -> str:
            for group, quote in (("dq", '"'), ("sq", "'"), ("bare", "")):
                value = match.group(group)
                if value is not None:
                    break
            else:
                return match.group(0)
            new_value = rewrite_attribute(tag, match.group("name"), value, rewrite)
            if new_value == value:
                return match.group(0)
            return f"{match.group('name')}{match.group('eq')}{quote}{new_value}{quote}"

        new_raw = ATTR_RE.sub(attribute, raw)
        if new_raw != raw:
            edits.append((offset, len(raw), new_raw))

    for offset, kind, data in page.blocks:
        new_data = BLOCK_REWRITERS[kind](data, rewrite)
        if new_data != data:
            edits.append((offset, len(data), new_data))

    for offset, length, new in sorted(edits, reverse=True):
        text = text[:offset] + new + text[offset + length :]
    return text, len(seen)


def stamp_css_text(text: str, token: str, root: Path, css_file: Path) -> tuple[str, int]:
    seen: list[str] = []
    return rewrite_css(text, stamper(token, root, css_file, seen)), len(seen)


def page_references(text: str) -> Iterator[tuple[int, str, str]]:
    """(offset, where, url) for every reference of a page that must be stamped."""
    page = StartTags(text)
    found: list[str] = []

    def collect(url: str) -> str:
        found.append(url)
        return url

    for offset, tag, _raw, attrs in page.tags:
        for name, value in attrs:
            if value:
                found.clear()
                rewrite_attribute(tag, name, value, collect)
                yield from ((offset, name, url) for url in found)
    for offset, kind, data in page.blocks:
        found.clear()
        BLOCK_REWRITERS[kind](data, collect)
        yield from ((offset, kind, url) for url in found)


def unstamped_references(text: str, token: str, root: Path, owner_file: Path) -> list[str]:
    """Local references of a page that do not carry the expected token."""
    problems: list[str] = []
    for offset, where, url in page_references(text):
        if not has_token(url, token_for_url(url, token, root, owner_file)):
            line = text.count("\n", 0, offset) + 1
            problems.append(f"line {line}: {where}={url!r}")
    return problems


def unstamped_stylesheet_urls(text: str, token: str, root: Path, css_file: Path) -> list[str]:
    problems: list[str] = []

    def check(url: str) -> str:
        if not has_token(url, token_for_url(url, token, root, css_file)):
            problems.append(f"url({url!r})")
        return url

    rewrite_css(text, check)
    return problems


def deployed_stylesheets(root: Path) -> list[Path]:
    sheets: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in SKIP_DIRS and (not d.startswith(".") or d in KEEP_DOT_DIRS)
        )
        for name in sorted(filenames):
            if name.lower().endswith(".css"):
                sheets.append(Path(dirpath) / name)
    return sheets


def deployed_pages(root: Path) -> list[Path]:
    pages: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in SKIP_DIRS and (not d.startswith(".") or d in KEEP_DOT_DIRS)
        )
        for name in sorted(filenames):
            if name.lower().endswith(".html"):
                pages.append(Path(dirpath) / name)
    return pages


def read_page(path: Path, root: Path) -> str:
    try:
        return path.read_bytes().decode("utf-8")
    except UnicodeDecodeError as error:
        raise StampError(f"{path.relative_to(root)}: not valid UTF-8 ({error.reason})") from error


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--root", required=True, type=Path, help="tree that holds the pages to stamp")
    parser.add_argument("--sha", required=True, help="release SHA, 40 lowercase hex characters")
    args = parser.parse_args(argv)

    sha = args.sha.strip().lower()
    if not SHA_RE.match(sha):
        return fail("--sha must be the exact 40-character commit SHA of the release.")
    token = sha[:7]
    root: Path = args.root
    if not root.is_dir():
        return fail(f"--root {root} is not a directory.")

    planned: list[tuple[Path, str, int]] = []
    planned_css: list[tuple[Path, str, int]] = []
    try:
        for page in deployed_pages(root):
            text = read_page(page, root)
            stamped, count = stamp_text(text, token, root=root, owner_file=page)
            if count:
                planned.append((page, stamped, count))
        for sheet in deployed_stylesheets(root):
            text = read_page(sheet, root)
            stamped, count = stamp_css_text(text, token, root=root, css_file=sheet)
            if count:
                planned_css.append((sheet, stamped, count))
    except StampError as error:
        return fail(str(error))

    total = sum(count for _page, _text, count in planned)
    total_css = sum(count for _sheet, _text, count in planned_css)
    if total == 0:
        return fail(f"no local css or js reference found under {root}; refusing to report a stamp that stamped nothing.")

    for page, stamped, _count in planned:
        page.write_bytes(stamped.encode("utf-8"))
    for sheet, stamped, _count in planned_css:
        sheet.write_bytes(stamped.encode("utf-8"))

    # Verify what is on disk now, not what was meant to be written.
    problems: list[str] = []
    try:
        for page in deployed_pages(root):
            for problem in unstamped_references(read_page(page, root), token, root=root, owner_file=page):
                problems.append(f"{page.relative_to(root)}: {problem}")
        for sheet in deployed_stylesheets(root):
            for problem in unstamped_stylesheet_urls(read_page(sheet, root), token, root=root, css_file=sheet):
                problems.append(f"{sheet.relative_to(root)}: {problem}")
    except StampError as error:
        return fail(str(error))
    if problems:
        return fail("references still without expected ?v= token after the stamp:\n  " + "\n  ".join(problems))

    print(f"stamp-assets: v={token} stamped {total} reference(s) in {len(planned)} page(s) and {total_css} url(s) in {len(planned_css)} stylesheet(s) under {root}")
    for page, _stamped, count in planned:
        print(f"  {page.relative_to(root)}: {count}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
