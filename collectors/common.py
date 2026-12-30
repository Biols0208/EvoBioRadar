"""Shared helpers for EvoBioRadar external Python collectors (stdlib only)."""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

USER_AGENT = "EvoBioRadarCollector/1.0"
MAX_BATCH_SIZE = 50

_DOI_RE = re.compile(r"\b(10\.\d{4,9}/[^\s\"'<>#?,;)\]]+)", re.IGNORECASE)


def normalize_doi(raw: Any) -> str | None:
    """Normalize a DOI string and strip bioRxiv/medRxiv version suffixes."""
    if not isinstance(raw, str):
        return None
    text = urllib.parse.unquote(raw.strip())
    text = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", text, flags=re.IGNORECASE)
    text = re.sub(r"^doi:\s*", "", text, flags=re.IGNORECASE)
    text = text.rstrip(".,;:)]}")
    m = _DOI_RE.search(text)
    if not m:
        return None
    doi = m.group(1).lower()
    if doi.startswith("10.1101/"):
        doi = re.sub(r"v\d+$", "", doi)
    return doi


def http_get_text(url: str, timeout: int = 30, accept: str = "*/*") -> str:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, "Accept": accept},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.read().decode(charset, errors="replace")


def push_items(
    source_id: str,
    source_name: str,
    items: list[dict[str, Any]],
    *,
    api_base: str | None = None,
    token: str | None = None,
    dry_run: bool = False,
    batch_delay: float = 0.0,
    max_retries: int = 6,
) -> int:
    """Push normalized items to EvoBioRadar POST /api/ingest/items in batches of 50.
    When items is empty (non-dry-run), sends an empty-batch heartbeat so source health updates to ok."""
    if dry_run:
        print(f"[{source_id}] DRY RUN: {len(items)} items ready.")
        for item in items[:5]:
            print(f"  - {item.get('title')} ({item.get('publishedAt')}) -> {item.get('url')}")
        return len(items)

    base = (api_base or os.environ.get("EVOBIORADAR_API_URL") or "http://localhost:3000").rstrip("/")
    ingest_token = token or os.environ.get("INGEST_TOKEN", "")
    if len(ingest_token) < 16:
        raise SystemExit("INGEST_TOKEN must be set (at least 16 characters).")

    endpoint = f"{base}/api/ingest/items"
    batches = [items[i : i + MAX_BATCH_SIZE] for i in range(0, len(items), MAX_BATCH_SIZE)] if items else [[]]
    total_batches = len(batches)
    created_total = 0
    for batch_idx, batch in enumerate(batches, start=1):
        if batch_idx > 1 and batch_delay > 0:
            time.sleep(batch_delay)
        payload = json.dumps(
            {"sourceId": source_id, "sourceName": source_name, "items": batch},
            ensure_ascii=False,
        ).encode("utf-8")
        for attempt in range(max_retries + 1):
            req = urllib.request.Request(
                endpoint,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {ingest_token}",
                    "User-Agent": USER_AGENT,
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    batch_created = int(data.get("created", 0))
                    created_total += batch_created
                    if total_batches > 1:
                        print(
                            f"[{source_id}] Batch {batch_idx}/{total_batches} pushed "
                            f"({len(batch)} items, created=+{batch_created}, total={created_total}).",
                            flush=True,
                        )
                    break
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="replace")
                if exc.code == 429 and attempt < max_retries:
                    raw_retry = exc.headers.get("Retry-After") if exc.headers else None
                    try:
                        parsed_wait = float(raw_retry) if raw_retry is not None else 60.0
                    except ValueError:
                        parsed_wait = 60.0
                    wait = min(max(parsed_wait, 5.0), 180.0) + 2.0
                    print(
                        f"[{source_id}] Rate limited (429) on batch {batch_idx}/{total_batches}; "
                        f"waiting {wait:.0f}s before retry {attempt + 1}/{max_retries} "
                        f"(tip: set INGEST_RATE_LIMIT=60 in .env & recreate api for faster bulk backfill)...",
                        flush=True,
                    )
                    time.sleep(wait)
                    continue
                if exc.code in (502, 503, 504) and attempt < max_retries:
                    wait = float(min(30, 3 * (2 ** attempt)))
                    print(
                        f"[{source_id}] Temporary HTTP {exc.code} on batch {batch_idx}/{total_batches}; "
                        f"retrying in {wait:.0f}s ({attempt + 1}/{max_retries})...",
                        flush=True,
                    )
                    time.sleep(wait)
                    continue
                raise SystemExit(f"[{source_id}] Push failed ({exc.code}): {body}") from exc
            except (urllib.error.URLError, TimeoutError) as exc:
                if attempt < max_retries:
                    wait = float(min(30, 3 * (2 ** attempt)))
                    print(
                        f"[{source_id}] Transient error ({exc}) on batch {batch_idx}/{total_batches}; "
                        f"retrying in {wait:.0f}s ({attempt + 1}/{max_retries})...",
                        flush=True,
                    )
                    time.sleep(wait)
                    continue
                raise SystemExit(f"[{source_id}] Push failed: {exc}") from exc
    if not items:
        print(f"[{source_id}] Heartbeat pushed (0 items).")
    else:
        print(f"[{source_id}] Pushed {len(items)} items, created={created_total}.")
    return created_total
