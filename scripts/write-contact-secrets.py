#!/usr/bin/env python3
"""Write api/secrets.php from RESEND_* environment variables at deploy time."""

from __future__ import annotations

import os
import pathlib


def php_single_quoted(value: str) -> str:
    """Render a PHP single-quoted string literal.

    In PHP single-quoted strings only \\' and \\\\ are escape sequences, so
    backslashes must be escaped first, then single quotes. Everything else
    (including $) is literal.
    """
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def render_php_array(secrets: dict[str, str]) -> str:
    """Serialize secrets as a valid PHP array literal (#86).

    pprint.pformat emitted Python dict syntax ({'K': 'v'}), which is a PHP
    parse error that took /api/contact.php down with HTTP 500 on deploy.
    """
    lines = ["["]
    for key in sorted(secrets):
        lines.append(
            f"    {php_single_quoted(key)} => {php_single_quoted(secrets[key])},"
        )
    lines.append("]")
    return "\n".join(lines)


def main() -> None:
    secrets: dict[str, str] = {}
    for key in (
        "RESEND_API_KEY",
        "RESEND_FROM",
        "RESEND_TO",
        "RESEND_REPLY_TO",
        "TURNSTILE_SECRET_KEY",
    ):
        val = os.environ.get(key, "").strip()
        if val:
            secrets[key] = val

    if "RESEND_FROM" not in secrets and secrets.get("RESEND_API_KEY"):
        secrets["RESEND_FROM"] = (
            "Jorge Salgado Miranda <noreply@jorgesalgadomiranda.com>"
        )
    if "RESEND_TO" not in secrets:
        secrets["RESEND_TO"] = "jorgesalgadomiranda@protonmail.com"

    body = (
        "<?php\n// Generated at deploy — do not commit.\nreturn "
        + render_php_array(secrets)
        + ";\n"
    )
    pathlib.Path("api/secrets.php").write_text(body)
    print("Wrote api/secrets.php with keys:", ", ".join(sorted(secrets)))


if __name__ == "__main__":
    main()
