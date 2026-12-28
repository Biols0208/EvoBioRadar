"""Collect conference, workshop and course notices from EvolDir (evoldir.net).

Usage:
    python3 collectors/evoldir.py --dry-run
    INGEST_TOKEN=... python3 collectors/evoldir.py
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import re
import urllib.parse
from html.parser import HTMLParser
from typing import Any

from common import http_get_text, push_items

EVOLDIR_PAGES = [
    ("Conferences", "https://evoldir.net/django/templates/evoldir/conferences.html"),
    ("Workshops & Courses", "https://evoldir.net/django/templates/evoldir/workshops.html"),
]

# Skip routine recruitment ads unless they announce a scientific event or training.
_JOB_NOISE_RE = re.compile(
    r"\b(phd\s+(?:position|studentship|opportunity)|postdoc(?:toral)?\s+(?:position|fellowship)|"
    r"faculty\s+position|assistant\s+professor|technician\s+position|job\s+opening|m\.?sc\.?\s+position)\b",
    re.IGNORECASE,
)


class _LinkExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: list[tuple[str, str]] = []
        self._href: str | None = None
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() == "a":
            href = dict(attrs).get("href")
            if href:
                self._href = href
                self._buf = []

    def handle_data(self, data: str) -> None:
        if self._href is not None:
            self._buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "a" and self._href is not None:
            text = re.sub(r"\s+", " ", html.unescape("".join(self._buf))).strip()
            if text:
                self.links.append((self._href, text))
            self._href = None
            self._buf = []


def collect_evoldir(limit_per_page: int = 25) -> list[dict[str, Any]]:
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    seen: set[str] = set()
    items: list[dict[str, Any]] = []

    for section, page_url in EVOLDIR_PAGES:
        raw_html = http_get_text(page_url, accept="text/html,application/xhtml+xml")
        parser = _LinkExtractor()
        parser.feed(raw_html)
        added = 0
        for href, text in parser.links:
            if len(text) < 12 or _JOB_NOISE_RE.search(text):
                continue
            full_url = urllib.parse.urljoin(page_url, href)
            if not full_url.startswith(("http://", "https://")) or full_url in seen:
                continue
            # Ignore site navigation links pointing back to top-level templates.
            parsed = urllib.parse.urlparse(full_url)
            if parsed.netloc.endswith("evoldir.net") and parsed.path.endswith(
                ("subscribe.html", "instructions.html", "conferences.html", "workshops.html", "index.html")
            ):
                continue
            seen.add(full_url)
            items.append(
                {
                    "title": f"[EvolDir · {section}] {text}"[:240],
                    "url": full_url,
                    "publishedAt": now_iso,
                    "author": "EvolDir",
                    "raw": {
                        "channel": "evoldir",
                        "section": section,
                    },
                }
            )
            added += 1
            if added >= limit_per_page:
                break
    return items


def main() -> None:
    ap = argparse.ArgumentParser(description="Push EvolDir conferences & workshops to EvoBioRadar.")
    ap.add_argument("--dry-run", action="store_true", help="Print discovered items without pushing.")
    ap.add_argument("--limit", type=int, default=25, help="Max items per EvolDir page.")
    ap.add_argument("--api-base", default=None, help="Override EVOBIORADAR_API_URL.")
    args = ap.parse_args()
    items = collect_evoldir(limit_per_page=max(1, args.limit))
    push_items("external-evoldir", "EvolDir · 进化生物学社区", items, api_base=args.api_base, dry_run=args.dry_run)


if __name__ == "__main__":
    main()
