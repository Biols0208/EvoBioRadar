// Shared pure helpers for EvoBioRadar focal PI work bookmark IDs and zero-token Markdown export.
import type { FocalLabDetail, LabWorkItem } from "./types.ts";

export function makePiWorkBookmarkId(w: { id?: string | null; doi?: string | null; title?: string | null }): string {
  const raw = (w.doi || w.id || w.title || "item")
    .replace(/^https?:\/\/(?:dx\.)?(?:doi\.org|openalex\.org)\//i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 88);
  return `pi-work:${raw || "item"}`;
}

function formatWorkMdLine(w: LabWorkItem, idx: number): string {
  const title = w.titleZh && w.titleZh !== w.title ? `${w.titleZh} / *${w.title}*` : w.title;
  const date = w.publishedDate || (w.year ? String(w.year) : "n.d.");
  const meta = [date, w.journal, `被引 ${w.citedByCount}`].filter(Boolean).join(" · ");
  const link = w.doi ? `https://doi.org/${w.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")}` : w.url;
  const lines = [`${idx + 1}. **${title}** (${meta})${link ? ` — [链接](${link})` : ""}`];
  if (w.note) lines.push(`   > 批注：${w.note}`);
  if (w.abstractSnippet) lines.push(`   - 摘要节选：${w.abstractSnippet}`);
  return lines.join("\n");
}

export function buildPiTrajectoryMarkdown(lab: FocalLabDetail): string {
  const header = [
    `# ${lab.piName} · ${lab.labName}`,
    "",
    `- **机构**：${lab.institution}${lab.country ? `（${lab.country}）` : ""}`,
    `- **指标**：论文 ${lab.worksCount} 篇 · 总被引 ${lab.citedByCount} · h-index ${lab.hIndex ?? "—"}`,
    lab.openalexAuthorId ? `- **OpenAlex**：https://openalex.org/${lab.openalexAuthorId}` : null,
    lab.orcid ? `- **ORCID**：https://orcid.org/${lab.orcid}` : null,
    lab.focusAreas.length > 0 ? `- **研究方向**：${lab.focusAreas.join(" / ")}` : null,
    lab.keyTools.length > 0 ? `- **代表工具**：${lab.keyTools.join(" / ")}` : null,
    lab.relevanceToMe ? `- **与我研究关联**：${lab.relevanceToMe}` : null,
    "",
  ].filter((x): x is string => x !== null);

  const sections: string[] = [...header];

  if (lab.topicEvolution.length > 0) {
    sections.push("## 研究主题演进脉络", "");
    for (const era of lab.topicEvolution) {
      sections.push(`### ${era.label} (${era.yearRange} · ${era.worksCount} 篇)`);
      if (era.topTopics.length > 0) sections.push(`- 主攻主题：${era.topTopics.join("、")}`);
      if (era.highlightWork) {
        const hw = era.highlightWork;
        const hwTitle = hw.titleZh && hw.titleZh !== hw.title ? `${hw.titleZh} / ${hw.title}` : hw.title;
        sections.push(`- 阶段代表作：${hwTitle}（被引 ${hw.citedByCount}）`);
      }
      sections.push("");
    }
  }

  if (lab.foundationalWorks.length > 0) {
    sections.push("## 奠基与高被引代表作", "");
    lab.foundationalWorks.forEach((w: LabWorkItem, i: number) => sections.push(formatWorkMdLine(w, i)));
    sections.push("");
  }

  if (lab.recentWorks.length > 0) {
    sections.push("## 近期最新研究", "");
    lab.recentWorks.forEach((w: LabWorkItem, i: number) => sections.push(formatWorkMdLine(w, i)));
    sections.push("");
  }

  if (lab.localArticles.length > 0) {
    sections.push("## 本站已收录相关论文", "");
    for (const a of lab.localArticles) {
      const dt = a.publishedAt ? a.publishedAt.slice(0, 10) : "n.d.";
      sections.push(`- ${a.title} (${dt}${a.journal ? ` · ${a.journal}` : ""}) — /items/${a.articleId}`);
    }
    sections.push("");
  }

  return `${sections.join("\n").trim()}\n`;
}

/** Extract a clean corresponding (last) author name from a multi-author string for quick "+ 关注该 PI" prefill. */
export function extractCorrespondingAuthorName(authorString: string | null | undefined): string | null {
  if (!authorString || !authorString.trim()) return null;
  const cleaned = authorString
    .replace(/\bet\s+al\.?/gi, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .trim();
  const parts = cleaned
    .split(/[;；,，、]|\s+and\s+/i)
    .map((s) => s.replace(/[*†‡§\d]+$/g, "").replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 3 && s.length <= 64 && !/consortium|group|team|collaboration|project|committee/i.test(s));
  if (parts.length === 0) return null;
  return parts[parts.length - 1]!;
}
