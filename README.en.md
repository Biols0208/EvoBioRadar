<div align="center">

# EvoBioRadar

**Personal Research Intelligence Platform for Evolutionary Biology & Bioinformatics**

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-176b75?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Node.js-24-176b75?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24">
  <img src="https://img.shields.io/badge/PostgreSQL-17-176b75?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 17">
  <img src="https://img.shields.io/badge/Docker-Compose-176b75?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
  <a href="https://github.com/KKKKhazix/AIHOT"><img src="https://img.shields.io/badge/based%20on-AIHOT-202a30?style=flat-square" alt="Based on AIHOT"></a>
</p>

<p>
  <a href="README.md">简体中文</a> · <b>English</b>
</p>

<p>
  <img src="docs/assets/evobioradar-overview.png" alt="EvoBioRadar Workflow & Feature Overview" width="100%">
</p>

</div>

---

## Overview

**EvoBioRadar** is a self-hosted research radar tailored for evolutionary biology, comparative genomics, and bioinformatics. It helps researchers answer five daily questions:

1. Which newly published papers are genuinely worth reading in depth?
2. Which research topics are gaining momentum across independent teams?
3. Which studies propose transferable hypotheses, caveats, or experimental designs?
4. Which newly released bioinformatics tools and public datasets deserve attention?
5. Which findings from distant taxa or disciplines can inspire your own projects?

> **Acknowledgements & Attribution**  
> EvoBioRadar is built upon the excellent open-source framework **[AIHOT](https://github.com/KKKKhazix/AIHOT)** by 数字生命卡兹克 (MIT License). All credit for the core multi-source ingestion engine, editorial pipeline, event clustering, daily/weekly/monthly briefing generation, budget guards, MCP/Agent endpoints, and web UI architecture goes to AIHOT.  
> Original [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) files are preserved, and the AIHOT name/logo have been replaced in accordance with the upstream notice.

## Key Scholarly Extensions

- **Decoupled Dual Scoring & Personal Profile**: Separates scientific value scoring from personal research relevance (`config/personal_interests.json`) with cross-disciplinary bridge recommendations.
- **48+ Built-in Journals & Deep Historical Backfill**: Covers 38 Europe PMC ISSN journals, 10 flagship RSS journals, and bioRxiv/arXiv preprints. Supports adding custom journals with cursor-paginated 3-year backfill (up to 500 papers/year, zero LLM tokens) plus domain-keyword historical backfill across earlier years (e.g., 2015–2025).
- **Preprint-to-Published Version Tracking & Graph Enrichment**: Distinguishes preprint/online/indexed dates and enriches papers via Europe PMC, Crossref, and OpenAlex.
- **Research Trends & 10-Year Baselines**: Combines local 1M/6M/1Y/2Y windows with 10-year OpenAlex topic baselines and co-occurrence networks.
- **Focal PI & Lab Trajectories**: Tracks key researchers by name, ORCID, or OpenAlex ID with bilingual titles, foundational papers, and recent feeds.
- **Software & Dataset Watchlists**: Tracks GitHub Releases (with auto-translated descriptions & release highlights), monthly deduplicated multi-account GitHub Star syncing, and NCBI Datasets / Figshare resources.
- **Zero-Token Hot News & IMAP Alerts**: Filters curated RSS/blogs plus read-only IMAP newsletters (including forwarded Google Scholar alerts) using keywords without consuming LLM tokens.
- **Local-First Bookmarks, Projects, Notes & Clips**: PostgreSQL + `.data/` JSON/Markdown persistence for saved papers, grants/projects, reading notes, WeChat article snapshots, AI chat logs, and multi-label clip classification (including `paper_reading`), plus an iOS Shortcut builder (`scripts/build-ios-shortcut.py`).
- **Token Cost Controls & Console (`/console`)**: Four-layer token-saving defaults (skip prefilter for core journals, skip summaries for low-score items, zero-token backfills, on-demand 10-field paper insights) with real-time per-step monitoring.
- **WeChat Daily Briefing**: Scheduled morning digest via Enterprise WeChat Webhook, ServerChan, or PushPlus.

## Quick Start

```bash
git clone https://github.com/Biols0208/EvoBioRadar.git
cd EvoBioRadar
node scripts/init-env.ts --llm-key <your-api-key>
# Or without Node.js: cp .env.example .env and fill:
#   SESSION_SECRET, IMG_PROXY_SIGN_SECRET (openssl rand -hex 32), POSTGRES_PASSWORD,
#   COLLECT_ENABLED=true, MODEL_CALLS_ENABLED=true, LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, INGEST_TOKEN (16+ chars)
# Optional mirror overrides: NODE_IMAGE, PYTHON_IMAGE, POSTGRES_IMAGE, CADDY_IMAGE
# Note: Dockerfile defaults to Tsinghua APT mirror & npmmirror; outside China build with:
#   --build-arg APT_MIRROR="" --build-arg NPM_REGISTRY="https://registry.npmjs.org"

# Standard stack
docker compose up -d --build

# 24/7 server / Mac mini stack (adds log rotation + scheduled Python collector)
docker compose -f docker-compose.yml -f docker-compose.macmini.yml up -d --build --remove-orphans
```

Open `http://localhost:3000`. Note: the UI and built-in prompts are primarily in **Chinese**.

## Adapting to Your Own Research Field

See **[`docs/SETUP-AND-CUSTOMIZE-GUIDE.md`](docs/SETUP-AND-CUSTOMIZE-GUIDE.md)** (Chinese) for the 6-file customization checklist, optional public literature seed import, privacy check & packaging commands (`scripts/export-share-bundle.sh`), and a copy-paste prompt template for Codex / Claude Code / Cursor / Antigravity.

## License

Licensed under the [MIT License](LICENSE). Built on [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT). See [NOTICE](NOTICE) for third-party notices.
