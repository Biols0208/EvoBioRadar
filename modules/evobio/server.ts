// Server integration for EvoBioRadar V5.0: HTTP API, cron schedules, baselines, focal labs, enrichment, calibration, MCP.
import { createHash } from "node:crypto";
import { z } from "zod";
import { collectionEnabled, credential, modelCallsEnabled } from "@aihot/backend/config";
import { defineServerModule } from "@aihot/backend/modules";
import {
  evaluatePrivateAccess,
  isTokenOrSessionAuthorized,
  makeWriteSessionValue,
  resolveAdminWriteToken,
  safeTokenEquals,
  WRITE_SESSION_COOKIE,
} from "./backend/auth-guard.ts";
import {
  enqueueEvobioDemandJob,
  evobioDemandLlmQueue,
  getEvobioDemandJobStatus,
} from "./backend/demand-jobs.ts";
import {
  invalidatePiMatcherCache,
  queryCardBadges,
  queryDataResources,
  queryFocalLabs,
  queryItemIntelligence,
  queryMyResearch,
  queryPaperVersions,
  queryQuietDailyRadar,
  querySoftware,
  queryTrendNetwork,
  queryTrends,
} from "./backend/queries.ts";
import { FOCAL_LAB_DOMAIN_KEYS } from "./shared/types.ts";
import { seedSoftwareWatchlist, syncRecentArticles } from "./backend/sync.ts";
import { generatePendingInsights } from "./backend/insights.ts";
import {
  bulkPauseSources,
  bulkResumeJournalSources,
  enforceScholarlySourceCadence,
  fetchAnySourceNow,
  queryConsoleOverview,
  queryCrossSpeciesOpportunities,
  queryTodayBriefing,
  releaseAllUnknownReceipts,
  synthesizeResearchGaps,
  toggleSourceEnabled,
  updateServiceBudget,
  updateSourceInterval,
} from "./backend/console.ts";
import { recomputeResearchTrends } from "./backend/trends-sync.ts";
import { syncOpenAlexTopicBaselines } from "./backend/trends-baseline.ts";
import { seedFocalLabs, syncFocalLabs, translateLabWorksTitles } from "./backend/labs-sync.ts";
import { enrichPendingPapers } from "./backend/enrichment.ts";
import {
  applyOrResetCalibration,
  deleteReadingFeedback,
  exportSelectBenchGoldJsonl,
  queryCalibrationReport,
  queryPositiveFeedback,
  saveArticleQuickNote,
  upsertReadingFeedback,
} from "./backend/calibration.ts";
import {
  archiveAnyItem,
  exportUnifiedArchiveMarkdown,
  purgeArchiveEntry,
  queryUnifiedArchive,
  reclassifyArchiveEntry,
  restoreArchiveItems,
  updateArchiveEntryNote,
} from "./backend/archive-registry.ts";
import {
  addCustomHotFeed,
  deleteCustomHotFeed,
  getHotItemContent,
  ingestExternalHotItems,
  queryHotNews,
  saveHotItemFeedback,
  seedDefaultHotFeeds,
  syncHotNewsFeeds,
  updateHotFeedConfig,
} from "./backend/hot-news.ts";
import {
  addCustomFocalLab,
  importLabBibtex,
  resolveArticlePi,
  addCustomJournal,
  addCustomSoftware,
  deleteCustomJournal,
  deleteCustomSoftware,
  deleteFocalLab,
  fetchCustomJournalNow,
  listCustomJournals,
  queryArchiveMonths,
  restoreFocalLab,
  searchOpenAlexAuthors,
  searchOpenAlexJournals,
  updateSoftwarePackage,
  syncSingleFocalLab,
  updateCustomJournal,
  updateFocalLab,
} from "./backend/interactive.ts";
import {
  analyzeStarredItems,
  applyPreferenceUpdate,
  getPreferencesState,
  rollbackLastPreferenceUpdate,
} from "./backend/preferences.ts";
import {
  deleteBookmark,
  exportBookmarksBundle,
  exportBookmarksText,
  hydrateBookmarksFromDiskIfEmpty,
  listBookmarks,
  syncBookmarks,
  updateBookmarkMeta,
  upsertBookmark,
} from "./backend/bookmarks.ts";
import { normalizeBookmarkInput } from "./backend/bookmarks-math.ts";
import { enrichPendingBookmarks } from "./backend/bookmarks-enrich.ts";
import {
  aiClassifyClips,
  createOrImportClip,
  deleteClip,
  fetchPendingWechatClips,
  getClipById,
  hydrateClipsFromDiskIfEmpty,
  importMarkdownClips,
  importWechatBatch,
  listClips,
  quickSaveClip,
  reclassifyAllClips,
  refetchClip,
  updateClip,
} from "./backend/clips.ts";
import {
  backfillCustomJournalById,
  getDomainBackfillDefaults,
  getDomainHistoryBackfillStatus,
  getJournalBackfillStatus,
  startDomainHistoryBackfillAsync,
  startJournalBackfillAsync,
} from "./backend/journal-backfill.ts";
import { queryTrackedJournalCatalog } from "./backend/journal-catalog.ts";
import { pruneEvobioRetention } from "./backend/retention.ts";
import {
  appendProjectStageLog,
  attachItemToProject,
  createCalendarReminder,
  createWorkspaceNote,
  createWorkspaceProject,
  deleteCalendarReminder,
  deleteProjectItem,
  deleteWorkspaceNote,
  deleteWorkspaceProject,
  exportProjectBibtex,
  exportProjectBrief,
  hydrateWorkspaceFromDiskIfEmpty,
  listWorkspaceProjectChoices,
  queryCalendarOverview,
  queryProjectEnrichedMatrix,
  queryProjectLiveRadar,
  queryProjectMemberships,
  queryWorkspaceOverview,
  searchWorkspaceMaterials,
  updateCalendarReminder,
  updateProjectItem,
  updateSyncedAnnotation,
  updateWorkspaceNote,
  updateWorkspaceProject,
  upgradeProjectPreprintItem,
} from "./backend/workspace.ts";
import { loadTopicPoolItems, loadTopicsEnrichment } from "./backend/topics.ts";
import { getWorkspaceThinkStatus } from "./backend/workspace-think.ts";
import { rescanAndSyncFigshareResources } from "./backend/datasets-figshare.ts";
import {
  deleteGithubStarAccount,
  listGithubStarAccounts,
  syncCuratedGithubTopRepos,
  syncGithubStarAccounts,
  translatePendingSoftwareTexts,
  upsertGithubStarAccount,
} from "./backend/github-stars.ts";
import { importPaperByDoi, importPapersBatch } from "./backend/doi-import.ts";
import { promotePiWorkToLibrary } from "./backend/labs-promote.ts";
import {
  getWechatPushStatus,
  isWechatPushConfigured,
  previewWechatDailyDigest,
  sendWechatDailyDigest,
} from "./backend/wechat-push.ts";

const CACHE_CONTROL = "public, max-age=60, s-maxage=120, stale-while-revalidate=300";
const writeRateWindows = new Map<string, number[]>();

const FeedbackBodySchema = z.object({
  articleId: z.string().min(1).max(80),
  label: z.enum(["must_read", "useful", "neutral", "noise"]),
  note: z.string().max(600).nullable().optional(),
});

const ApplyCalibrationSchema = z.object({
  mode: z.enum(["apply", "reset"]).default("apply"),
});

const AddSoftwareSchema = z.object({
  name: z.string().min(1).max(80),
  repo: z.string().max(240).nullable().optional(),
  homepage: z.string().max(300).nullable().optional(),
  category: z.string().max(60).optional(),
  ecosystem: z.string().max(40).optional(),
  description: z.string().max(400).nullable().optional(),
});

const PatchSoftwareSchema = z.object({
  watched: z.boolean().optional(),
  category: z.string().trim().min(1).max(60).optional(),
}).refine((v) => v.watched !== undefined || v.category !== undefined, { message: "watched or category required" });

const AddLabSchema = z.object({
  piName: z.string().min(2).max(120),
  labName: z.string().max(160).optional(),
  institution: z.string().min(2).max(200),
  country: z.string().max(10).nullable().optional(),
  domain: z.enum(FOCAL_LAB_DOMAIN_KEYS).default("wgd_fish"),
  orcid: z.string().max(60).nullable().optional(),
  openalexAuthorId: z.string().max(40).nullable().optional(),
  extraOpenalexIds: z.array(z.string().max(40)).max(6).optional(),
  googleScholarId: z.string().max(120).nullable().optional(),
  institutionRor: z.string().max(40).nullable().optional(),
  focusAreas: z.array(z.string().max(80)).max(8).optional(),
  relevanceToMe: z.string().max(500).nullable().optional(),
  keyTools: z.array(z.string().max(80)).max(8).optional(),
});

const PatchLabSchema = z.object({
  piName: z.string().min(2).max(120).optional(),
  labName: z.string().max(160).optional(),
  institution: z.string().min(2).max(200).optional(),
  country: z.string().max(10).nullable().optional(),
  domain: z.enum(FOCAL_LAB_DOMAIN_KEYS).optional(),
  orcid: z.string().max(60).nullable().optional(),
  openalexAuthorId: z.string().max(40).nullable().optional(),
  extraOpenalexIds: z.array(z.string().max(40)).max(6).optional(),
  googleScholarId: z.string().max(120).nullable().optional(),
  focusAreas: z.array(z.string().max(80)).max(12).optional(),
  relevanceToMe: z.string().max(500).nullable().optional(),
  keyTools: z.array(z.string().max(80)).max(12).optional(),
});

const ImportLabBibtexSchema = z.object({
  bibtex: z.string().min(10).max(400_000),
  replace: z.boolean().optional(),
});

const AddJournalSchema = z.object({
  name: z.string().min(2).max(160),
  issn: z.string().max(30).nullable().optional(),
  feedUrl: z.string().max(400).nullable().optional(),
  tier: z.enum(["T1", "T1_5", "T2"]).optional(),
});

const PatchJournalSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  issn: z.string().max(30).nullable().optional(),
  feedUrl: z.string().max(400).nullable().optional(),
  tier: z.enum(["T1", "T1_5", "T2"]).optional(),
  enabled: z.boolean().optional(),
});

const AnalyzeStarsSchema = z.object({
  articleIds: z.array(z.string().max(80)).max(300).default([]),
});

const ApplyPreferencesSchema = z.object({
  topicWeightDeltas: z.record(z.string(), z.number()).optional(),
  customKeywords: z.array(z.string().max(80)).max(40).optional(),
  customTaxa: z.array(z.string().max(80)).max(30).optional(),
  source: z.string().max(40).default("manual"),
  starredCount: z.number().int().min(0).max(500).optional(),
  note: z.string().max(300).nullable().optional(),
});

const BookmarkItemSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(400),
  summary: z.string().max(2000).nullable().optional(),
  sourceName: z.string().max(160).optional(),
  savedAt: z.string().max(80).optional(),
  publishedAt: z.string().max(80).nullable().optional(),
  score: z.number().nullable().optional(),
  aiSelected: z.boolean().optional(),
  tags: z.array(z.string().max(40)).max(10).optional(),
  note: z.string().max(1000).nullable().optional(),
  readingStatus: z.enum(["to_read", "reading", "annotated", "citable"]).optional(),
});

const PatchBookmarkSchema = z.object({
  tags: z.array(z.string().max(40)).max(10).optional(),
  note: z.string().max(1000).nullable().optional(),
  readingStatus: z.enum(["to_read", "reading", "annotated", "citable"]).optional(),
});

const SyncBookmarksSchema = z.object({
  items: z.array(BookmarkItemSchema).max(500).default([]),
});

const PatchSourceSchema = z.object({
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().min(60).max(1440).optional(),
});

const BulkPauseSchema = z.object({
  scope: z.enum(["missing_key", "failing", "failing_or_missing_key"]).default("failing_or_missing_key"),
});

const UpdateBudgetSchema = z.object({
  service: z.string().min(1).max(60),
  perMinute: z.number().int().min(0).max(100_000),
  perHour: z.number().int().min(0).max(1_000_000),
  perDay: z.number().int().min(0).max(10_000_000),
  note: z.string().max(200).optional(),
});

const SynthesisRequestSchema = z.object({
  mode: z.enum(["deterministic", "llm"]).default("deterministic"),
  sourceType: z.enum(["bookmark_tag", "trend_topic", "bookmark_ids", "industry_topic"]).default("bookmark_tag"),
  sourceValue: z.string().max(120).default(""),
  articleIds: z.array(z.string().min(1).max(120)).max(25).optional(),
  limit: z.number().int().min(1).max(25).optional(),
}).refine(
  (v) => (v.sourceType === "bookmark_ids" ? (v.articleIds?.length ?? 0) > 0 : v.sourceValue.trim().length > 0),
  { message: "sourceValue or articleIds is required" },
);

function isTrustedProxyIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/, "");
  return clean === "127.0.0.1"
    || clean === "::1"
    || clean.startsWith("10.")
    || clean.startsWith("192.168.")
    || /^172\.(1[6-9]|2\d|3[01])\./.test(clean);
}

function getAdminWriteToken(): string {
  return process.env.EVOBIO_ADMIN_TOKEN?.trim() || credential("auth", "EVOBIO_ADMIN_TOKEN")?.trim() || "";
}

function getIngestToken(): string {
  return credential("auth", "INGEST_TOKEN")?.trim() || "";
}

function checkPrivateReadAllowed(req: { headers: Record<string, unknown> }): { ok: true } | { ok: false; status: number; code: string } {
  return evaluatePrivateAccess({
    writeProtectEnabled: process.env.EVOBIO_WRITE_PROTECT === "true",
    adminToken: getAdminWriteToken(),
    ingestToken: getIngestToken(),
    headers: req.headers,
  });
}

function checkWriteAllowed(req: { headers: Record<string, unknown>; ip?: string }): { ok: true } | { ok: false; status: number; code: string } {
  // Optional Bearer token (EVOBIO_ADMIN_TOKEN, falling back to INGEST_TOKEN) or signed HttpOnly session cookie guard.
  const access = evaluatePrivateAccess({
    writeProtectEnabled: process.env.EVOBIO_WRITE_PROTECT === "true",
    adminToken: getAdminWriteToken(),
    ingestToken: getIngestToken(),
    headers: req.headers,
  });
  if (!access.ok) return access;
  const rawFwd = isTrustedProxyIp(req.ip) && typeof req.headers["x-real-ip"] === "string"
    ? req.headers["x-real-ip"]
    : req.ip ?? "local";
  const now = Date.now();
  if (writeRateWindows.size > 2000) {
    for (const [k, list] of writeRateWindows) if (!list.some((t) => now - t < 60_000)) writeRateWindows.delete(k);
  }
  const list = (writeRateWindows.get(rawFwd) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 60) {
    writeRateWindows.set(rawFwd, list);
    return { ok: false, status: 429, code: "rate_limited" };
  }
  list.push(now);
  writeRateWindows.set(rawFwd, list);
  return { ok: true };
}

/** Allows external collectors using INGEST_TOKEN even when a separate EVOBIO_ADMIN_TOKEN is configured. */
function checkHotIngestAllowed(req: { headers: Record<string, unknown>; ip?: string }): { ok: true } | { ok: false; status: number; code: string } {
  if (process.env.EVOBIO_WRITE_PROTECT === "true") {
    const ingestToken = getIngestToken();
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const givenBearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() ?? "";
    if (ingestToken.length >= 16 && safeTokenEquals(givenBearer, ingestToken)) {
      return { ok: true };
    }
  }
  return checkWriteAllowed(req);
}

function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : fallback;
}

function parseOffset(raw: string | undefined, max = 20_000): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : 0;
}

export const evobioServerModule = defineServerModule({
  name: "evobio",
  tables: {
    evobio_paper_metadata: "core",
    evobio_software_packages: "core",
    evobio_software_mentions: "core",
    evobio_research_relevance: "core",
    evobio_data_resources: "core",
    evobio_research_topics: "core",
    evobio_article_topics: "core",
    evobio_topic_cooccurrence: "core",
    evobio_paper_enrichment: "core",
    evobio_reading_feedback: "core",
    evobio_calibration_overrides: "core",
    evobio_topic_baselines: "core",
    evobio_focal_labs: "core",
    evobio_preference_history: "bounded",
    evobio_custom_journals: "core",
    evobio_bookmarks: "core",
    evobio_hot_feeds: "core",
    evobio_hot_items: "bounded",
    evobio_research_projects: "core",
    evobio_project_items: "core",
    evobio_research_notes: "core",
    evobio_clips: "core",
    evobio_github_star_accounts: "core",
    evobio_archive_entries: "core",
    evobio_calendar_reminders: "core",
  },
  queues: [evobioDemandLlmQueue],
  models: {
    research_insights: {
      label: "科研创新思路拆解与基金选题合成",
      env: "RESEARCH_INSIGHTS_MODEL",
      purposes: [
        "research_insights",
        "grant_synthesis",
        "translate_hot_titles",
        "translate_lab_titles",
        "translate_bookmark_titles",
        "translate_dataset_titles",
        "translate_software_info",
        "classify_clips",
      ],
    },
    research_think: {
      label: "我的研究深度推演（建议配 DeepSeek Think 思考模式，仅手动点击触发）",
      env: "RESEARCH_THINK_MODEL",
      purposes: [
        "project_think_critique",
        "project_think_grant",
        "project_think_methods",
        "project_think_qa",
      ],
    },
  },
  start: async () => {
    await seedSoftwareWatchlist();
    await seedFocalLabs();
    await seedDefaultHotFeeds();
    await hydrateBookmarksFromDiskIfEmpty();
    await hydrateWorkspaceFromDiskIfEmpty();
    await hydrateClipsFromDiskIfEmpty();
    await enforceScholarlySourceCadence();
    await syncRecentArticles(40);
    await recomputeResearchTrends();
    if (collectionEnabled()) {
      void syncHotNewsFeeds().catch(() => {});
    }
  },
  backupDirs: ["bookmarks", "clips", "workspace"],
  retention: (now) => pruneEvobioRetention(now),
  schedules: [
    {
      name: "evobio.sync",
      cron: "*/10 * * * *",
      missed: "skip",
      run: async () => {
        const seeded = await seedSoftwareWatchlist();
        const { synced } = await syncRecentArticles(80);
        return { seeded, synced };
      },
      hasWork: (r) => Boolean(r && typeof r === "object" && "synced" in r && Number((r as { synced: number }).synced) > 0),
    },
    {
      name: "evobio.insights",
      cron: "*/20 * * * *",
      missed: "skip",
      when: () => modelCallsEnabled() && process.env.EVOBIO_INSIGHTS_ENABLED === "true",
      run: async () => generatePendingInsights(5),
      hasWork: (r) => Boolean(r && typeof r === "object" && "generated" in r && Number((r as { generated: number }).generated) > 0),
    },
    {
      name: "evobio.bookmark_enrich",
      cron: "*/10 * * * *",
      missed: "skip",
      when: () => modelCallsEnabled(),
      run: async () => enrichPendingBookmarks({ maxTranslate: 25, maxInsights: 5, promoteHotItems: true, autoTrackJournals: true }),
      hasWork: (r) => Boolean(r && typeof r === "object" && (("promoted" in r && Number((r as { promoted: number }).promoted) > 0) || ("translated" in r && Number((r as { translated: number }).translated) > 0) || ("parsed" in r && Number((r as { parsed: number }).parsed) > 0) || ("autoAddedJournals" in r && Array.isArray((r as { autoAddedJournals: unknown[] }).autoAddedJournals) && (r as { autoAddedJournals: unknown[] }).autoAddedJournals.length > 0))),
    },
    {
      name: "evobio.trends",
      cron: "5 */2 * * *",
      missed: "skip",
      run: async () => recomputeResearchTrends(),
      hasWork: (r) => Boolean(r && typeof r === "object" && "assignments" in r && Number((r as { assignments: number }).assignments) > 0),
    },
    {
      name: "evobio.enrich",
      cron: "*/15 * * * *",
      missed: "skip",
      when: () => collectionEnabled() && process.env.EVOBIO_ENRICHMENT_ENABLED !== "false",
      run: async () => enrichPendingPapers(10),
      hasWork: (r) => Boolean(r && typeof r === "object" && "enriched" in r && Number((r as { enriched: number }).enriched) > 0),
    },
    {
      name: "evobio.baselines",
      cron: "30 3 * * *",
      missed: "skip",
      when: () => collectionEnabled() && process.env.EVOBIO_ENRICHMENT_ENABLED !== "false",
      run: async () => syncOpenAlexTopicBaselines(35, 10),
      hasWork: (r) => Boolean(r && typeof r === "object" && "synced" in r && Number((r as { synced: number }).synced) > 0),
    },
    {
      name: "evobio.labs",
      cron: "45 3 * * *",
      missed: "skip",
      when: () => collectionEnabled() && process.env.EVOBIO_ENRICHMENT_ENABLED !== "false",
      run: async () => {
        const res = await syncFocalLabs(16);
        invalidatePiMatcherCache();
        return res;
      },
      hasWork: (r) => Boolean(r && typeof r === "object" && "synced" in r && Number((r as { synced: number }).synced) > 0),
    },
    {
      name: "evobio.wechat_daily",
      cron: "10 8 * * *",
      missed: "skip",
      when: () => isWechatPushConfigured(),
      run: async () => sendWechatDailyDigest({ force: false }),
      hasWork: (r) => Boolean(r && typeof r === "object" && "ok" in r && (r as { ok: boolean; skipped?: string }).ok && !(r as { skipped?: string }).skipped),
    },
    {
      name: "evobio.hot_news",
      cron: "15 */4 * * *",
      missed: "skip",
      when: () => collectionEnabled(),
      run: async () => syncHotNewsFeeds(),
      hasWork: (r) => Boolean(r && typeof r === "object" && "keptItems" in r && Number((r as { keptItems: number }).keptItems) > 0),
    },
    {
      name: "evobio.github_stars",
      cron: "20 4 1 * *",
      missed: "skip",
      when: () => collectionEnabled(),
      run: async () => syncGithubStarAccounts(),
      hasWork: (r) => Boolean(r && typeof r === "object" && (("inserted" in r && Number((r as { inserted: number }).inserted) > 0) || ("updated" in r && Number((r as { updated: number }).updated) > 0))),
    },
  ],
  http: (app) => {
    const handleMyResearch = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "private, no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await queryMyResearch({ strategy: q.strategy, limit: parseLimit(q.limit, 30, 100), offset: parseOffset(q.offset) });
      return reply.send(data);
    };
    const handleSoftware = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await querySoftware({
        mode: q.mode,
        category: q.category,
        q: q.q,
        sort: q.sort,
        coreOnly: q.coreOnly === "1" || q.coreOnly === "true",
        limit: parseLimit(q.limit, 48, 200),
        offset: parseOffset(q.offset),
      });
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(data);
    };
    const handleDatasets = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await queryDataResources({
        repository: q.repository,
        taxon: q.taxon,
        type: q.type,
        q: q.q,
        focusOnly: q.focusOnly === "1" || q.focusOnly === "true",
        sort: q.sort,
        limit: parseLimit(q.limit, 36, 200),
        offset: parseOffset(q.offset),
      });
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(data);
    };
    const handleVersions = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const includePrivate = checkPrivateReadAllowed(req).ok;
      const data = await queryPaperVersions({
        status: q.status,
        q: q.q,
        focusOnly: q.focusOnly === "1" || q.focusOnly === "true",
        sort: q.sort,
        limit: parseLimit(q.limit, 36, 200),
        offset: parseOffset(q.offset),
        includePrivate,
      });
      reply.header("Vary", "Cookie, Authorization");
      reply.header("Cache-Control", includePrivate ? "private, no-store" : "public, max-age=60");
      return reply.send(data);
    };

    const handleTrends = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await queryTrends({
        status: q.status,
        source: q.source,
        topic: q.topic,
        horizon: q.horizon,
        limit: parseLimit(q.limit, 60, 100),
      });
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(data);
    };
    const handleLabs = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await queryFocalLabs({ domain: q.domain, lab: q.lab });
      // Mutable view backed by in-process focalLabsBaseCache: never hold stale copies in HTTP origin-cache.
      reply.header("Cache-Control", "private, no-store");
      return reply.send(data);
    };
    const handleLabDetail = async (req: { params: unknown }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const { slug } = req.params as { slug: string };
      const data = await queryFocalLabs({ lab: slug });
      if (!data.selectedLab) return reply.code(404).send({ code: "lab_not_found" });
      reply.header("Cache-Control", "private, no-store");
      return reply.send(data.selectedLab);
    };
    const handleTrendNetwork = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await queryTrendNetwork({
        limitNodes: parseLimit(q.limitNodes, 18, 40),
        limitEdges: parseLimit(q.limitEdges, 36, 100),
      });
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(data);
    };

    app.get("/api/v1/trends", handleTrends);
    app.get("/api/site/evobio/trends", handleTrends);
    app.get("/api/v1/trends/network", handleTrendNetwork);
    app.get("/api/site/evobio/trends/network", handleTrendNetwork);
    app.get("/api/v1/labs", handleLabs);
    app.get("/api/site/evobio/labs", handleLabs);
    app.get("/api/v1/labs/:slug", handleLabDetail);
    app.get("/api/site/evobio/labs/:slug", handleLabDetail);
    app.get("/api/v1/my-research", handleMyResearch);
    app.get("/api/site/evobio/my-research", handleMyResearch);
    app.get("/api/v1/software", handleSoftware);
    app.get("/api/site/evobio/software", handleSoftware);
    app.get("/api/v1/datasets", handleDatasets);
    app.get("/api/site/evobio/datasets", handleDatasets);
    app.get("/api/v1/literature/versions", handleVersions);
    app.get("/api/site/evobio/versions", handleVersions);

    const handleItemIntelligence = async (
      req: { params: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const { id } = req.params as { id: string };
      const includePrivate = checkPrivateReadAllowed(req).ok;
      const data = await queryItemIntelligence(id, { includePrivate });
      if (!data) return reply.code(404).send({ code: "not_found" });
      reply.header("Vary", "Cookie, Authorization");
      reply.header("Cache-Control", includePrivate ? "private, no-store" : "public, max-age=60");
      return reply.send(data);
    };
    app.get("/api/v1/items/:id/intelligence", handleItemIntelligence);
    app.get("/api/site/evobio/items/:id", handleItemIntelligence);
    app.get("/api/site/evobio/items/:id/intelligence", handleItemIntelligence);

    const handleResolveItemPi = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send(await resolveArticlePi(id));
    };
    app.get("/api/v1/items/:id/resolve-pi", handleResolveItemPi);
    app.get("/api/site/evobio/items/:id/resolve-pi", handleResolveItemPi);

    const handleCalibration = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "private, no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const data = await queryCalibrationReport({ label: q.label, limit: parseLimit(q.limit, 30, 100) });
      return reply.send(data);
    };
    const handleGoldJsonl = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; type: (v: string) => { send: (v: unknown) => unknown } },
    ) => {
      reply.header("Cache-Control", "private, no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const jsonl = await exportSelectBenchGoldJsonl();
      reply.header("Content-Disposition", 'attachment; filename="evobio-gold.jsonl"');
      return reply.type("application/x-ndjson; charset=utf-8").send(jsonl);
    };
    const handlePostFeedback = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = FeedbackBodySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "invalid_feedback", detail: parsed.error.issues });
      const saved = await upsertReadingFeedback(parsed.data);
      if (!saved) return reply.code(404).send({ code: "article_not_found" });
      return reply.send(saved);
    };
    const handleDeleteFeedback = async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { articleId } = req.params as { articleId: string };
      const removed = await deleteReadingFeedback(articleId);
      return reply.send({ ok: true, removed });
    };
    const handleApplyCalibration = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ApplyCalibrationSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_mode" });
      const result = await applyOrResetCalibration(parsed.data.mode);
      return reply.send(result);
    };

    app.get("/api/v1/calibration", handleCalibration);
    app.get("/api/site/evobio/calibration", handleCalibration);
    app.get("/api/v1/calibration/gold.jsonl", handleGoldJsonl);
    app.get("/api/site/evobio/calibration/gold.jsonl", handleGoldJsonl);
    app.post("/api/v1/feedback", handlePostFeedback);
    app.post("/api/site/evobio/feedback", handlePostFeedback);
    app.delete("/api/v1/feedback/:articleId", handleDeleteFeedback);
    app.delete("/api/site/evobio/feedback/:articleId", handleDeleteFeedback);
    app.post("/api/v1/calibration/apply", handleApplyCalibration);
    app.post("/api/site/evobio/calibration/apply", handleApplyCalibration);

    const ArchiveItemSchema = z.object({
      entityType: z.string().min(1).max(48),
      entityId: z.string().min(1).max(200),
      bucket: z.enum(["filtered", "completed", "shelved"]).optional(),
      reason: z.string().max(48).optional(),
      title: z.string().min(1).max(260),
      subtitle: z.string().max(200).nullable().optional(),
      url: z.string().max(600).nullable().optional(),
      sourceName: z.string().max(120).nullable().optional(),
      summary: z.string().max(1000).nullable().optional(),
      note: z.string().max(1000).nullable().optional(),
      tags: z.array(z.string().max(40)).max(12).optional(),
      payload: z.record(z.string(), z.unknown()).optional(),
    });
    const ArchiveRestoreSchema = z.object({
      items: z.array(z.object({
        entityType: z.string().min(1).max(48),
        entityId: z.string().min(1).max(200),
      })).min(1).max(100),
    });
    const ArchiveNoteSchema = z.object({
      entityType: z.string().min(1).max(48),
      entityId: z.string().min(1).max(200),
      note: z.string().max(1000).nullable().optional(),
    });
    const ArchiveReclassifySchema = z.object({
      entityType: z.string().min(1).max(48),
      entityId: z.string().min(1).max(200),
      bucket: z.enum(["filtered", "completed", "shelved"]).optional(),
      reason: z.string().max(48).optional(),
      note: z.string().max(1000).nullable().optional(),
    });
    const ArchivePurgeSchema = z.object({
      entityType: z.string().min(1).max(48),
      entityId: z.string().min(1).max(200),
    });

    const handleArchiveList = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      return reply.send(await queryUnifiedArchive({
        type: q.type,
        bucket: q.bucket,
        reason: q.reason,
        label: q.label,
        q: q.q,
        sort: q.sort,
        limit: parseLimit(q.limit, 48, 200),
        offset: parseOffset(q.offset),
      }));
    };
    const handleArchiveCreate = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ArchiveItemSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_archive_item", detail: parsed.error.issues });
      const out = await archiveAnyItem(parsed.data);
      return reply.code(out.ok ? 200 : 400).send(out);
    };
    const handleArchiveRestore = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ArchiveRestoreSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_restore_items" });
      return reply.send(await restoreArchiveItems(parsed.data.items));
    };
    const handleArchiveNote = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ArchiveNoteSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_archive_note" });
      const out = await updateArchiveEntryNote(parsed.data.entityType, parsed.data.entityId, parsed.data.note ?? null);
      return reply.code(out.ok ? 200 : 400).send(out);
    };
    const handleArchiveReclassify = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ArchiveReclassifySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_reclassify" });
      const out = await reclassifyArchiveEntry(parsed.data.entityType, parsed.data.entityId, parsed.data);
      return reply.code(out.ok ? 200 : 400).send(out);
    };
    const handleArchivePurge = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ArchivePurgeSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_purge" });
      const out = await purgeArchiveEntry(parsed.data.entityType, parsed.data.entityId);
      return reply.code(out.ok ? 200 : 400).send(out);
    };
    const handleArchiveExport = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      return reply.send(await exportUnifiedArchiveMarkdown({
        type: q.type,
        bucket: q.bucket,
        reason: q.reason,
        q: q.q,
      }));
    };

    app.get("/api/v1/archive", handleArchiveList);
    app.get("/api/site/evobio/archive", handleArchiveList);
    app.post("/api/v1/archive/items", handleArchiveCreate);
    app.post("/api/site/evobio/archive/items", handleArchiveCreate);
    app.post("/api/v1/archive/restore", handleArchiveRestore);
    app.post("/api/site/evobio/archive/restore", handleArchiveRestore);
    app.patch("/api/v1/archive/note", handleArchiveNote);
    app.patch("/api/site/evobio/archive/note", handleArchiveNote);
    app.post("/api/v1/archive/reclassify", handleArchiveReclassify);
    app.post("/api/site/evobio/archive/reclassify", handleArchiveReclassify);
    app.post("/api/v1/archive/purge", handleArchivePurge);
    app.post("/api/site/evobio/archive/purge", handleArchivePurge);
    app.get("/api/v1/archive/export", handleArchiveExport);
    app.get("/api/site/evobio/archive/export", handleArchiveExport);

    const handlePositiveFeedback = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "private, no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      return reply.send(await queryPositiveFeedback({
        label: q.label,
        q: q.q,
        limit: parseLimit(q.limit, 60, 200),
        offset: parseOffset(q.offset),
      }));
    };
    app.get("/api/v1/feedback/positive", handlePositiveFeedback);
    app.get("/api/site/evobio/feedback/positive", handlePositiveFeedback);

    const AddHotFeedSchema = z.object({
      name: z.string().min(1).max(80),
      url: z.string().url().max(500),
      lang: z.enum(["zh", "en"]).default("zh"),
      filterMode: z.enum(["keyword", "light", "all"]).default("keyword"),
    });
    const PatchHotFeedSchema = z.object({
      enabled: z.boolean().optional(),
      filterMode: z.enum(["keyword", "light", "all"]).optional(),
      lang: z.enum(["zh", "en"]).optional(),
    });
    const handleGetHotNews = async (
      req: { query: unknown },
      reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      reply.header("Cache-Control", "no-store");
      return reply.send(await queryHotNews({
        lang: q.lang,
        feedId: q.feedId,
        q: q.q,
        limit: parseLimit(q.limit, 60, 200),
        offset: parseOffset(q.offset),
      }));
    };
    const handleRefreshHotNews = async (
      req: { headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await syncHotNewsFeeds());
    };
    const handleAddHotFeed = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = AddHotFeedSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "参数不合法，请检查 RSS 链接与名称。" });
      const out = await addCustomHotFeed(parsed.data);
      return reply.code(out.ok ? 200 : 400).send(out);
    };
    const handlePatchHotFeed = async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PatchHotFeedSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_patch" });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await updateHotFeedConfig(id, parsed.data) });
    };
    const handleDeleteHotFeed = async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await deleteCustomHotFeed(id) });
    };
    const IngestHotItemsSchema = z.object({
      feedId: z.string().min(2).max(60),
      feedName: z.string().min(1).max(80),
      lang: z.enum(["zh", "en"]).default("zh"),
      filterMode: z.enum(["keyword", "light", "all"]).default("keyword"),
      items: z.array(z.object({
        title: z.string().min(1).max(240),
        url: z.string().url().max(600),
        summary: z.string().max(400).nullable().optional(),
        publishedAt: z.string().max(80).nullable().optional(),
      })).max(100).default([]),
    });
    const handleIngestHotItems = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkHotIngestAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = IngestHotItemsSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_hot_ingest", detail: parsed.error.issues });
      return reply.send(await ingestExternalHotItems(parsed.data));
    };
    const HotFeedbackSchema = z.object({
      label: z.enum(["must_read", "useful", "neutral", "noise"]).nullable(),
      note: z.string().max(600).nullable().optional(),
    });
    const handleHotItemFeedback = async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = HotFeedbackSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_feedback" });
      const { id } = req.params as { id: string };
      const out = await saveHotItemFeedback(id, parsed.data);
      return reply.code(out.ok ? 200 : 404).send(out);
    };

    const handleGetHotItemContent = async (
      req: { params: unknown; query?: unknown },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const { id } = req.params as { id: string };
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const refresh = q.refresh === "1" || q.refresh === "true";
      reply.header("Cache-Control", refresh ? "no-store" : "private, max-age=120");
      const out = await getHotItemContent(id, { refresh });
      return reply.code(out.ok ? 200 : out.error === "not_found" ? 404 : 502).send(out);
    };

    app.get("/api/v1/hot-news", handleGetHotNews);
    app.get("/api/site/evobio/hot-news", handleGetHotNews);
    app.get("/api/v1/hot-news/items/:id/content", handleGetHotItemContent);
    app.get("/api/site/evobio/hot-news/items/:id/content", handleGetHotItemContent);
    app.patch("/api/v1/hot-news/items/:id/feedback", handleHotItemFeedback);
    app.patch("/api/site/evobio/hot-news/items/:id/feedback", handleHotItemFeedback);
    app.post("/api/v1/hot-news/ingest", handleIngestHotItems);
    app.post("/api/site/evobio/hot-news/ingest", handleIngestHotItems);
    app.post("/api/site/evobio/hot-news/refresh", handleRefreshHotNews);
    app.post("/api/site/evobio/hot-news/feeds", handleAddHotFeed);
    app.patch("/api/site/evobio/hot-news/feeds/:id", handlePatchHotFeed);
    app.delete("/api/site/evobio/hot-news/feeds/:id", handleDeleteHotFeed);

    // ── V9.0 Research Workspace (Projects/Grants, Materials & Notes Hub) ─────────────────
    const ProjectStatusEnum = z.enum([
      "active",
      "drafting",
      "paused",
      "completed",
      "outlining",
      "revising",
      "submitted",
      "under_review",
      "major_revision",
      "minor_revision",
      "accepted",
      "published",
      "rejected",
      "preparing",
      "review",
      "funded",
      "midpoint",
      "closing",
    ]);
    const ProjectBodySchema = z.object({
      title: z.string().min(1).max(140),
      kind: z.enum(["ongoing_grant", "grant", "paper", "direction", "idea"]).optional(),
      status: ProjectStatusEnum.optional(),
      scientificGoal: z.string().max(2000).nullable().optional(),
      hypothesis: z.string().max(2000).nullable().optional(),
      keyMethods: z.string().max(2000).nullable().optional(),
      deadline: z.string().max(80).nullable().optional(),
      notes: z.string().max(4000).nullable().optional(),
      targetVenue: z.string().max(120).nullable().optional(),
      currentVersion: z.string().max(60).nullable().optional(),
    });
    const ProjectPatchSchema = ProjectBodySchema.partial().extend({
      milestones: z.array(z.object({
        id: z.string().max(64),
        title: z.string().min(1).max(160),
        done: z.boolean(),
        dueDate: z.string().max(32).nullable().optional(),
        category: z.enum(["analysis", "experiment", "figure", "writing", "review", "admin"]).optional(),
        note: z.string().max(400).nullable().optional(),
      })).max(80).optional(),
      reviewItems: z.array(z.object({
        id: z.string().max(64),
        reviewer: z.string().max(60),
        severity: z.enum(["major", "minor", "general"]).optional(),
        comment: z.string().min(1).max(3000),
        status: z.enum(["todo", "analyzing", "revised", "done"]),
        response: z.string().max(4000).nullable().optional(),
        manuscriptChange: z.string().max(2000).nullable().optional(),
        linkedItemKeys: z.array(z.string().max(180)).max(20).optional(),
        updatedAt: z.string().max(64).optional(),
      })).max(120).optional(),
      runbookEntries: z.array(z.object({
        id: z.string().max(64),
        kind: z.enum(["dataset", "software"]),
        name: z.string().min(1).max(140),
        versionOrAccession: z.string().max(120).nullable().optional(),
        speciesOrStep: z.string().max(140).nullable().optional(),
        paramsOrMetrics: z.string().max(1200).nullable().optional(),
        url: z.string().max(500).nullable().optional(),
        note: z.string().max(400).nullable().optional(),
      })).max(80).optional(),
      radarConfig: z.object({
        keywords: z.array(z.string().max(64)).max(16).optional(),
        taxa: z.array(z.string().max(64)).max(10).optional(),
        linkedTrendSlugs: z.array(z.string().max(64)).max(8).optional(),
        linkedLabSlugs: z.array(z.string().max(64)).max(12).optional(),
        thinkHistory: z.array(z.object({
          at: z.string().max(64),
          mode: z.enum(["critique", "grant_outline", "methods_plan", "qa", "rebuttal"]),
          title: z.string().max(160),
          modelUsed: z.string().max(80),
          markdown: z.string().max(12_000),
          tokensIn: z.number().optional(),
          tokensOut: z.number().optional(),
        })).max(8).optional(),
      }).optional(),
    });
    const ProjectStageLogBodySchema = z.object({
      stage: ProjectStatusEnum,
      version: z.string().max(60).nullable().optional(),
      venue: z.string().max(120).nullable().optional(),
      note: z.string().min(1).max(2000),
    });
    const ProjectItemBodySchema = z.object({
      itemKey: z.string().min(1).max(180),
      itemKind: z.string().max(32).optional(),
      title: z.string().min(1).max(240),
      url: z.string().max(600).nullable().optional(),
      sourceName: z.string().max(120).nullable().optional(),
      role: z.enum(["evidence", "method", "comparison", "controversy", "inspiration"]).optional(),
      takeaway: z.string().max(1000).nullable().optional(),
    });
    const ProjectItemPatchSchema = z.object({
      role: z.enum(["evidence", "method", "comparison", "controversy", "inspiration"]).optional(),
      takeaway: z.string().max(1000).nullable().optional(),
    });
    const NoteBodySchema = z.object({
      projectId: z.string().max(100).nullable().optional(),
      articleId: z.string().max(140).nullable().optional(),
      articleTitle: z.string().max(240).nullable().optional(),
      noteType: z.enum(["idea", "reading", "grant", "experiment"]).optional(),
      title: z.string().min(1).max(160),
      content: z.string().min(1).max(8000),
      tags: z.array(z.string().max(32)).max(10).optional(),
      pinned: z.boolean().optional(),
    });
    const NotePatchSchema = NoteBodySchema.partial();
    const ProjectThinkBodySchema = z.object({
      mode: z.enum(["critique", "grant_outline", "methods_plan", "qa", "rebuttal"]),
      question: z.string().max(3000).nullable().optional(),
      forceRefresh: z.boolean().optional(),
    });

    const handleWorkspaceThinkStatus = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await getWorkspaceThinkStatus());
    };
    const handleRunProjectThink = async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ProjectThinkBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_think_request" });
      if (!modelCallsEnabled()) {
        return reply.code(400).send({ ok: false, error: "当前未开启 MODEL_CALLS_ENABLED=true，无法运行深度推演。" });
      }
      const { id } = req.params as { id: string };
      const qHash = createHash("sha256").update(parsed.data.question?.trim() ?? "").digest("hex").slice(0, 10);
      const dedupKey = `think:${id}:${parsed.data.mode}:${qHash}${parsed.data.forceRefresh ? `:${Date.now()}` : ""}`;
      const queued = await enqueueEvobioDemandJob({
        kind: "project_think",
        dedupKey,
        projectId: id,
        input: parsed.data,
      });
      return reply.code(queued.ok ? 202 : 500).send(queued);
    };

    const handleGetWorkspace = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as { projectId?: string };
      return reply.send(await queryWorkspaceOverview({ projectId: q.projectId }));
    };
    const handleListWorkspaceProjects = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send({ items: await listWorkspaceProjectChoices() });
    };
    const handleCreateProject = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ProjectBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_project", detail: parsed.error.issues });
      return reply.send({ ok: true, ...(await createWorkspaceProject(parsed.data)) });
    };
    const handlePatchProject = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ProjectPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_project_patch" });
      const { id } = req.params as { id: string };
      const ok = await updateWorkspaceProject(id, parsed.data);
      return reply.code(ok ? 200 : 404).send({ ok });
    };
    const handleDeleteProject = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await deleteWorkspaceProject(id) });
    };
    const handleExportProject = async (
      req: { params: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const out = await exportProjectBrief(id);
      if (!out) return reply.code(404).send({ ok: false, error: "project_not_found" });
      return reply.send({ ok: true, ...out });
    };
    const handleAttachProjectItem = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ProjectItemBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_project_item", detail: parsed.error.issues });
      const { id } = req.params as { id: string };
      const out = await attachItemToProject(id, parsed.data);
      return reply.code(out.ok ? 200 : 404).send(out);
    };
    const handlePatchProjectItem = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ProjectItemPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_item_patch" });
      const { itemId } = req.params as { itemId: string };
      return reply.send({ ok: await updateProjectItem(itemId, parsed.data) });
    };
    const handleDeleteProjectItem = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { itemId } = req.params as { itemId: string };
      return reply.send({ ok: await deleteProjectItem(itemId) });
    };
    const handleCreateNote = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = NoteBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_note", detail: parsed.error.issues });
      return reply.send({ ok: true, ...(await createWorkspaceNote(parsed.data)) });
    };
    const handlePatchNote = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = NotePatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_note_patch" });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await updateWorkspaceNote(id, parsed.data) });
    };
    const handleDeleteNote = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await deleteWorkspaceNote(id) });
    };

    const QuickNoteBodySchema = z.object({
      note: z.string().max(600).nullable().optional(),
    });
    const SyncedAnnotationPatchSchema = z.object({
      source: z.enum(["bookmark", "feedback", "hot", "clip"]),
      key: z.string().min(1).max(200),
      note: z.string().max(1000).nullable().optional(),
    });
    const handleProjectMemberships = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await queryProjectMemberships());
    };
    const handleItemQuickNote = async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = QuickNoteBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_note" });
      const { id } = req.params as { id: string };
      return reply.send(await saveArticleQuickNote(id, parsed.data.note ?? null));
    };
    const handleUpdateSyncedAnnotation = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = SyncedAnnotationPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_annotation" });
      return reply.send(await updateSyncedAnnotation({
        source: parsed.data.source,
        key: parsed.data.key,
        note: parsed.data.note ?? null,
      }));
    };
    const handleTopicsEnrichment = async (
      _req: unknown,
      reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(await loadTopicsEnrichment());
    };
    const handleTopicPool = async (
      req: { params: unknown; query: unknown },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const { slug } = req.params as { slug: string };
      const q = (req.query ?? {}) as { page?: string; limit?: string; q?: string };
      const data = await loadTopicPoolItems(slug, {
        page: q.page ? Number(q.page) : 1,
        limit: parseLimit(q.limit, 24, 40),
        q: q.q,
      });
      if (!data) return reply.code(404).send({ code: "topic_not_found" });
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(data);
    };

    app.get("/api/v1/workspace", handleGetWorkspace);
    app.get("/api/site/evobio/workspace", handleGetWorkspace);
    app.get("/api/v1/workspace/projects", handleListWorkspaceProjects);
    app.get("/api/site/evobio/workspace/projects", handleListWorkspaceProjects);
    app.get("/api/site/evobio/workspace/project-memberships", handleProjectMemberships);
    app.post("/api/site/evobio/workspace/projects", handleCreateProject);
    app.patch("/api/site/evobio/workspace/projects/:id", handlePatchProject);
    app.delete("/api/site/evobio/workspace/projects/:id", handleDeleteProject);
    app.get("/api/v1/workspace/projects/:id/export", handleExportProject);
    app.get("/api/site/evobio/workspace/projects/:id/export", handleExportProject);
    app.post("/api/site/evobio/workspace/projects/:id/items", handleAttachProjectItem);
    app.patch("/api/site/evobio/workspace/items/:itemId", handlePatchProjectItem);
    app.delete("/api/site/evobio/workspace/items/:itemId", handleDeleteProjectItem);
    app.post("/api/site/evobio/workspace/notes", handleCreateNote);
    app.patch("/api/site/evobio/workspace/notes/:id", handlePatchNote);
    app.delete("/api/site/evobio/workspace/notes/:id", handleDeleteNote);
    app.get("/api/v1/workspace/think/status", handleWorkspaceThinkStatus);
    app.get("/api/site/evobio/workspace/think/status", handleWorkspaceThinkStatus);
    const handleAppendProjectStageLog = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ProjectStageLogBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_stage_log", detail: parsed.error.issues });
      const { id } = req.params as { id: string };
      const out = await appendProjectStageLog(id, parsed.data);
      return reply.code(out.ok ? 200 : out.error === "project_not_found" ? 404 : 400).send(out);
    };
    app.post("/api/v1/workspace/projects/:id/stage-log", handleAppendProjectStageLog);
    app.post("/api/site/evobio/workspace/projects/:id/stage-log", handleAppendProjectStageLog);
    app.post("/api/site/evobio/workspace/projects/:id/think", handleRunProjectThink);
    app.get("/api/site/evobio/workspace/projects/:id/radar", async (req: { params: unknown; headers: Record<string, unknown> }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const data = await queryProjectLiveRadar(id);
      if (!data) return reply.code(404).send({ code: "project_not_found" });
      return reply.send(data);
    });
    app.get("/api/site/evobio/workspace/projects/:id/matrix", async (req: { params: unknown; headers: Record<string, unknown> }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const data = await queryProjectEnrichedMatrix(id);
      if (!data) return reply.code(404).send({ code: "project_not_found" });
      return reply.send(data);
    });
    app.get("/api/site/evobio/workspace/projects/:id/bibtex", async (req: { params: unknown; headers: Record<string, unknown> }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const data = await exportProjectBibtex(id);
      if (!data) return reply.code(404).send({ code: "project_not_found" });
      return reply.send({ ok: true, ...data });
    });
    app.post("/api/site/evobio/workspace/items/:itemId/upgrade-preprint", async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { itemId } = req.params as { itemId: string };
      const out = await upgradeProjectPreprintItem(itemId);
      return reply.code(out.ok ? 200 : 400).send(out);
    });
    app.get("/api/site/evobio/workspace/search-materials", async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const q = ((req.query ?? {}) as { q?: string }).q ?? "";
      return reply.send(await searchWorkspaceMaterials(q));
    });
    app.post("/api/site/evobio/workspace/projects/:id/import-doi", async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { doi?: string; role?: string };
      const doi = typeof body.doi === "string" ? body.doi.trim() : "";
      if (!doi) return reply.code(400).send({ ok: false, error: "请输入有效的 DOI" });
      const imported = await importPaperByDoi({ doi, markMustRead: false });
      if (!imported.ok || !imported.articleId) {
        return reply.code(400).send({ ok: false, error: imported.error ?? "DOI 导入失败" });
      }
      const role = body.role === "evidence" || body.role === "method" || body.role === "comparison" || body.role === "controversy" || body.role === "inspiration" ? body.role : "evidence";
      const attached = await attachItemToProject(id, {
        itemKey: imported.articleId,
        itemKind: "paper",
        title: imported.title ?? doi,
        url: `/items/${imported.articleId}`,
        sourceName: imported.journal ?? "DOI 导入",
        role,
      });
      return reply.code(attached.ok ? 200 : 400).send({ ok: attached.ok, articleId: imported.articleId, title: imported.title, error: attached.error });
    });
    app.patch("/api/site/evobio/items/:id/note", handleItemQuickNote);
    app.post("/api/site/evobio/annotations/update", handleUpdateSyncedAnnotation);
    app.get("/api/site/evobio/topics/enrichment", handleTopicsEnrichment);
    app.get("/api/site/evobio/topics/:slug/pool", handleTopicPool);

    // ── V6.0 Interactive Management Routes ────────────────────────────────────────────────
    const handleArchiveMonths = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const items = await queryArchiveMonths();
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send({ years: items });
    };
    const handleJournals = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const items = await listCustomJournals();
      reply.header("Cache-Control", "no-store");
      return reply.send({ items });
    };
    const handleJournalSearch = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = ((req.query ?? {}) as { q?: string }).q ?? "";
      const items = await searchOpenAlexJournals(q);
      reply.header("Cache-Control", "no-store");
      return reply.send({ items });
    };
    const handleAddJournal = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = AddJournalSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "invalid_journal", detail: parsed.error.issues });
      try {
        return reply.send(await addCustomJournal(parsed.data));
      } catch (err) {
        return reply.code(400).send({ code: "invalid_journal", detail: err instanceof Error ? err.message : String(err) });
      }
    };
    const handleDeleteJournal = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await deleteCustomJournal(id) });
    };
    const handlePatchJournal = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PatchJournalSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_journal", detail: parsed.error.issues });
      const { id } = req.params as { id: string };
      try {
        const updated = await updateCustomJournal(id, parsed.data);
        if (!updated) return reply.code(404).send({ code: "journal_not_found" });
        return reply.send(updated);
      } catch (err) {
        return reply.code(400).send({ code: "invalid_journal", detail: err instanceof Error ? err.message : String(err) });
      }
    };
    const handleFetchJournalNow = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send(await fetchCustomJournalNow(id));
    };
    const handleBackfillJournal = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as { years?: number; perYear?: number; async?: boolean };
      if (body.async) {
        const started = await startJournalBackfillAsync(id, {
          years: typeof body.years === "number" ? body.years : 3,
          perYear: typeof body.perYear === "number" ? body.perYear : 500,
        });
        return reply.code(started.ok ? 200 : 400).send({ ...started, async: true });
      }
      return reply.send(await backfillCustomJournalById(id, {
        years: typeof body.years === "number" ? body.years : 3,
        perYear: typeof body.perYear === "number" ? body.perYear : 500,
      }));
    };
    const handleBackfillJournalStatus = async (req: { params: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const { id } = req.params as { id: string };
      return reply.send({ ok: true, job: getJournalBackfillStatus(id) });
    };

    const handleAddSoftware = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = AddSoftwareSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "invalid_software", detail: parsed.error.issues });
      return reply.send(await addCustomSoftware(parsed.data));
    };
    const handlePatchSoftware = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PatchSoftwareSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "invalid_body" });
      const { slug } = req.params as { slug: string };
      const res = await updateSoftwarePackage(slug, parsed.data);
      if (!res.ok) return reply.code(404).send({ code: "not_found" });
      return reply.send(res);
    };
    const handleDeleteSoftware = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { slug } = req.params as { slug: string };
      return reply.send({ ok: await deleteCustomSoftware(slug) });
    };

    const handleLabSearch = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = ((req.query ?? {}) as { q?: string }).q ?? "";
      const items = await searchOpenAlexAuthors(q);
      reply.header("Cache-Control", "no-store");
      return reply.send({ items });
    };
    const handleAddLab = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = AddLabSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "invalid_lab", detail: parsed.error.issues });
      return reply.send(await addCustomFocalLab(parsed.data));
    };
    const handleSyncLab = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { slug } = req.params as { slug: string };
      return reply.send(await syncSingleFocalLab(slug));
    };
    const handleSyncPendingLabs = async (req: { headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const res = await syncFocalLabs(16);
      invalidatePiMatcherCache();
      return reply.send(res);
    };
    const handlePatchLab = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PatchLabSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_lab_patch", detail: parsed.error.issues });
      const { slug } = req.params as { slug: string };
      return reply.send(await updateFocalLab(slug, parsed.data));
    };
    const handleImportLabBibtex = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ImportLabBibtexSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_bibtex", detail: parsed.error.issues });
      const { slug } = req.params as { slug: string };
      return reply.send(await importLabBibtex(slug, parsed.data.bibtex, { replace: Boolean(parsed.data.replace) }));
    };
    const handleRestoreLab = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { slug } = req.params as { slug: string };
      return reply.send(await restoreFocalLab(slug));
    };
    const handleDeleteLab = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { slug } = req.params as { slug: string };
      return reply.send({ ok: await deleteFocalLab(slug) });
    };

    const handleGetPreferences = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      return reply.send(await getPreferencesState());
    };
    const handleAnalyzeStars = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = AnalyzeStarsSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_stars" });
      return reply.send(await analyzeStarredItems(parsed.data.articleIds));
    };
    const handleApplyPreferences = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ApplyPreferencesSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_preferences", detail: parsed.error.issues });
      return reply.send(await applyPreferenceUpdate(parsed.data));
    };
    const handleRollbackPreferences = async (req: { headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await rollbackLastPreferenceUpdate());
    };

    app.get("/api/v1/archive-months", handleArchiveMonths);
    app.get("/api/site/evobio/archive-months", handleArchiveMonths);
    app.get("/api/v1/journals", handleJournals);
    app.get("/api/site/evobio/journals", handleJournals);
    const handleJournalCatalog = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(await queryTrackedJournalCatalog());
    };
    app.get("/api/v1/journals/catalog", handleJournalCatalog);
    app.get("/api/site/evobio/journals/catalog", handleJournalCatalog);
    app.get("/api/v1/journals/search", handleJournalSearch);
    app.get("/api/site/evobio/journals/search", handleJournalSearch);
    app.post("/api/v1/journals", handleAddJournal);
    app.post("/api/site/evobio/journals", handleAddJournal);
    app.delete("/api/v1/journals/:id", handleDeleteJournal);
    app.delete("/api/site/evobio/journals/:id", handleDeleteJournal);
    app.patch("/api/v1/journals/:id", handlePatchJournal);
    app.patch("/api/site/evobio/journals/:id", handlePatchJournal);
    app.post("/api/v1/journals/:id/fetch", handleFetchJournalNow);
    app.post("/api/site/evobio/journals/:id/fetch", handleFetchJournalNow);
    app.post("/api/v1/journals/:id/backfill", handleBackfillJournal);
    app.post("/api/site/evobio/journals/:id/backfill", handleBackfillJournal);
    app.get("/api/v1/journals/:id/backfill-status", handleBackfillJournalStatus);
    app.get("/api/site/evobio/journals/:id/backfill-status", handleBackfillJournalStatus);

    const handleDomainBackfillDefaults = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      return reply.send(await getDomainBackfillDefaults());
    };
    const handleDomainBackfillStart = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
        startYear?: number;
        endYear?: number;
        keywords?: string[] | string;
        journalGroup?: string;
        perYear?: number;
        sort?: string;
      };
      const kwList = Array.isArray(body.keywords)
        ? body.keywords.filter((x): x is string => typeof x === "string")
        : typeof body.keywords === "string"
          ? body.keywords.split(/[\n,，;；]+/)
          : undefined;
      const started = await startDomainHistoryBackfillAsync({
        startYear: body.startYear,
        endYear: body.endYear,
        keywords: kwList,
        journalGroup: body.journalGroup,
        perYear: body.perYear,
        sort: body.sort,
      });
      return reply.code(started.ok ? 200 : 400).send(started);
    };
    const handleDomainBackfillStatus = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      return reply.send({ ok: true, job: getDomainHistoryBackfillStatus() });
    };
    app.get("/api/v1/journals/domain-backfill/defaults", handleDomainBackfillDefaults);
    app.get("/api/site/evobio/journals/domain-backfill/defaults", handleDomainBackfillDefaults);
    app.post("/api/v1/journals/domain-backfill", handleDomainBackfillStart);
    app.post("/api/site/evobio/journals/domain-backfill", handleDomainBackfillStart);
    app.get("/api/v1/journals/domain-backfill/status", handleDomainBackfillStatus);
    app.get("/api/site/evobio/journals/domain-backfill/status", handleDomainBackfillStatus);

    const checkClipQuickAuth = (req: { headers: Record<string, unknown>; ip?: string }): { ok: true } | { ok: false; status: number; code: string } => {
      const clipToken = process.env.EVOBIO_CLIP_TOKEN?.trim();
      if (clipToken) {
        const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
        const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() ?? "";
        const headerToken = typeof req.headers["x-clip-token"] === "string" ? req.headers["x-clip-token"].trim() : "";
        if (safeTokenEquals(bearer, clipToken) || safeTokenEquals(headerToken, clipToken)) return { ok: true };
      }
      return checkWriteAllowed(req);
    };
    const handleListClips = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      return reply.send(await listClips({ kind: q.kind, category: q.category, tag: q.tag, q: q.q, limit: parseLimit(q.limit, 40, 200), offset: parseOffset(q.offset) }));
    };
    const handleCreateClip = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const res = await createOrImportClip({
        url: typeof b.url === "string" ? b.url : null,
        title: typeof b.title === "string" ? b.title : null,
        kind: typeof b.kind === "string" ? b.kind : null,
        sourceName: typeof b.sourceName === "string" ? b.sourceName : null,
        author: typeof b.author === "string" ? b.author : null,
        summary: typeof b.summary === "string" ? b.summary : null,
        contentMd: typeof b.contentMd === "string" ? b.contentMd : null,
        category: typeof b.category === "string" ? b.category : null,
        categories: b.categories,
        tags: b.tags,
        note: typeof b.note === "string" ? b.note : null,
        fetchContent: b.fetchContent !== false,
      });
      return reply.code(res.ok ? 200 : 400).send(res);
    };
    const handleQuickClip = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkClipQuickAuth(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const res = await quickSaveClip({
        url: typeof b.url === "string" ? b.url : null,
        text: typeof b.text === "string" ? b.text : null,
        title: typeof b.title === "string" ? b.title : null,
        note: typeof b.note === "string" ? b.note : null,
        tags: b.tags,
        kind: typeof b.kind === "string" ? b.kind : null,
      });
      return reply.code(res.ok ? 200 : 400).send(res);
    };
    const handleWechatBatchClip = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      if (typeof b.text !== "string" || !b.text.trim()) return reply.code(400).send({ ok: false, error: "missing_text" });
      return reply.send(await importWechatBatch({
        text: b.text,
        tags: b.tags,
        fetchNowLimit: typeof b.fetchNowLimit === "number" ? b.fetchNowLimit : 6,
      }));
    };
    const handleFetchPendingClips = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      return reply.send(await fetchPendingWechatClips(typeof b.limit === "number" ? b.limit : 10));
    };
    const handleImportMarkdownClips = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const rawFiles = Array.isArray(b.files) ? b.files : [];
      const files = rawFiles
        .filter((f): f is { filename: string; content: string } => Boolean(f && typeof f === "object" && typeof (f as Record<string, unknown>).filename === "string" && typeof (f as Record<string, unknown>).content === "string"));
      if (files.length === 0) return reply.code(400).send({ ok: false, error: "missing_files" });
      return reply.send(await importMarkdownClips({
        files,
        kind: b.kind === "ai_chat" ? "ai_chat" : "markdown",
        tags: b.tags,
      }));
    };
    const handlePatchClip = async (req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const updated = await updateClip(id, {
        title: typeof b.title === "string" ? b.title : undefined,
        category: typeof b.category === "string" ? b.category : undefined,
        categories: b.categories,
        tags: b.tags,
        note: b.note === null || typeof b.note === "string" ? (b.note as string | null) : undefined,
        contentMd: b.contentMd === null || typeof b.contentMd === "string" ? (b.contentMd as string | null) : undefined,
      });
      if (!updated) return reply.code(404).send({ ok: false, error: "not_found" });
      return reply.send({ ok: true, item: updated });
    };
    const handleRefetchClip = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const res = await refetchClip(id);
      return reply.code(res.ok ? 200 : 400).send(res);
    };
    const handleDeleteClip = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send({ ok: await deleteClip(id) });
    };

    const handleReclassifyClips = async (req: { body?: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as { mode?: string; limit?: number; onlyGeneral?: boolean };
      if (b.mode === "ai") {
        return reply.send(await aiClassifyClips({ limit: typeof b.limit === "number" ? b.limit : 20, onlyGeneral: Boolean(b.onlyGeneral) }));
      }
      return reply.send(await reclassifyAllClips());
    };
    const handleTranslateSoftware = async (req: { headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await translatePendingSoftwareTexts(25));
    };

    const handleGetClip = async (
      req: { params: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) {
        reply.header("Cache-Control", "no-store");
        return reply.code(guard.status).send({ code: guard.code });
      }
      const { id } = req.params as { id: string };
      const item = await getClipById(id);
      if (!item) {
        reply.header("Cache-Control", "no-store");
        return reply.code(404).send({ ok: false, error: "not_found" });
      }
      reply.header("Cache-Control", process.env.EVOBIO_WRITE_PROTECT === "true" ? "private, no-store" : "private, max-age=120");
      return reply.send({ ok: true, item });
    };

    app.get("/api/v1/clips", handleListClips);
    app.get("/api/site/evobio/clips", handleListClips);
    app.get("/api/v1/clips/:id", handleGetClip);
    app.get("/api/site/evobio/clips/:id", handleGetClip);
    app.post("/api/v1/clips/reclassify", handleReclassifyClips);
    app.post("/api/site/evobio/clips/reclassify", handleReclassifyClips);
    app.post("/api/v1/software/translate", handleTranslateSoftware);
    app.post("/api/site/evobio/software/translate", handleTranslateSoftware);
    app.post("/api/v1/clips", handleCreateClip);
    app.post("/api/site/evobio/clips", handleCreateClip);
    app.post("/api/v1/clips/quick", handleQuickClip);
    app.post("/api/site/evobio/clips/quick", handleQuickClip);
    app.post("/api/site/evobio/clips/import-wechat-batch", handleWechatBatchClip);
    app.post("/api/site/evobio/clips/fetch-pending", handleFetchPendingClips);
    app.post("/api/site/evobio/clips/import-markdown", handleImportMarkdownClips);
    app.patch("/api/site/evobio/clips/:id", handlePatchClip);
    app.post("/api/site/evobio/clips/:id/refetch", handleRefetchClip);
    app.delete("/api/site/evobio/clips/:id", handleDeleteClip);

    app.post("/api/v1/software", handleAddSoftware);
    app.post("/api/site/evobio/software", handleAddSoftware);
    app.patch("/api/v1/software/:slug", handlePatchSoftware);
    app.patch("/api/site/evobio/software/:slug", handlePatchSoftware);
    app.delete("/api/v1/software/:slug", handleDeleteSoftware);
    app.delete("/api/site/evobio/software/:slug", handleDeleteSoftware);

    const GithubAccountSchema = z.object({
      username: z.string().min(1).max(200),
      label: z.string().max(60).nullable().optional(),
      bioOnly: z.boolean().optional(),
      enabled: z.boolean().optional(),
      syncNow: z.boolean().optional(),
    });
    const handleListGithubAccounts = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send({ accounts: await listGithubStarAccounts() });
    };
    const handleAddGithubAccount = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = GithubAccountSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_github_account" });
      const res = await upsertGithubStarAccount(parsed.data);
      if (!res.ok) return reply.code(400).send(res);
      let sync: Awaited<ReturnType<typeof syncGithubStarAccounts>> | null = null;
      if (parsed.data.syncNow !== false) {
        sync = await syncGithubStarAccounts({ username: res.account.username });
      }
      return reply.send({
        ok: true,
        account: res.account,
        sync,
        accounts: await listGithubStarAccounts(),
      });
    };
    const handleDeleteGithubAccount = async (req: { params: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const username = String((req.params as Record<string, string>)?.username ?? "");
      const ok = await deleteGithubStarAccount(username);
      return reply.code(ok ? 200 : 404).send({ ok, accounts: await listGithubStarAccounts() });
    };
    const handleSyncGithubAccounts = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const raw = (req.body ?? {}) as { username?: string };
      try {
        const result = await syncGithubStarAccounts({
          username: typeof raw.username === "string" && raw.username.trim() ? raw.username.trim() : undefined,
        });
        return reply.send({ ...result, accounts: await listGithubStarAccounts() });
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };
    const handleDiscoverGithubTop = async (
      req: { headers: Record<string, unknown>; ip?: string; query?: unknown; body?: unknown },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      try {
        const q = (req.query ?? {}) as Record<string, unknown>;
        const b = (req.body ?? {}) as Record<string, unknown>;
        const force = q.force === "1" || q.force === "true" || b.force === true;
        return reply.send(await syncCuratedGithubTopRepos({ force }));
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };
    app.post("/api/v1/software/discover-github", handleDiscoverGithubTop);
    app.post("/api/site/evobio/software/discover-github", handleDiscoverGithubTop);
    app.get("/api/v1/software/github-accounts", handleListGithubAccounts);
    app.get("/api/site/evobio/software/github-accounts", handleListGithubAccounts);
    app.post("/api/v1/software/github-accounts", handleAddGithubAccount);
    app.post("/api/site/evobio/software/github-accounts", handleAddGithubAccount);
    app.delete("/api/v1/software/github-accounts/:username", handleDeleteGithubAccount);
    app.delete("/api/site/evobio/software/github-accounts/:username", handleDeleteGithubAccount);
    app.post("/api/v1/software/github-accounts/sync", handleSyncGithubAccounts);
    app.post("/api/site/evobio/software/github-accounts/sync", handleSyncGithubAccounts);

    const PromotePiWorkSchema = z.object({
      piName: z.string().min(1).max(160),
      labSlug: z.string().max(120).nullable().optional(),
      title: z.string().min(1).max(800),
      doi: z.string().max(200).nullable().optional(),
      url: z.string().max(800).nullable().optional(),
      journal: z.string().max(240).nullable().optional(),
      year: z.number().int().min(1900).max(2100).nullable().optional(),
      publishedDate: z.string().max(32).nullable().optional(),
      citedByCount: z.number().int().min(0).optional(),
      authors: z.string().max(1200).nullable().optional(),
      abstractSnippet: z.string().max(8000).nullable().optional(),
      topics: z.array(z.string().max(120)).max(20).optional(),
      pubType: z.string().max(80).nullable().optional(),
      isOpenAccess: z.boolean().optional(),
      runInsights: z.boolean().optional(),
    });
    const handlePromotePiWork = async (req: { body: unknown; headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PromotePiWorkSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "invalid_pi_work", detail: parsed.error.issues });
      try {
        const result = await promotePiWorkToLibrary(parsed.data);
        return reply.code(result.ok ? 200 : 400).send(result);
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };
    const handleSyncFigshare = async (req: { headers: Record<string, unknown>; ip?: string }, reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      try {
        return reply.send(await rescanAndSyncFigshareResources());
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };

    app.post("/api/v1/datasets/sync-figshare", handleSyncFigshare);
    app.post("/api/site/evobio/datasets/sync-figshare", handleSyncFigshare);
    app.get("/api/v1/labs/search", handleLabSearch);
    app.get("/api/site/evobio/labs/search", handleLabSearch);
    app.post("/api/v1/labs/works/promote", handlePromotePiWork);
    app.post("/api/site/evobio/labs/works/promote", handlePromotePiWork);
    app.post("/api/v1/labs", handleAddLab);
    app.post("/api/site/evobio/labs", handleAddLab);
    const handleTranslateLab = async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { slug } = req.params as { slug: string };
      const out = await translateLabWorksTitles(slug, 1);
      if (out.labsUpdated > 0) invalidatePiMatcherCache();
      return reply.send({ ok: true, ...out });
    };

    app.post("/api/v1/labs/:slug/sync", handleSyncLab);
    app.post("/api/site/evobio/labs/:slug/sync", handleSyncLab);
    app.post("/api/v1/labs/:slug/import-bibtex", handleImportLabBibtex);
    app.post("/api/site/evobio/labs/:slug/import-bibtex", handleImportLabBibtex);
    app.post("/api/v1/labs/:slug/translate", handleTranslateLab);
    app.post("/api/site/evobio/labs/:slug/translate", handleTranslateLab);
    app.post("/api/v1/labs/sync-pending", handleSyncPendingLabs);
    app.post("/api/site/evobio/labs/sync-pending", handleSyncPendingLabs);
    app.patch("/api/v1/labs/:slug", handlePatchLab);
    app.patch("/api/site/evobio/labs/:slug", handlePatchLab);
    app.post("/api/v1/labs/:slug/restore", handleRestoreLab);
    app.post("/api/site/evobio/labs/:slug/restore", handleRestoreLab);
    app.delete("/api/v1/labs/:slug", handleDeleteLab);
    app.delete("/api/site/evobio/labs/:slug", handleDeleteLab);

    app.get("/api/v1/preferences", handleGetPreferences);
    app.get("/api/site/evobio/preferences", handleGetPreferences);
    app.post("/api/v1/preferences/analyze-stars", handleAnalyzeStars);
    app.post("/api/site/evobio/preferences/analyze-stars", handleAnalyzeStars);
    app.post("/api/v1/preferences/apply", handleApplyPreferences);
    app.post("/api/site/evobio/preferences/apply", handleApplyPreferences);
    app.post("/api/v1/preferences/rollback", handleRollbackPreferences);
    app.post("/api/site/evobio/preferences/rollback", handleRollbackPreferences);

    const handleListBookmarks = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await listBookmarks());
    };
    const handleExportBookmarks = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; type: (v: string) => { send: (v: unknown) => unknown } },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const fmt = q.format === "bibtex" || q.format === "markdown" ? q.format : "json";
      if (fmt === "bibtex") {
        const ids = q.ids ? q.ids.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
        const text = await exportBookmarksText("bibtex", { tag: q.tag, status: q.status, ids });
        reply.header("Content-Disposition", 'attachment; filename="evobioradar-bookmarks.bib"');
        return reply.type("application/x-bibtex; charset=utf-8").send(text);
      }
      if (fmt === "markdown") {
        const ids = q.ids ? q.ids.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
        const text = await exportBookmarksText("markdown", { tag: q.tag, status: q.status, ids });
        reply.header("Content-Disposition", 'attachment; filename="evobioradar-bookmarks.md"');
        return reply.type("text/markdown; charset=utf-8").send(text);
      }
      const bundle = await exportBookmarksBundle();
      reply.header("Content-Disposition", 'attachment; filename="evobioradar-bookmarks.json"');
      return reply.type("application/json; charset=utf-8").send(`${JSON.stringify(bundle, null, 2)}\n`);
    };
    const handlePatchBookmark = async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PatchBookmarkSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_bookmark_meta" });
      const { articleId } = req.params as { articleId: string };
      return reply.send(await updateBookmarkMeta(articleId, parsed.data));
    };
    const handleCardBadges = async (
      req: { query: unknown },
      reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      const q = (req.query ?? {}) as { ids?: string };
      const ids = typeof q.ids === "string" ? q.ids.split(",") : [];
      const data = await queryCardBadges(ids);
      reply.header("Cache-Control", "no-store");
      return reply.send(data);
    };
    const handleWechatStatus = async (
      req: { headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await getWechatPushStatus());
    };
    const handleWechatTest = async (
      req: { headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await sendWechatDailyDigest({ force: true }));
    };
    const handleUpsertBookmark = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = BookmarkItemSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "invalid_bookmark" });
      const normalized = normalizeBookmarkInput(parsed.data);
      if (!normalized) return reply.code(400).send({ code: "invalid_bookmark" });
      const res = await upsertBookmark(normalized);
      if (normalized.id.startsWith("hot-item:")) {
        void enqueueEvobioDemandJob({
          kind: "bookmarks_enrich",
          dedupKey: "bookmarks:enrich:hot",
          maxTranslate: 5,
          maxInsights: 1,
        }).catch(() => {});
      }
      return reply.send(res);
    };
    const handleSyncBookmarks = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = SyncBookmarksSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_bookmarks" });
      const valid = parsed.data.items.map(normalizeBookmarkInput).filter((x): x is NonNullable<typeof x> => x !== null);
      return reply.send(await syncBookmarks(valid));
    };
    const handleDeleteBookmark = async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { articleId } = req.params as { articleId: string };
      return reply.send(await deleteBookmark(articleId));
    };

    const ImportByDoiSchema = z.object({
      doi: z.string().min(5).max(300),
      tags: z.array(z.string().max(32)).max(10).optional(),
      note: z.string().max(1000).nullable().optional(),
      markMustRead: z.boolean().optional(),
    });
    const handleImportBookmarkByDoi = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = ImportByDoiSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "请输入有效的 DOI 号" });
      try {
        const result = await importPaperByDoi(parsed.data);
        return reply.code(result.ok ? 200 : 400).send(result);
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };

    const BatchImportSchema = z.object({
      text: z.string().min(1).max(500_000),
      filename: z.string().max(160).optional(),
      tags: z.array(z.string().max(32)).max(10).optional(),
      markMustRead: z.boolean().optional(),
    });
    const handleBatchImportBookmarks = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = BatchImportSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "请粘贴有效的文献列表或选择 Zotero 导出文件" });
      try {
        return reply.send(await importPapersBatch(parsed.data));
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };

    const handleEnrichBookmarks = async (
      req: { body?: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      try {
        const forceRetry = Boolean(
          req.body && typeof req.body === "object"
            ? (req.body as { forceRetry?: unknown }).forceRetry
            : false,
        );
        return reply.send(await enrichPendingBookmarks({ maxTranslate: 25, maxInsights: 5, promoteHotItems: true, forceRetry }));
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };

    app.get("/api/v1/bookmarks", handleListBookmarks);
    app.get("/api/site/evobio/bookmarks", handleListBookmarks);
    app.post("/api/v1/bookmarks/enrich", handleEnrichBookmarks);
    app.post("/api/site/evobio/bookmarks/enrich", handleEnrichBookmarks);
    app.post("/api/v1/bookmarks/by-doi", handleImportBookmarkByDoi);
    app.post("/api/site/evobio/bookmarks/by-doi", handleImportBookmarkByDoi);
    app.post("/api/v1/bookmarks/batch-import", handleBatchImportBookmarks);
    app.post("/api/site/evobio/bookmarks/batch-import", handleBatchImportBookmarks);
    app.get("/api/v1/bookmarks/export", handleExportBookmarks);
    app.get("/api/site/evobio/bookmarks/export", handleExportBookmarks);
    app.post("/api/v1/bookmarks", handleUpsertBookmark);
    app.post("/api/site/evobio/bookmarks", handleUpsertBookmark);
    app.post("/api/v1/bookmarks/sync", handleSyncBookmarks);
    app.post("/api/site/evobio/bookmarks/sync", handleSyncBookmarks);
    app.delete("/api/v1/bookmarks/:articleId", handleDeleteBookmark);
    app.delete("/api/site/evobio/bookmarks/:articleId", handleDeleteBookmark);
    app.patch("/api/v1/bookmarks/:articleId", handlePatchBookmark);
    app.patch("/api/site/evobio/bookmarks/:articleId", handlePatchBookmark);

    app.get("/api/v1/card-badges", handleCardBadges);
    app.get("/api/site/evobio/card-badges", handleCardBadges);

    app.get("/api/site/evobio/notify/wechat/status", handleWechatStatus);
    app.post("/api/site/evobio/notify/wechat/test", handleWechatTest);
    app.get("/api/site/evobio/notify/wechat/preview", async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const includeWeekly = q.weekly === "1" || q.weekly === "true";
      return reply.send(await previewWechatDailyDigest({ includeWeekly }));
    });

    const CreateReminderSchema = z.object({
      title: z.string().min(1).max(180),
      dueDate: z.string().min(6).max(32),
      category: z.enum(["paper", "grant", "meeting", "experiment", "reminder"]).optional(),
      priority: z.enum(["high", "normal"]).optional(),
      projectId: z.string().max(120).nullable().optional(),
      note: z.string().max(500).nullable().optional(),
    });
    const PatchReminderSchema = z.object({
      title: z.string().min(1).max(180).optional(),
      dueDate: z.string().min(6).max(32).optional(),
      category: z.enum(["paper", "grant", "meeting", "experiment", "reminder"]).optional(),
      priority: z.enum(["high", "normal"]).optional(),
      projectId: z.string().max(120).nullable().optional(),
      note: z.string().max(500).nullable().optional(),
      done: z.boolean().optional(),
    });

    app.get("/api/site/evobio/calendar", async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "private, no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      return reply.send(await queryCalendarOverview({ month: q.month ?? null }));
    });
    app.post("/api/site/evobio/calendar/reminders", async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = CreateReminderSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "参数不合法", detail: parsed.error.issues });
      const res = await createCalendarReminder(parsed.data);
      return reply.code(res.ok ? 200 : 400).send(res);
    });
    app.patch("/api/site/evobio/calendar/reminders/:id", async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      const parsed = PatchReminderSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "参数不合法" });
      const res = await updateCalendarReminder(id, parsed.data);
      return reply.code(res.ok ? 200 : 400).send(res);
    });
    app.delete("/api/site/evobio/calendar/reminders/:id", async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send(await deleteCalendarReminder(id));
    });

    // ── V8.0 Console, Token Governance, Cross-Species Links & Grant Synthesis ─────────────
    const handleBriefing = async (_req: unknown, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(await queryTodayBriefing());
    };
    const handleCrossLinks = async (req: { query: unknown }, reply: { header: (k: string, v: string) => unknown; send: (v: unknown) => unknown }) => {
      const q = (req.query ?? {}) as { limit?: string };
      reply.header("Cache-Control", CACHE_CONTROL);
      return reply.send(await queryCrossSpeciesOpportunities(parseLimit(q.limit, 10, 24)));
    };
    const handleConsoleOverview = async (
      req: { query: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const q = (req.query ?? {}) as { days?: string };
      return reply.send(await queryConsoleOverview(parseLimit(q.days, 7, 30)));
    };
    const handleConsoleFetchSource = async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { id } = req.params as { id: string };
      return reply.send(await fetchAnySourceNow(id));
    };
    const handleConsolePatchSource = async (
      req: { params: unknown; body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = PatchSourceSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_body" });
      const { id } = req.params as { id: string };
      let enabled = parsed.data.enabled;
      let intervalMinutes = parsed.data.intervalMinutes;
      let ok = false;
      if (enabled !== undefined) {
        const res = await toggleSourceEnabled(id, enabled);
        ok = res.ok;
      }
      if (intervalMinutes !== undefined) {
        const res = await updateSourceInterval(id, intervalMinutes);
        ok = ok || res.ok;
        intervalMinutes = res.intervalMinutes;
      }
      return reply.send({ ok, enabled, intervalMinutes });
    };
    const handleConsoleBudget = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = UpdateBudgetSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_budget", detail: parsed.error.issues });
      return reply.send(await updateServiceBudget(parsed.data.service, parsed.data));
    };
    const handleGenerateItemInsights = async (
      req: { params: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      if (!modelCallsEnabled()) {
        return reply.code(400).send({ ok: false, error: "当前未开启 MODEL_CALLS_ENABLED=true，无法调用大模型生成拆解。" });
      }
      const { id } = req.params as { id: string };
      try {
        const queued = await enqueueEvobioDemandJob({
          kind: "insights",
          dedupKey: `insights:${id}`,
          articleId: id,
        });
        return reply.code(queued.ok ? 202 : 500).send(queued);
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };
    const handleSynthesis = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = SynthesisRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_synthesis", detail: parsed.error.issues });
      try {
        if (parsed.data.mode === "deterministic" || !modelCallsEnabled()) {
          return reply.send(await synthesizeResearchGaps(parsed.data));
        }
        const synHash = createHash("sha256")
          .update(JSON.stringify({
            sourceType: parsed.data.sourceType,
            sourceValue: parsed.data.sourceValue ?? "",
            ids: [...(parsed.data.articleIds ?? [])].sort(),
            limit: parsed.data.limit ?? 15,
          }))
          .digest("hex")
          .slice(0, 12);
        const queued = await enqueueEvobioDemandJob({
          kind: "synthesis",
          dedupKey: `synthesis:${synHash}`,
          input: parsed.data,
        });
        return reply.code(queued.ok ? 202 : 500).send(queued);
      } catch (err) {
        return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) });
      }
    };
    const handleGetEvobioJob = async (
      req: { params: unknown; headers: Record<string, unknown> },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkPrivateReadAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const { jobId } = req.params as { jobId: string };
      const out = await getEvobioDemandJobStatus(jobId);
      return reply.code(out.httpStatus).send(out);
    };

    const handleConsoleBulkPause = async (
      req: { body: unknown; headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      const parsed = BulkPauseSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "invalid_scope" });
      return reply.send(await bulkPauseSources(parsed.data.scope));
    };

    const handleConsoleBulkResume = async (
      req: { headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await bulkResumeJournalSources());
    };
    const handleConsoleRecomputeTrends = async (
      req: { headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await recomputeResearchTrends());
    };
    const handleConsoleReleaseReceipts = async (
      req: { headers: Record<string, unknown>; ip?: string },
      reply: { code: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown; send: (v: unknown) => unknown },
    ) => {
      reply.header("Cache-Control", "no-store");
      const guard = checkWriteAllowed(req);
      if (!guard.ok) return reply.code(guard.status).send({ code: guard.code });
      return reply.send(await releaseAllUnknownReceipts());
    };

    app.get("/api/site/evobio/write-session", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const isProtected = process.env.EVOBIO_WRITE_PROTECT === "true";
      const expected = resolveAdminWriteToken({ adminToken: getAdminWriteToken(), ingestToken: getIngestToken() });
      const authorized = !isProtected || (expected.length >= 16 && isTokenOrSessionAuthorized(req.headers as Record<string, unknown>, expected));
      return reply.send({ protected: isProtected, authorized });
    });
    app.post("/api/site/evobio/write-session", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const expected = resolveAdminWriteToken({ adminToken: getAdminWriteToken(), ingestToken: getIngestToken() });
      if (expected.length < 16) return reply.code(403).send({ ok: false, code: "write_token_unconfigured" });
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const token = typeof b.token === "string" ? b.token.trim() : "";
      if (!safeTokenEquals(token, expected)) return reply.code(401).send({ ok: false, code: "unauthorized" });
      const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      reply.header(
        "Set-Cookie",
        `${WRITE_SESSION_COOKIE}=${makeWriteSessionValue(expected)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`,
      );
      return reply.send({ ok: true });
    });
    app.delete("/api/site/evobio/write-session", async (_req, reply) => {
      reply.header("Cache-Control", "no-store");
      reply.header("Set-Cookie", `${WRITE_SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
      return reply.send({ ok: true });
    });

    app.get("/api/v1/briefing", handleBriefing);
    app.get("/api/site/evobio/briefing", handleBriefing);
    app.get("/api/site/evobio/quiet-radar", async (_req, reply) => {
      reply.header("Cache-Control", "public, max-age=120");
      return reply.send(await queryQuietDailyRadar());
    });
    app.get("/api/v1/cross-links", handleCrossLinks);
    app.get("/api/site/evobio/cross-links", handleCrossLinks);
    app.get("/api/site/evobio/console", handleConsoleOverview);
    app.post("/api/site/evobio/console/sources/bulk-pause", handleConsoleBulkPause);
    app.post("/api/site/evobio/console/sources/bulk-resume", handleConsoleBulkResume);
    app.post("/api/site/evobio/console/actions/recompute-trends", handleConsoleRecomputeTrends);
    app.post("/api/site/evobio/console/actions/release-unknown-receipts", handleConsoleReleaseReceipts);
    app.post("/api/site/evobio/console/sources/:id/fetch", handleConsoleFetchSource);
    app.patch("/api/site/evobio/console/sources/:id", handleConsolePatchSource);
    app.post("/api/site/evobio/console/budgets", handleConsoleBudget);
    app.post("/api/site/evobio/items/:id/insights", handleGenerateItemInsights);
    app.post("/api/site/evobio/synthesis/generate", handleSynthesis);
    app.get("/api/site/evobio/jobs/:jobId", handleGetEvobioJob);
  },
  agent: {
    abilities: [
      {
        path: "/evobio/labs",
        title: "重点实验室与研究脉络",
        ask: "进化生物学、鲑科 WGD、性别演化与生信算法领域重点实验室的研究历史脉络是什么？",
        etagPrefix: "evobio-labs",
        cacheControl: CACHE_CONTROL,
        answer: async () => {
          const data = await queryFocalLabs();
          return [
            "# EvoBioRadar · 重点实验室脉络",
            "",
            ...data.items.map(
              (l) => `- **${l.piName}** (${l.labName}, ${l.institution}) · works=${l.worksCount}, cited=${l.citedByCount} · ${l.focusAreas.join(", ")}`,
            ),
          ].join("\n");
        },
        mcp: {
          tool: "get_labs",
          use: "for curated focal labs, PIs, and chronological research trajectories from OpenAlex",
          description: "List focal evolutionary biology and bioinformatics labs/PIs, optionally returning one lab's 3-era chronological trajectory and matched local papers.",
          input: z.object({
            domain: z.enum(["all", ...FOCAL_LAB_DOMAIN_KEYS]).optional(),
            lab: z.string().optional(),
          }),
          run: async (args) => {
            const data = await queryFocalLabs({
              domain: args.domain ? String(args.domain) : undefined,
              lab: args.lab ? String(args.lab) : undefined,
            });
            const text = data.selectedLab
              ? `${data.selectedLab.piName} (${data.selectedLab.institution}) works=${data.selectedLab.worksCount} cited=${data.selectedLab.citedByCount}`
              : data.items.map((l) => `- ${l.piName} (${l.institution}) [${l.domain}] cited=${l.citedByCount}`).join("\n");
            return { text: text || "暂无实验室数据", structured: data as unknown as Record<string, unknown> };
          },
        },
      },
      {
        path: "/evobio/calibration",
        title: "阅读反馈与权重校准",
        ask: "基于个人阅读反馈的精选准确率、信源信噪比和推荐阈值是什么？",
        etagPrefix: "evobio-calibration",
        cacheControl: "no-store",
        answer: async () => {
          const data = await queryCalibrationReport({ limit: 15 });
          return [
            "# EvoBioRadar · 反馈校准报告",
            "",
            `- 已标注样本：${data.totalFeedback}（有效正/负样本：${data.decisiveCount}）`,
            `- 当前门槛（T1_5=${data.currentThresholds.T1_5}）：Precision=${data.confusion.precision.toFixed(2)}, Recall=${data.confusion.recall.toFixed(2)}, F1=${data.confusion.f1.toFixed(2)}`,
            `- 推荐门槛：T1=${data.recommendedThresholds.T1} / T1_5=${data.recommendedThresholds.T1_5} / T2=${data.recommendedThresholds.T2}（${data.recommendedThresholds.reason}）`,
            `- 补全覆盖：${data.enrichmentCoverage.enrichedCount}/${data.enrichmentCoverage.totalPapers}（OA 全文：${data.enrichmentCoverage.oaFulltextCount}）`,
          ].join("\n");
        },
        mcp: {
          tool: "get_calibration",
          use: "for reader feedback counts, SelectBench calibration metrics, recommended thresholds, and source SNR",
          description: "Return reader feedback summary, threshold sweep metrics, source SNR ranking, topic weight suggestions, and enrichment coverage.",
          input: z.object({
            limit: z.number().int().min(1).max(80).optional(),
          }),
          run: async (args) => {
            const data = await queryCalibrationReport({ limit: Number(args.limit ?? 20) });
            const text =
              `feedback=${data.totalFeedback} (decisive=${data.decisiveCount}) ` +
              `P=${data.confusion.precision.toFixed(2)} R=${data.confusion.recall.toFixed(2)} F1=${data.confusion.f1.toFixed(2)} ` +
              `rec=${data.recommendedThresholds.T1}/${data.recommendedThresholds.T1_5}/${data.recommendedThresholds.T2} ` +
              `enriched=${data.enrichmentCoverage.enrichedCount}/${data.enrichmentCoverage.totalPapers} oa=${data.enrichmentCoverage.oaFulltextCount}`;
            return { text, structured: data as unknown as Record<string, unknown> };
          },
        },
      },
      {
        path: "/evobio/trends",
        title: "科研趋势与新兴方向",
        ask: "近期进化生物学与生信领域有哪些快速增长或新兴的研究主题？",
        etagPrefix: "evobio-trends",
        cacheControl: CACHE_CONTROL,
        answer: async () => {
          const data = await queryTrends({ limit: 20 });
          return [
            "# EvoBioRadar · 科研趋势榜",
            "",
            ...data.items.map(
              (t) => `- [${t.status}] **${t.name}**（30d=${t.count30d} / 基线=${t.monthlyBaseline.toFixed(1)}，G_adj=${t.growthGAdj.toFixed(2)}，独立团队=${t.independentTeams30d}）`,
            ),
          ].join("\n");
        },
        mcp: {
          tool: "get_trends",
          use: "for emerging research direction growth rates, burst detection, and independent team filtering",
          description: "List curated and dynamically discovered evolutionary biology research topics ranked by field-normalized growth rate and independent lab count.",
          input: z.object({
            status: z.enum(["all", "surging", "growing", "emerging", "single_lab_spike", "stable", "cooling", "low_base"]).optional(),
            source: z.enum(["all", "curated", "discovered"]).optional(),
            topic: z.string().optional(),
            limit: z.number().int().min(1).max(80).optional(),
          }),
          run: async (args) => {
            const data = await queryTrends({
              status: args.status ? String(args.status) : undefined,
              source: args.source ? String(args.source) : undefined,
              topic: args.topic ? String(args.topic) : undefined,
              limit: Number(args.limit ?? 20),
            });
            const text =
              data.items
                .map((t) => `- [${t.status}] ${t.name} (30d=${t.count30d}, base=${t.monthlyBaseline.toFixed(1)}, G_adj=${t.growthGAdj.toFixed(2)}, teams=${t.independentTeams30d})`)
                .join("\n") || "暂无趋势数据";
            return { text, structured: data as unknown as Record<string, unknown> };
          },
        },
      },
      {
        path: "/evobio/trends/network",
        title: "研究主题共现与方法扩散网络",
        ask: "哪些研究主题经常交叉出现？哪些生信方法正在跨物种扩散？",
        etagPrefix: "evobio-trend-network",
        cacheControl: CACHE_CONTROL,
        answer: async () => {
          const data = await queryTrendNetwork({ limitNodes: 16, limitEdges: 24 });
          return [
            "# EvoBioRadar · 主题共现与方法扩散",
            "",
            "## 主题共现边",
            ...data.edges.map((e) => `- ${e.topicA} ↔ ${e.topicB}（90d=${e.weight90d}, 30d=${e.weight30d}）`),
            "",
            "## 方法跨类群扩散",
            ...data.methodDiffusion.map((m) => `- **${m.name}**（提及 ${m.mentionCount}，覆盖 ${m.taxonCount} 类群：${m.taxa.join(", ") || "-"}）`),
          ].join("\n");
        },
        mcp: {
          tool: "get_trend_network",
          use: "for topic co-occurrence graphs and cross-taxon bioinformatics method diffusion",
          description: "Return the topic co-occurrence network (nodes/edges) and bioinformatics tools diffusing across taxon groups.",
          input: z.object({
            limitNodes: z.number().int().min(4).max(40).optional(),
            limitEdges: z.number().int().min(4).max(100).optional(),
          }),
          run: async (args) => {
            const data = await queryTrendNetwork({
              limitNodes: Number(args.limitNodes ?? 18),
              limitEdges: Number(args.limitEdges ?? 36),
            });
            const text =
              [
                ...data.edges.slice(0, 15).map((e) => `- ${e.topicA} <-> ${e.topicB} (90d=${e.weight90d}, 30d=${e.weight30d})`),
                ...data.methodDiffusion.slice(0, 10).map((m) => `- method ${m.name}: taxa=${m.taxa.join(",") || "none"} mentions=${m.mentionCount}`),
              ].join("\n") || "暂无网络数据";
            return { text, structured: data as unknown as Record<string, unknown> };
          },
        },
      },
      {
        path: "/evobio/my-research",
        title: "个人研究推荐",
        ask: "近期有哪些与我个人研究高度相关或具跨领域启发价值的论文？",
        etagPrefix: "evobio-my-research",
        cacheControl: CACHE_CONTROL,
        answer: async () => {
          const data = await queryMyResearch({ limit: 15 });
          return [
            "# EvoBioRadar · 我的研究推荐",
            "",
            ...data.items.map(
              (i) => `- [${i.strategy}] **${i.title}**（科学价值 ${i.scientificScore ?? "-"} / 个人相关 ${i.relevanceScore}）${i.matchedTopics.length ? ` · 专题：${i.matchedTopics.join("、")}` : ""}\n  ${i.url}`,
            ),
          ].join("\n");
        },
        mcp: {
          tool: "get_my_research",
          use: "for personal-relevance research recommendations separated from scientific value",
          description: "List evolutionary biology papers ranked by independent personal relevance and cross-disciplinary inspiration.",
          input: z.object({
            strategy: z.enum(["all", "focus", "frontier", "method", "cross_disciplinary", "data_resource"]).optional(),
            limit: z.number().int().min(1).max(50).optional(),
          }),
          run: async (args) => {
            const data = await queryMyResearch({ strategy: String(args.strategy ?? "all"), limit: Number(args.limit ?? 15) });
            const text = data.items.map((i) => `- [${i.strategy}] ${i.title} (sci=${i.scientificScore ?? "-"}, rel=${i.relevanceScore}) ${i.url}`).join("\n") || "暂无推荐条目";
            return { text, structured: data as unknown as Record<string, unknown> };
          },
        },
      },
      {
        path: "/evobio/software",
        title: "生信软件追踪",
        ask: "重点追踪的生信软件最近发布了哪些新版本？",
        etagPrefix: "evobio-software",
        cacheControl: CACHE_CONTROL,
        answer: async () => {
          const data = await querySoftware({ mode: "watched", limit: 30 });
          return [
            "# EvoBioRadar · 生信软件追踪",
            "",
            ...data.items.map(
              (s) => `- **${s.name}**${s.latestVersion ? ` ${s.latestVersion}` : ""}${s.repo ? ` (${s.repo})` : ""}${s.latestReleaseAt ? ` · ${s.latestReleaseAt.slice(0, 10)}` : ""}\n  ${s.description ?? ""}`,
            ),
          ].join("\n");
        },
        mcp: {
          tool: "get_software",
          use: "for tracked bioinformatics software releases and newly discovered repositories",
          description: "List watched bioinformatics software packages, latest versions, and newly discovered repos from papers.",
          input: z.object({
            mode: z.enum(["watched", "discovered", "all"]).optional(),
            category: z.string().optional(),
            limit: z.number().int().min(1).max(100).optional(),
          }),
          run: async (args) => {
            const data = await querySoftware({ mode: String(args.mode ?? "watched"), category: args.category ? String(args.category) : undefined, limit: Number(args.limit ?? 30) });
            const text = data.items.map((s) => `- ${s.name} ${s.latestVersion ?? ""} (${s.repo ?? s.ecosystem})`).join("\n") || "暂无软件记录";
            return { text, structured: data as unknown as Record<string, unknown> };
          },
        },
      },
      {
        path: "/evobio/datasets",
        title: "公共数据资源",
        ask: "近期有哪些新发布的参考基因组或组学数据资源？",
        etagPrefix: "evobio-datasets",
        cacheControl: CACHE_CONTROL,
        answer: async () => {
          const data = await queryDataResources({ limit: 25 });
          return [
            "# EvoBioRadar · 公共数据资源",
            "",
            ...data.items.map((d) => `- [${d.repository}] **${d.accession ?? d.resourceType}** ${d.title}\n  ${d.url}`),
          ].join("\n");
        },
        mcp: {
          tool: "get_datasets",
          use: "for newly released genomes, BioProjects, GEO, ENA, Zenodo, Dryad and Figshare datasets",
          description: "List newly discovered public genome assemblies and multi-omics data resources.",
          input: z.object({
            repository: z.string().optional(),
            taxon: z.string().optional(),
            limit: z.number().int().min(1).max(80).optional(),
          }),
          run: async (args) => {
            const data = await queryDataResources({ repository: args.repository ? String(args.repository) : undefined, taxon: args.taxon ? String(args.taxon) : undefined, limit: Number(args.limit ?? 25) });
            const text = data.items.map((d) => `- [${d.repository}] ${d.accession ?? ""} ${d.title} ${d.url}`).join("\n") || "暂无数据资源";
            return { text, structured: data as unknown as Record<string, unknown> };
          },
        },
      },
    ],
  },
});
