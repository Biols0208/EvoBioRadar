#!/usr/bin/env python3
"""Download EvoBioRadar V4.0 labeled feedback as SelectBench-compatible Gold JSONL."""
from __future__ import annotations

import argparse
import os
import sys
import urllib.error
import urllib.request


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export EvoBioRadar labeled feedback to SelectBench Gold JSONL.")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000", help="EvoBioRadar base URL")
    parser.add_argument("--out", default=".data/evobio-gold.jsonl", help="Output JSONL file path")
    parser.add_argument("--timeout", type=int, default=20, help="HTTP timeout in seconds")
    args = parser.parse_args(argv)

    url = f"{args.base_url.rstrip('/')}/api/v1/calibration/gold.jsonl"
    req = urllib.request.Request(url, headers={"Accept": "application/x-ndjson", "User-Agent": "EvoBioRadar-GoldExport/4.0"})
    try:
        with urllib.request.urlopen(req, timeout=args.timeout) as resp:
            content = resp.read().decode("utf-8")
    except (urllib.error.URLError, TimeoutError) as exc:
        print(f"Error fetching gold JSONL from {url}: {exc}", file=sys.stderr)
        return 1

    out_dir = os.path.dirname(args.out)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        fh.write(content)

    count = sum(1 for line in content.splitlines() if line.strip())
    print(f"Exported {count} labeled cases to {args.out}")
    print(f"Next step: node --env-file=.env scripts/eval-selection.ts --gold {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
