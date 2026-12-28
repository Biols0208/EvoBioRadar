#!/usr/bin/env python3
"""Zero-dependency CLI to inspect Crossref, OpenAlex, and Europe PMC OA enrichment for a DOI."""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

USER_AGENT = "EvoBioRadar/4.0 (scholarly-enrich-cli)"


def normalize_doi(raw: str) -> str:
    text = urllib.parse.unquote(raw.strip())
    text = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", text, flags=re.IGNORECASE)
    text = re.sub(r"^doi:\s*", "", text, flags=re.IGNORECASE).rstrip(".,;:)]}")
    if text.lower().startswith("10.1101/"):
        text = re.sub(r"v\d+$", "", text, flags=re.IGNORECASE)
    return text.lower()


def fetch_json(url: str, timeout: int = 20) -> dict[str, Any] | None:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Query Crossref, OpenAlex, and Europe PMC for a DOI.")
    parser.add_argument("doi", help="DOI string (e.g. 10.1093/molbev/msad123)")
    parser.add_argument("--mailto", default="", help="Optional polite-pool email for Crossref/OpenAlex")
    args = parser.parse_args(argv)

    doi = normalize_doi(args.doi)
    qmail = f"?mailto={urllib.parse.quote(args.mailto)}" if args.mailto else ""
    out: dict[str, Any] = {"doi": doi}

    cr = fetch_json(f"https://api.crossref.org/works/{urllib.parse.quote(doi)}{qmail}")
    if cr and isinstance(cr.get("message"), dict):
        msg = cr["message"]
        rel = msg.get("relation") or {}
        out["crossref"] = {
            "type": msg.get("type"),
            "journal": (msg.get("container-title") or [None])[0],
            "isPreprintOf": [r.get("id") for r in (rel.get("is-preprint-of") or []) if isinstance(r, dict)],
            "hasPreprint": [r.get("id") for r in (rel.get("has-preprint") or []) if isinstance(r, dict)],
        }

    oa = fetch_json(f"https://api.openalex.org/works/https://doi.org/{urllib.parse.quote(doi)}{qmail}")
    if oa:
        authorships = oa.get("authorships") or []
        picked = next((a for a in authorships if a.get("is_corresponding")), authorships[-1] if authorships else None)
        inst = ((picked or {}).get("institutions") or [None])[0] if isinstance(picked, dict) else None
        out["openalex"] = {
            "id": oa.get("id"),
            "citedByCount": oa.get("cited_by_count"),
            "referencedWorksCount": len(oa.get("referenced_works") or []),
            "institution": inst.get("display_name") if isinstance(inst, dict) else None,
            "ror": inst.get("ror") if isinstance(inst, dict) else None,
            "topics": [t.get("display_name") for t in (oa.get("topics") or [])[:5] if isinstance(t, dict)],
        }

    epmc_q = urllib.parse.quote(f'DOI:"{doi}"')
    epmc = fetch_json(
        f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?query={epmc_q}&format=json&resultType=core&pageSize=1"
    )
    hits = ((epmc or {}).get("resultList") or {}).get("result") or []
    if hits and isinstance(hits[0], dict):
        r = hits[0]
        out["europepmc"] = {
            "pmcid": r.get("pmcid"),
            "pmid": r.get("pmid"),
            "isOpenAccess": r.get("isOpenAccess"),
            "inEPMC": r.get("inEPMC"),
            "citedByCount": r.get("citedByCount"),
        }

    json.dump(out, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
