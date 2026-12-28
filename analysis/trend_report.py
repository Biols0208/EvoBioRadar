#!/usr/bin/env python3
"""Zero-dependency Markdown trend monthly report exporter for EvoBioRadar V3.0.

Fetches /api/v1/trends and /api/v1/trends/network and renders a structured
Markdown report summarizing surging/emerging directions, single-lab spike
warnings, topic co-occurrence pairs, and cross-taxon method diffusion.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import urllib.error
import urllib.request
from typing import Any

STATUS_LABELS = {
    "surging": "快速增长",
    "emerging": "潜在新兴",
    "growing": "持续增长",
    "single_lab_spike": "单一团队集中",
    "stable": "相对稳定",
    "cooling": "热度回落",
    "low_base": "样本积累中",
}


def fetch_json(url: str, timeout: int = 20) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "EvoBioRadar-TrendReport/3.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def render_markdown(trends: dict[str, Any], network: dict[str, Any], base_url: str) -> str:
    today = dt.date.today().isoformat()
    items: list[dict[str, Any]] = list(trends.get("items") or [])
    edges: list[dict[str, Any]] = list(network.get("edges") or [])
    methods: list[dict[str, Any]] = list(network.get("methodDiffusion") or [])
    updated_at = trends.get("updatedAt") or "未知"

    name_by_slug = {n["slug"]: n["name"] for n in (network.get("nodes") or []) if "slug" in n and "name" in n}
    for it in items:
        name_by_slug.setdefault(it["slug"], it["name"])

    lines: list[str] = [
        f"# EvoBioRadar 科研趋势月报（{today}）",
        "",
        f"- 数据来源：`{base_url}`",
        f"- 最近重算时间：`{updated_at}`",
        f"- 追踪主题总数：{len(items)}",
        "",
        "## 一、核心增长与新兴方向",
        "",
        "| 研究方向 | 状态 | 7d / 30d | 历史月均 | 倍数 | G_adj | Burst | 独立团队 | 类群数 |",
        "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]

    for it in items[:25]:
        label = STATUS_LABELS.get(it.get("status", ""), it.get("status", ""))
        src = "（新发现）" if it.get("source") == "discovered" else ""
        lines.append(
            f"| {it.get('name', it.get('slug'))}{src} | {label} | "
            f"{it.get('count7d', 0)} / {it.get('count30d', 0)} | "
            f"{float(it.get('monthlyBaseline', 0)):.1f} | "
            f"{float(it.get('growthFold', 1)):.2f}x | "
            f"{float(it.get('growthGAdj', 0)):+.2f} | "
            f"{float(it.get('burstScore', 0)):.2f} | "
            f"{it.get('independentTeams30d', 0)} | "
            f"{it.get('taxonSpread30d', 0)} |"
        )

    surging = [i for i in items if i.get("status") in {"surging", "emerging", "growing"}]
    spikes = [i for i in items if i.get("status") == "single_lab_spike"]
    cooling = [i for i in items if i.get("status") == "cooling"]

    lines.extend(["", "## 二、重点信号解读", ""])
    if surging:
        lines.append("### 跨团队增长方向")
        for it in surging[:8]:
            taxa = "、".join(it.get("taxa30d") or []) or "通用"
            lines.append(
                f"- **{it.get('name')}**（{STATUS_LABELS.get(it['status'], it['status'])}）："
                f"近 30 天 {it.get('count30d', 0)} 篇，独立团队 {it.get('independentTeams30d', 0)} 个，"
                f"G_adj = {float(it.get('growthGAdj', 0)):+.2f}，覆盖类群：{taxa}。"
            )
    else:
        lines.append("- 暂无达到跨团队增长阈值的研究方向。")

    if spikes:
        lines.extend(["", "### 单一团队集中发表提醒（降权观察）"])
        for it in spikes[:6]:
            lines.append(
                f"- **{it.get('name')}**：近 30 天 {it.get('count30d', 0)} 篇，但仅来自 {it.get('independentTeams30d', 0)} 个独立团队，暂不计入主流热点。"
            )

    if cooling:
        lines.extend(["", "### 热度回落方向"])
        for it in cooling[:6]:
            lines.append(
                f"- **{it.get('name')}**：前 90 天累计 {it.get('countPrev90', 0)} 篇，近 30 天 {it.get('count30d', 0)} 篇，G_adj = {float(it.get('growthGAdj', 0)):+.2f}。"
            )

    lines.extend(["", "## 三、研究主题共现网络（Top 15）", ""])
    if edges:
        for e in edges[:15]:
            a = name_by_slug.get(e.get("topicA", ""), e.get("topicA", ""))
            b = name_by_slug.get(e.get("topicB", ""), e.get("topicB", ""))
            taxa = "、".join(e.get("sharedTaxa") or [])
            taxa_note = f"（共同类群：{taxa}）" if taxa else ""
            lines.append(f"- {a} ↔ {b}：90d 共现 {e.get('weight90d', 0)} 次 / 30d {e.get('weight30d', 0)} 次{taxa_note}")
    else:
        lines.append("- 暂无共现记录。")

    lines.extend(["", "## 四、生信方法跨类群扩散", ""])
    if methods:
        for m in methods[:12]:
            taxa = "、".join(m.get("taxa") or []) or "待积累"
            ver = f" {m['latestVersion']}" if m.get("latestVersion") else ""
            lines.append(f"- **{m.get('name')}{ver}**：覆盖 {m.get('taxonCount', 0)} 个类群（{taxa}），提及 {m.get('mentionCount', 0)} 次。")
    else:
        lines.append("- 暂无跨类群方法扩散记录。")

    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export EvoBioRadar V3.0 Markdown trend monthly report.")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000", help="EvoBioRadar base URL (default: http://127.0.0.1:3000)")
    parser.add_argument("--limit", type=int, default=60, help="Maximum number of trend topics to fetch")
    parser.add_argument("--out", default="", help="Optional output Markdown file path; defaults to stdout")
    parser.add_argument("--timeout", type=int, default=20, help="HTTP request timeout in seconds")
    args = parser.parse_args(argv)

    base = args.base_url.rstrip("/")
    try:
        trends = fetch_json(f"{base}/api/v1/trends?limit={args.limit}", timeout=args.timeout)
        network = fetch_json(f"{base}/api/v1/trends/network?limitNodes=18&limitEdges=36", timeout=args.timeout)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        print(f"Error fetching trend data from {base}: {exc}", file=sys.stderr)
        return 1

    md = render_markdown(trends, network, base)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(md)
        print(f"Wrote trend report to {args.out}")
    else:
        sys.stdout.write(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
