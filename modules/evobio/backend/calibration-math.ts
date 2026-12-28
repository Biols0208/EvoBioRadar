// Pure reading feedback calibration math & SelectBench gold JSONL formatter.
// Zero DB, zero network: safe to reuse in standalone tests.
import type { PersonalInterestsConfig } from "./extractors.ts";
import type {
  CalibrationOverrides,
  FeedbackLabel,
  GoldDecision,
  SourceSnrItem,
  ThresholdSweepPoint,
  TopicWeightSuggestion,
} from "../shared/types.ts";

/** Map a reader feedback label to AIHOT SelectBench's 3-way gold decision. */
export function labelToGoldDecision(label: FeedbackLabel): GoldDecision {
  if (label === "must_read" || label === "useful") return "select";
  if (label === "noise") return "reject";
  return "either";
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Return a cloned PersonalInterestsConfig with active calibration weight deltas, custom keywords and custom taxa applied. */
export function applyWeightOverrides(
  profile: PersonalInterestsConfig,
  overrides: Pick<CalibrationOverrides, "topicWeightDeltas" | "focalTaxaDelta" | "customKeywords" | "customTaxa"> | null | undefined,
): PersonalInterestsConfig {
  if (!overrides) return profile;
  const deltas = overrides.topicWeightDeltas ?? {};
  const focalDelta = Number(overrides.focalTaxaDelta ?? 0) || 0;
  const customTaxa = (overrides.customTaxa ?? []).map((t) => t.trim()).filter(Boolean);
  const customKeywords = (overrides.customKeywords ?? []).map((k) => k.trim()).filter(Boolean);

  const mergedTaxa = [...new Set([...profile.focalTaxa.keywords, ...customTaxa])];
  const topics = profile.topics.map((topic) => {
    const delta = Number(deltas[topic.slug] ?? 0) || 0;
    return {
      ...topic,
      weight: clamp(Math.round(topic.weight + delta), 5, 45),
    };
  });
  if (customKeywords.length > 0 && !topics.some((t) => t.slug === "custom-keywords")) {
    const customDelta = Number(deltas["custom-keywords"] ?? 0) || 0;
    topics.push({
      slug: "custom-keywords",
      label: "自定义关注词",
      weight: clamp(Math.round(26 + customDelta), 5, 45),
      tags: [],
      keywords: customKeywords,
      hint: "命中你自定义的个人关注关键词。",
    });
  }

  return {
    ...profile,
    focalTaxa: {
      ...profile.focalTaxa,
      weight: clamp(Math.round(profile.focalTaxa.weight + focalDelta), 5, 35),
      keywords: mergedTaxa,
    },
    topics,
  };
}

export interface CalibrationFeedbackRecord {
  articleId: string;
  label: FeedbackLabel;
  goldDecision: GoldDecision;
  scientificScore: number | null;
  relevanceScore: number | null;
  matchedTopics: readonly string[];
  sourceId: string | null;
  sourceName: string;
}

export interface CalibrationThresholds {
  T1: number;
  T1_5: number;
  T2: number;
}

function evalThreshold(records: readonly CalibrationFeedbackRecord[], threshold: number): ThresholdSweepPoint {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  for (const r of records) {
    if (r.goldDecision === "either" || r.scientificScore === null) continue;
    const predicted = r.scientificScore >= threshold;
    const goldPos = r.goldDecision === "select";
    if (predicted && goldPos) tp++;
    else if (predicted && !goldPos) fp++;
    else if (!predicted && goldPos) fn++;
    else tn++;
  }
  const answered = tp + fp + fn + tn;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    threshold,
    tp,
    fp,
    fn,
    tn,
    precision: round3(precision),
    recall: round3(recall),
    f1: round3(f1),
    selectedRate: answered > 0 ? round3((tp + fp) / answered) : 0,
  };
}

/**
 * Compute confusion matrix, threshold sweep (46..86 step 4), recommended T1/T1_5/T2,
 * per-source SNR ranking, and topic weight adjustment suggestions from labeled feedback.
 */
export function computeCalibrationReport(
  records: readonly CalibrationFeedbackRecord[],
  profile: PersonalInterestsConfig,
  currentThresholds: CalibrationThresholds = { T1: 60, T1_5: 65, T2: 76 },
) {
  const countsByLabel: Record<FeedbackLabel, number> = {
    must_read: 0,
    useful: 0,
    neutral: 0,
    noise: 0,
  };
  let decisiveCount = 0;
  for (const r of records) {
    countsByLabel[r.label] = (countsByLabel[r.label] ?? 0) + 1;
    if (r.goldDecision !== "either") decisiveCount++;
  }

  const baseEval = evalThreshold(records, currentThresholds.T1_5);
  const sweep: ThresholdSweepPoint[] = [];
  for (let t = 46; t <= 86; t += 4) {
    sweep.push(evalThreshold(records, t));
  }

  const ready = decisiveCount >= 10;
  let bestThreshold = currentThresholds.T1_5;
  let reason = `已标注 ${decisiveCount} 篇有效样本（需至少 10 篇以启用阈值推荐），当前保持默认门槛。`;
  if (ready) {
    const highPrec = sweep.filter((p) => p.precision >= 0.65 && p.tp + p.fn > 0);
    const pool = highPrec.length > 0 ? highPrec : sweep;
    const best = [...pool].sort((a, b) => b.f1 - a.f1 || b.precision - a.precision || Math.abs(a.threshold - 65) - Math.abs(b.threshold - 65))[0]!;
    bestThreshold = best.threshold;
    reason =
      highPrec.length > 0
        ? `在 Precision >= 0.65 约束下，门槛 ${bestThreshold} 的 F1 最高（${best.f1.toFixed(2)}，Precision=${best.precision.toFixed(2)}，Recall=${best.recall.toFixed(2)}）。`
        : `当前各门槛 Precision 均低于 0.65，按最高 F1 推荐门槛 ${bestThreshold}（F1=${best.f1.toFixed(2)}）。`;
  }

  const recommendedThresholds = {
    ready,
    T1: ready ? clamp(bestThreshold - 5, 45, 80) : currentThresholds.T1,
    T1_5: ready ? clamp(bestThreshold, 50, 85) : currentThresholds.T1_5,
    T2: ready ? clamp(bestThreshold + 11, 60, 92) : currentThresholds.T2,
    bestThreshold,
    reason,
  };

  // Source SNR ranking.
  const sourceMap = new Map<string, { sourceId: string; sourceName: string; positive: number; negative: number; neutral: number }>();
  for (const r of records) {
    const sid = r.sourceId ?? "unknown";
    let entry = sourceMap.get(sid);
    if (!entry) {
      entry = { sourceId: sid, sourceName: r.sourceName || sid, positive: 0, negative: 0, neutral: 0 };
      sourceMap.set(sid, entry);
    }
    if (r.goldDecision === "select") entry.positive++;
    else if (r.goldDecision === "reject") entry.negative++;
    else entry.neutral++;
  }
  const sourceSnr: SourceSnrItem[] = Array.from(sourceMap.values())
    .map((s) => {
      const total = s.positive + s.negative + s.neutral;
      const decisive = s.positive + s.negative;
      return {
        sourceId: s.sourceId,
        sourceName: s.sourceName,
        total,
        positive: s.positive,
        negative: s.negative,
        neutral: s.neutral,
        snr: decisive > 0 ? round3(s.positive / decisive) : 0.5,
      };
    })
    .sort((a, b) => b.total - a.total || b.snr - a.snr || a.sourceName.localeCompare(b.sourceName));

  // Topic weight adjustment suggestions.
  const topicStats = new Map<string, { positive: number; negative: number }>();
  for (const r of records) {
    if (r.goldDecision === "either") continue;
    for (const rawTopic of r.matchedTopics) {
      const key = rawTopic.trim().toLowerCase();
      if (!key) continue;
      let st = topicStats.get(key);
      if (!st) {
        st = { positive: 0, negative: 0 };
        topicStats.set(key, st);
      }
      if (r.goldDecision === "select") st.positive++;
      else st.negative++;
    }
  }

  const topicSuggestions: TopicWeightSuggestion[] = profile.topics.map((topic) => {
    const bySlug = topicStats.get(topic.slug.toLowerCase());
    const byLabel = topicStats.get(topic.label.toLowerCase());
    const positive = (bySlug?.positive ?? 0) + (byLabel?.positive ?? 0);
    const negative = (bySlug?.negative ?? 0) + (byLabel?.negative ?? 0);
    const total = positive + negative;
    const positiveRate = total > 0 ? round3(positive / total) : 0.5;
    let suggestedDelta = 0;
    if (total >= 2) {
      const raw = Math.round((positiveRate - 0.5) * 20);
      suggestedDelta = clamp(raw, -10, 12);
    }
    return {
      slug: topic.slug,
      label: topic.label,
      positive,
      negative,
      total,
      positiveRate,
      currentWeight: topic.weight,
      suggestedDelta,
      suggestedWeight: clamp(topic.weight + suggestedDelta, 5, 45),
    };
  });

  return {
    totalFeedback: records.length,
    decisiveCount,
    countsByLabel,
    currentThresholds,
    confusion: {
      tp: baseEval.tp,
      fp: baseEval.fp,
      fn: baseEval.fn,
      tn: baseEval.tn,
      precision: baseEval.precision,
      recall: baseEval.recall,
      f1: baseEval.f1,
    },
    sweep,
    recommendedThresholds,
    sourceSnr,
    topicSuggestions,
  };
}

export interface SelectBenchExportRow {
  caseId: string;
  title: string;
  originalTitle: string | null;
  sourceName: string;
  sourceKind: string;
  sourceTier: string | null;
  firstParty?: boolean;
  language: string | null;
  publishedAt: string | null;
  bodyZh: string | null;
  bodyOriginal: string | null;
  goldDecision: GoldDecision;
}

/** Format labeled reader feedback rows as JSONL compatible with scripts/eval-selection-core.ts. */
export function formatSelectBenchGoldJsonl(rows: readonly SelectBenchExportRow[]): string {
  return rows
    .map((r) => {
      const pubDate = r.publishedAt && !Number.isNaN(new Date(r.publishedAt).getTime()) ? r.publishedAt : null;
      return JSON.stringify({
        caseId: r.caseId,
        material: {
          title: r.title || r.originalTitle || r.caseId,
          sourceName: r.sourceName || "unknown",
          originalTitle: r.originalTitle ?? null,
          publishedAt: pubDate,
          bodyZh: r.bodyZh ?? null,
          bodyOriginal: r.bodyOriginal ?? null,
        },
        sourceFacts: {
          sourceKind: r.sourceKind || "rss",
          sourceTier: r.sourceTier ?? null,
          ...(typeof r.firstParty === "boolean" ? { firstParty: r.firstParty } : {}),
          language: r.language ?? null,
        },
        gold: { decision: r.goldDecision },
      });
    })
    .join("\n");
}
