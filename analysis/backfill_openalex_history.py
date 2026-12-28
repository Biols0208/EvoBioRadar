#!/usr/bin/env python3
"""Zero-dependency CLI to inspect/export 10-year OpenAlex baselines for EvoBioRadar topics and focal labs."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

USER_AGENT = "EvoBioRadar-HistoryBackfill/5.0"


def fetch_json(url: str, timeout: int = 20) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_topic_baseline(query: str, years: int, mailto: str = "") -> dict[str, int]:
    end_year = dt.date.today().year
    start_year = end_year - years + 1
    params = {
        "search": query,
        "filter": f"publication_year:{start_year}-{end_year}",
        "group_by": "publication_year",
    }
    if mailto:
        params["mailto"] = mailto
    url = f"https://api.openalex.org/works?{urllib.parse.urlencode(params)}"
    data = fetch_json(url)
    out: dict[str, int] = {}
    for g in data.get("group_by") or []:
        key = str(g.get("key") or "")
        if key.isdigit() and len(key) == 4:
            out[key] = int(g.get("count") or 0)
    return dict(sorted(out.items()))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export 10-year OpenAlex topic baselines as JSON.")
    parser.add_argument("--config", default="config/research_topics.json", help="Path to research_topics.json")
    parser.add_argument("--years", type=int, default=10, help="Number of historical years (default: 10)")
    parser.add_argument("--limit", type=int, default=25, help="Max topics to query")
    parser.add_argument("--mailto", default=os.environ.get("SCHOLARLY_MAILTO", ""), help="Optional polite-pool email")
    parser.add_argument("--out", default="", help="Optional JSON output file; defaults to stdout")
    args = parser.parse_args(argv)

    with open(args.config, "r", encoding="utf-8") as fh:
        cfg = json.load(fh)

    results: dict[str, Any] = {}
    for topic in list(cfg.get("topics") or [])[: args.limit]:
        slug = topic["slug"]
        query = topic.get("openalexQuery")
        if not query:
            continue
        try:
            yearly = fetch_topic_baseline(query, args.years, args.mailto)
            results[slug] = {"name": topic["name"], "query": query, "yearlyCounts": yearly, "total": sum(yearly.values())}
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"[{slug}] OpenAlex query failed: {exc}", file=sys.stderr)

    text = json.dumps(results, ensure_ascii=False, indent=2) + "\n"
    if args.out:
        out_dir = os.path.dirname(args.out)
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(f"Wrote {len(results)} topic baselines to {args.out}")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
