// Pure 5-stage deduplicated view builder for 10-field ResearchInsights.
// Zero React, zero Node dependencies: safe for both web UI and standalone unit tests.
import type { ResearchInsights } from "./types.ts";

export interface InsightStageItem {
  num: string;
  title: string;
  badge: string;
  cls: string;
  accentCls: string;
  badgeCls: string;
  primaryLabel: string;
  primaryText: string;
  secondaryLabel: string | null;
  secondaryText: string | null;
}

function normalizeInsightKey(text: string): string {
  return text.toLowerCase().replace(/[\s，。；：、！？,.!?;:()（）「」『』"'“”‘’\-_/]+/g, "");
}

export function cleanAbstractBoilerplate(text: string, abstractOnly: boolean): string {
  if (!abstractOnly) return text.trim();
  const stripped = text
    .trim()
    .replace(
      /^(?:注[：:]\s*)?(?:仅?基于摘要(?:内容)?(?:进行)?初步判断|本判断仅基于摘要|仅依据摘要)[，,。；;：:\s]*(?:(?:具体)?(?:实验)?对照(?:[、与和]?(?:统计|方法|局限|样本)(?:细节|信息)?)*[均都]?需(?:核查|结合)(?:全文|原文)[。；;，,\s]*)?/,
      "",
    )
    .replace(/^(?:具体)?(?:实验)?对照(?:[、与和]?(?:统计|方法|局限|样本)(?:细节|信息)?)*[均都]?需(?:核查|结合)(?:全文|原文)[。；;，,\s]*$/, "")
    .trim();
  return stripped || "实验对照、统计检验与因果细节需结合原文核查。";
}

export function buildInsightStages(insights: ResearchInsights): InsightStageItem[] {
  const isAbstractOnly = Boolean(insights.abstractOnly);
  const defs: Array<{
    num: string;
    title: string;
    badge: string;
    cls: string;
    accentCls: string;
    badgeCls: string;
    primaryLabel: string;
    primaryRaw: string;
    secondaryLabel: string;
    secondaryRaw: string;
  }> = [
    {
      num: "01",
      title: "问题与背景",
      badge: "问题",
      cls: "border-sky-500/30 bg-sky-500/[0.04]",
      accentCls: "text-sky-700 dark:text-sky-300",
      badgeCls: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
      primaryLabel: "核心科学问题",
      primaryRaw: insights.coreQuestion ?? "",
      secondaryLabel: "理论背景",
      secondaryRaw: insights.theoryBackground ?? "",
    },
    {
      num: "02",
      title: "假说与设计",
      badge: "设计",
      cls: "border-indigo-500/30 bg-indigo-500/[0.04]",
      accentCls: "text-indigo-700 dark:text-indigo-300",
      badgeCls: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
      primaryLabel: "关键假设",
      primaryRaw: insights.keyHypothesis ?? "",
      secondaryLabel: "研究设计",
      secondaryRaw: insights.studyDesign ?? "",
    },
    {
      num: "03",
      title: "发现与创新",
      badge: "实证",
      cls: "border-emerald-500/30 bg-emerald-500/[0.04]",
      accentCls: "text-emerald-700 dark:text-emerald-300",
      badgeCls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      primaryLabel: "核心发现",
      primaryRaw: insights.coreFindings ?? "",
      secondaryLabel: "创新之处",
      secondaryRaw: insights.innovation ?? "",
    },
    {
      num: "04",
      title: "边界与局限",
      badge: "边界",
      cls: "border-amber-500/30 bg-amber-500/[0.04]",
      accentCls: "text-amber-700 dark:text-amber-300",
      badgeCls: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
      primaryLabel: "证据边界",
      primaryRaw: insights.evidenceBoundary ? cleanAbstractBoilerplate(insights.evidenceBoundary, isAbstractOnly) : "",
      secondaryLabel: "潜在局限",
      secondaryRaw: insights.limitations ?? "",
    },
    {
      num: "05",
      title: "迁移与后续",
      badge: "迁移",
      cls: "border-accent/35 bg-accent/[0.04]",
      accentCls: "text-accent",
      badgeCls: "bg-accent/15 text-accent",
      primaryLabel: "方法迁移",
      primaryRaw: insights.methodTransfer ?? "",
      secondaryLabel: "后续问题",
      secondaryRaw: insights.openQuestions ?? "",
    },
  ];

  const seenNormalized: string[] = [];
  const isDupOf = (candidate: string, target: string): boolean => {
    const a = normalizeInsightKey(candidate);
    const b = normalizeInsightKey(target);
    if (!a || !b) return false;
    if (a === b) return true;
    return a.length >= 12 && b.includes(a);
  };

  const out: InsightStageItem[] = [];
  for (const d of defs) {
    let pLabel = d.primaryLabel;
    let pText = d.primaryRaw.trim();
    let sLabel: string | null = d.secondaryLabel;
    let sText: string | null = d.secondaryRaw.trim();

    if (!pText && sText) {
      pLabel = d.secondaryLabel;
      pText = sText;
      sLabel = null;
      sText = null;
    }
    if (!pText) continue;

    if (sText && (isDupOf(sText, pText) || seenNormalized.some((prev) => isDupOf(sText!, prev)))) {
      sLabel = null;
      sText = null;
    }

    seenNormalized.push(pText);
    if (sText) seenNormalized.push(sText);

    out.push({
      num: d.num,
      title: d.title,
      badge: d.badge,
      cls: d.cls,
      accentCls: d.accentCls,
      badgeCls: d.badgeCls,
      primaryLabel: pLabel,
      primaryText: pText,
      secondaryLabel: sText ? sLabel : null,
      secondaryText: sText || null,
    });
  }
  return out;
}
