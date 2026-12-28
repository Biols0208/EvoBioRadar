"""Collect evolutionary biology papers from PubMed via NCBI E-utilities XML API.

Usage:
    python3 collectors/pubmed.py --dry-run
    INGEST_TOKEN=... python3 collectors/pubmed.py --days 7 --retmax 40
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import urllib.parse
import xml.etree.ElementTree as ET
from typing import Any

from common import http_get_text, normalize_doi, push_items

EUTILS_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"

DEFAULT_QUERY = (
    '("evolutionary biology"[All Fields] OR "comparative genomics"[All Fields] '
    'OR "whole-genome duplication"[All Fields] OR "sex determination"[All Fields] '
    'OR "sex chromosome"[All Fields] OR "transposable element"[All Fields] '
    'OR "cis-regulatory"[All Fields] OR "pangenome"[All Fields] '
    'OR "phylogenetic comparative"[All Fields] OR "cell type evolution"[All Fields])'
)


def _text(node: ET.Element | None) -> str:
    if node is None:
        return ""
    return " ".join("".join(node.itertext()).split())


def _parse_pubmed_date(article: ET.Element) -> str | None:
    # Prefer electronic publication date (ArticleDate) over print issue date.
    for ad in article.findall(".//ArticleDate"):
        y = _text(ad.find("Year"))
        m = _text(ad.find("Month"))
        d = _text(ad.find("Day"))
        if y.isdigit():
            mm = m.zfill(2) if m.isdigit() else "01"
            dd = d.zfill(2) if d.isdigit() else "01"
            return f"{y}-{mm}-{dd}"
    pub_date = article.find(".//Journal/JournalIssue/PubDate")
    if pub_date is not None:
        y = _text(pub_date.find("Year"))
        if y.isdigit():
            m = _text(pub_date.find("Month"))
            d = _text(pub_date.find("Day"))
            month_map = {
                "jan": "01", "feb": "02", "mar": "03", "apr": "04",
                "may": "05", "jun": "06", "jul": "07", "aug": "08",
                "sep": "09", "oct": "10", "nov": "11", "dec": "12",
            }
            mm = m.zfill(2) if m.isdigit() else month_map.get(m.lower()[:3], "01")
            dd = d.zfill(2) if d.isdigit() else "01"
            return f"{y}-{mm}-{dd}"
    return None


def collect_pubmed(query: str, days: int = 7, retmax: int = 40) -> list[dict[str, Any]]:
    api_key = os.environ.get("NCBI_API_KEY", "").strip()
    end = dt.date.today()
    start = end - dt.timedelta(days=max(1, days))

    search_params = {
        "db": "pubmed",
        "term": query,
        "retmode": "json",
        "retmax": str(max(1, min(retmax, 100))),
        "sort": "pub_date",
        "datetype": "edat",
        "mindate": start.strftime("%Y/%m/%d"),
        "maxdate": end.strftime("%Y/%m/%d"),
    }
    if api_key:
        search_params["api_key"] = api_key
    search_url = f"{EUTILS_BASE}/esearch.fcgi?{urllib.parse.urlencode(search_params)}"
    id_list = json.loads(http_get_text(search_url, accept="application/json")).get("esearchresult", {}).get("idlist", [])
    if not id_list:
        return []

    fetch_params = {
        "db": "pubmed",
        "id": ",".join(id_list),
        "retmode": "xml",
    }
    if api_key:
        fetch_params["api_key"] = api_key
    fetch_url = f"{EUTILS_BASE}/efetch.fcgi?{urllib.parse.urlencode(fetch_params)}"
    root = ET.fromstring(http_get_text(fetch_url, accept="application/xml"))

    items: list[dict[str, Any]] = []
    for pa in root.findall(".//PubmedArticle"):
        pmid = _text(pa.find(".//MedlineCitation/PMID"))
        title = _text(pa.find(".//Article/ArticleTitle"))
        if not title or not pmid:
            continue
        doi_raw = None
        for aid in pa.findall(".//PubmedData/ArticleIdList/ArticleId"):
            if aid.attrib.get("IdType") == "doi":
                doi_raw = _text(aid)
                break
        doi = normalize_doi(doi_raw)
        journal = _text(pa.find(".//Article/Journal/Title")) or _text(pa.find(".//Article/Journal/ISOAbbreviation"))
        abstract_parts = [_text(ab) for ab in pa.findall(".//Article/Abstract/AbstractText") if _text(ab)]
        abstract = " ".join(abstract_parts)
        authors = []
        for au in pa.findall(".//Article/AuthorList/Author")[:5]:
            last = _text(au.find("LastName"))
            fore = _text(au.find("ForeName"))
            if last:
                authors.append(f"{fore} {last}".strip())
        published_at = _parse_pubmed_date(pa)
        url = f"https://doi.org/{doi}" if doi else f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
        items.append(
            {
                "title": title,
                "url": url,
                "publishedAt": published_at,
                "author": ", ".join(authors) or None,
                "summary": abstract[:2000] if abstract else None,
                "raw": {
                    "pmid": pmid,
                    "doi": doi,
                    "journal": journal or None,
                    "abstract": abstract[:2000] if abstract else None,
                },
            }
        )
    return items


def main() -> None:
    ap = argparse.ArgumentParser(description="Push PubMed E-utilities results to EvoBioRadar.")
    ap.add_argument("--query", default=DEFAULT_QUERY, help="PubMed search query.")
    ap.add_argument("--days", type=int, default=7, help="Lookback window in days (edat).")
    ap.add_argument("--retmax", type=int, default=40, help="Max PMIDs to fetch (<=100).")
    ap.add_argument("--limit", type=int, default=None, help="Alias for --retmax (optional).")
    ap.add_argument("--api-base", default=None, help="Override EVOBIORADAR_API_URL.")
    ap.add_argument("--dry-run", action="store_true", help="Print discovered items without pushing.")
    args = ap.parse_args()
    retmax = args.limit if args.limit is not None else args.retmax
    retmax = max(1, min(100, retmax))
    items = collect_pubmed(args.query, days=args.days, retmax=retmax)
    push_items("external-pubmed", "PubMed · 自定义检索推送", items, api_base=args.api_base, dry_run=args.dry_run)


if __name__ == "__main__":
    main()
