// Shared DTO types between modules/evobio backend, API and web views.

export type RelevanceStrategy =
  | "focus"
  | "frontier"
  | "method"
  | "cross_disciplinary"
  | "data_resource"
  | "general";

export type VersionStatus =
  | "preprint_only"
  | "published"
  | "preprint_and_published"
  | "software_release"
  | "community"
  | "unknown";

export type FeedbackLabel = "must_read" | "useful" | "neutral" | "noise";
export type GoldDecision = "select" | "either" | "reject";

export interface PaperEnrichmentInfo {
  enrichmentStatus: string;
  crossrefPreprintDoi: string | null;
  crossrefPublishedDoi: string | null;
  openalexId: string | null;
  citedByCount: number | null;
  referencedWorksCount: number | null;
  correspondingOrcid: string | null;
  authorTeamId: string | null;
  institutionName: string | null;
  institutionRor: string | null;
  institutionCountry: string | null;
  oaTopics: string[];
  pmcid: string | null;
  hasOaFulltext: boolean;
  oaSectionsFound: string[];
  enrichedAt: string | null;
}

export interface ReadingFeedbackSummary {
  label: FeedbackLabel;
  goldDecision: GoldDecision;
  note: string | null;
  updatedAt: string;
}

export interface ReadingFeedbackItem {
  articleId: string;
  title: string;
  url: string;
  sourceName: string;
  label: FeedbackLabel;
  goldDecision: GoldDecision;
  note: string | null;
  scientificScore: number | null;
  relevanceScore: number | null;
  matchedTopics: string[];
  category: string | null;
  updatedAt: string;
}

export interface ThresholdSweepPoint {
  threshold: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  f1: number;
  selectedRate: number;
}

export interface SourceSnrItem {
  sourceId: string;
  sourceName: string;
  total: number;
  positive: number;
  negative: number;
  neutral: number;
  snr: number;
}

export interface TopicWeightSuggestion {
  slug: string;
  label: string;
  positive: number;
  negative: number;
  total: number;
  positiveRate: number;
  currentWeight: number;
  suggestedDelta: number;
  suggestedWeight: number;
}

export interface CalibrationOverrides {
  topicWeightDeltas: Record<string, number>;
  focalTaxaDelta: number;
  customKeywords?: string[];
  customTaxa?: string[];
  recommendedT1: number | null;
  recommendedT1_5: number | null;
  recommendedT2: number | null;
  feedbackCount: number;
  appliedAt: string | null;
  updatedAt: string | null;
}

export interface PreferenceHistoryEntry {
  id: number;
  source: string;
  starredCount: number;
  appliedDeltas: Record<string, number>;
  customKeywords: string[];
  customTaxa: string[];
  note: string | null;
  createdAt: string;
}

export interface StarredTopicNudge {
  slug: string;
  label: string;
  starHits: number;
  currentDelta: number;
  stepDelta: number;
  nextDelta: number;
  currentWeight: number;
  nextWeight: number;
}

export interface SuggestedLabCandidate {
  name: string;
  count: number;
  kind: "institution" | "author";
  sampleTitle: string;
}

export interface StarPreferenceAnalysisResponse {
  analyzedCount: number;
  requestedStarCount: number;
  topTopics: StarredTopicNudge[];
  suggestedKeywords: string[];
  suggestedLabs: SuggestedLabCandidate[];
  topTaxa: Array<{ taxon: string; count: number }>;
  currentCustomKeywords: string[];
  currentCustomTaxa: string[];
}

export interface PreferencesStateResponse {
  overrides: CalibrationOverrides;
  history: PreferenceHistoryEntry[];
}

export interface OpenAlexAuthorSearchHit {
  openalexAuthorId: string;
  displayName: string;
  orcid: string | null;
  institutionName: string | null;
  institutionRor: string | null;
  country: string | null;
  worksCount: number;
  citedByCount: number;
  hIndex: number | null;
}

export type CustomJournalMode = "epmc_issn" | "crossref_issn" | "openalex_issn" | "rss";

export interface CustomJournalItem {
  id: string;
  sourceId: string;
  name: string;
  issn: string | null;
  feedUrl: string | null;
  mode: CustomJournalMode;
  tier: string;
  enabled: boolean;
  health: string;
  lastOkAt: string | null;
  articleCount?: number;
  createdAt: string;
  fetchStatus?: {
    status: string;
    found: number;
    created: number;
    fallbackUsed?: CustomJournalMode;
    error?: string;
  };
}

export interface JournalSearchHit {
  name: string;
  issn: string | null;
  homepage: string | null;
  worksCount: number;
  publisher: string | null;
}

export interface ArchiveMonthGroup {
  year: number;
  total: number;
  months: Array<{ month: number; count: number }>;
}

export interface CalibrationReportResponse {
  totalFeedback: number;
  decisiveCount: number;
  countsByLabel: Record<FeedbackLabel, number>;
  currentThresholds: { T1: number; T1_5: number; T2: number };
  confusion: {
    tp: number;
    fp: number;
    fn: number;
    tn: number;
    precision: number;
    recall: number;
    f1: number;
  };
  sweep: ThresholdSweepPoint[];
  recommendedThresholds: {
    ready: boolean;
    T1: number;
    T1_5: number;
    T2: number;
    bestThreshold: number;
    reason: string;
  };
  sourceSnr: SourceSnrItem[];
  topicSuggestions: TopicWeightSuggestion[];
  activeOverrides: CalibrationOverrides;
  enrichmentCoverage: {
    totalPapers: number;
    enrichedCount: number;
    oaFulltextCount: number;
  };
  recentFeedback: ReadingFeedbackItem[];
}

export interface ResearchInsights {
  coreQuestion: string;
  theoryBackground: string;
  keyHypothesis: string;
  studyDesign: string;
  coreFindings: string;
  innovation: string;
  evidenceBoundary: string;
  limitations: string;
  methodTransfer: string;
  openQuestions: string;
  abstractOnly: boolean;
}

export interface MyResearchItem {
  articleId: string;
  title: string;
  summary: string | null;
  category: string | null;
  tags: string[];
  sourceName: string;
  url: string;
  publishedAt: string | null;
  scientificScore: number | null;
  relevanceScore: number;
  strategy: RelevanceStrategy;
  matchedTopics: string[];
  crossDomainBridge: string | null;
  connectionNote: string | null;
  isPreprint: boolean;
  doi: string | null;
  journal: string | null;
  hasInsights: boolean;
  feedbackLabel?: FeedbackLabel | null;
}

export interface MyResearchResponse {
  strategy: RelevanceStrategy | "all";
  counts: Record<RelevanceStrategy, number>;
  items: MyResearchItem[];
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export interface SoftwarePackageItem {
  slug: string;
  name: string;
  category: string;
  repo: string | null;
  homepage: string | null;
  ecosystem: string;
  description: string | null;
  descriptionZh?: string | null;
  watched: boolean;
  sourceId: string | null;
  latestVersion: string | null;
  latestReleaseAt: string | null;
  latestReleaseUrl: string | null;
  latestReleaseSummary: string | null;
  latestReleaseSummaryZh?: string | null;
  latestArticleId: string | null;
  discoveredFromArticleId: string | null;
  mentionCount: number;
  starredBy?: string[];
  githubStars?: number | null;
  language?: string | null;
  discoverySource?: "watchlist" | "github_star" | "github_curated" | "discovered" | string | null;
  pushedAt?: string | null;
  isCoreDomain?: boolean;
}

export interface GithubStarAccountItem {
  username: string;
  label: string | null;
  bioOnly: boolean;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastTotalStars: number;
  lastImportedCount: number;
  lastError: string | null;
}

export type SoftwareListMode =
  | "watched"
  | "recent_releases"
  | "github_top"
  | "github_stars"
  | "discovered"
  | "all";

export interface SoftwareListResponse {
  mode: SoftwareListMode;
  category: string | "all";
  categories: Array<{ key: string; label: string }>;
  items: SoftwarePackageItem[];
  githubAccounts?: GithubStarAccountItem[];
  counts?: Record<SoftwareListMode, number>;
  recentReleases?: SoftwarePackageItem[];
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export interface DataResourceItem {
  id: string;
  articleId: string | null;
  accession: string | null;
  repository: string;
  resourceType: string;
  title: string;
  titleZh?: string | null;
  organism: string | null;
  taxonGroup: string;
  url: string;
  summary: string | null;
  relevanceNote: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  relevanceScore?: number | null;
  scientificScore?: number | null;
  articleTitle?: string | null;
}

export interface DataResourcesResponse {
  repository: string | "all";
  taxon: string | "all";
  resourceType: string | "all";
  items: DataResourceItem[];
  counts?: {
    total: number;
    focus: number;
    byRepo: Record<string, number>;
    byType: Record<string, number>;
  };
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export interface PaperVersionItem {
  articleId: string;
  title: string;
  originalTitle?: string | null;
  sourceName: string;
  url: string;
  doi: string | null;
  pmid: string | null;
  journal: string | null;
  versionStatus: VersionStatus;
  isPreprint: boolean;
  preprintDoi: string | null;
  publishedDoi: string | null;
  linkedArticleId: string | null;
  linkedTitle: string | null;
  preprintDate: string | null;
  onlineDate: string | null;
  indexedDate: string | null;
  firstSeenAt: string;
  evidenceScope: string;
  hasInsights: boolean;
  scientificScore?: number | null;
  relevanceScore?: number | null;
  isStarred?: boolean;
  feedbackLabel?: FeedbackLabel | null;
  feedbackNote?: string | null;
  lagDays?: number | null;
}

export interface PaperVersionsResponse {
  status: string;
  counts: Record<string, number>;
  items: PaperVersionItem[];
  radar?: {
    upgradedRecent30d: number;
    starredUpgraded: number;
    avgLagDays: number | null;
    trackedPreprints: number;
  };
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export type TrendStatus =
  | "surging"
  | "growing"
  | "emerging"
  | "single_lab_spike"
  | "stable"
  | "cooling"
  | "low_base";

export type TrendHorizonKey = "1m" | "6m" | "1y" | "2y";

export interface TrendRollingCounts {
  d30: number;
  prev90: number;
  m6: number;
  prev6m: number;
  y1: number;
  prev1y: number;
  y2: number;
  prev2y: number;
  asOf?: string;
}

export type TrendCocoonSignal =
  | "global_confirmed"
  | "preprint_leading"
  | "local_bias_only"
  | "global_blindspot"
  | "aligned_quiet";

export interface TrendCocoonInfo {
  signal: TrendCocoonSignal;
  label: string;
  detail: string;
  localGAdj: number;
  globalGAdj: number;
  globalCount30d: number;
  globalGrowthFold: number;
}

export interface TrendHorizonMetric {
  horizon: TrendHorizonKey;
  label: string;
  currentCount: number;
  previousCount: number;
  growthFold: number;
  growthPct: number;
  growthG: number;
  dataSource: "local" | "openalex_baseline" | "openalex_rolling" | "fused";
  insufficientHistory?: boolean;
  historyCoverageRatio?: number;
}

export interface TrendHorizonBlock {
  horizon: TrendHorizonKey;
  label: string;
  windowLabel: string;
  topTopics: Array<{
    slug: string;
    name: string;
    status: TrendStatus;
    currentCount: number;
    previousCount: number;
    growthFold: number;
    growthPct: number;
    growthG: number;
    dataSource: "local" | "openalex_baseline" | "openalex_rolling" | "fused";
  }>;
}

export interface ResearchTrendItem {
  slug: string;
  name: string;
  nameEn: string | null;
  source: "curated" | "discovered";
  description: string | null;
  count7d: number;
  count30d: number;
  countPrev90: number;
  count90d: number;
  count365d: number;
  monthlyBaseline: number;
  growthFold: number;
  growthG: number;
  growthGAdj: number;
  burstScore: number;
  independentTeams30d: number;
  taxonSpread30d: number;
  taxa30d: string[];
  status: TrendStatus;
  sampleArticleIds: string[];
  sampleArticles?: Array<{
    articleId: string;
    title: string;
    url: string;
    publishedAt: string | null;
    isPreprint: boolean;
    journal: string | null;
  }>;
  horizons?: Record<TrendHorizonKey, TrendHorizonMetric>;
  localHorizons?: Record<TrendHorizonKey, TrendHorizonMetric>;
  globalHorizons?: Record<TrendHorizonKey, TrendHorizonMetric> | null;
  cocoon?: TrendCocoonInfo | null;
  yearlyCounts?: Record<string, number>;
  updatedAt: string;
}

export interface TrendNetworkNode {
  slug: string;
  name: string;
  source: "curated" | "discovered";
  status: TrendStatus;
  count30d: number;
  count90d: number;
  growthGAdj: number;
  taxonSpread30d: number;
}

export interface TrendNetworkEdge {
  topicA: string;
  topicB: string;
  weight30d: number;
  weight90d: number;
  weight365d: number;
  sharedTaxa: string[];
  sampleArticleIds: string[];
}

export interface MethodDiffusionItem {
  slug: string;
  name: string;
  category: string;
  repo: string | null;
  homepage: string | null;
  latestVersion: string | null;
  mentionCount: number;
  taxonCount: number;
  taxa: string[];
  topics: string[];
}

export interface TrendsResponse {
  status: TrendStatus | "all";
  source: "curated" | "discovered" | "all";
  horizon: TrendHorizonKey;
  poolScope?: "unbiased_core";
  horizonBlocks: TrendHorizonBlock[];
  selectedTopic: ResearchTrendItem | null;
  counts: Record<TrendStatus, number>;
  updatedAt: string | null;
  items: ResearchTrendItem[];
}

export type FocalLabDomain =
  | "wgd_fish"
  | "sex_evolution"
  | "assembly_methods"
  | "regulatory_singlecell"
  | "te_polyploidy_cross"
  | "popgen_speciation"
  | "phylogenetics_macro"
  | "ai_protein_evo"
  | "evo_devo"
  | "aquaculture_breeding";

export const FOCAL_LAB_DOMAINS: ReadonlyArray<{ key: FocalLabDomain; label: string }> = [
  { key: "wgd_fish", label: "全基因组复制与比较基因组" },
  { key: "sex_evolution", label: "性别与性染色体演化" },
  { key: "assembly_methods", label: "组装与生信算法" },
  { key: "regulatory_singlecell", label: "调控与跨物种单细胞" },
  { key: "te_polyploidy_cross", label: "TE / 多倍体 / 跨界方法" },
  { key: "popgen_speciation", label: "群体遗传与物种形成" },
  { key: "phylogenetics_macro", label: "系统发育与宏演化" },
  { key: "ai_protein_evo", label: "AI 生物学与蛋白质演化" },
  { key: "evo_devo", label: "演化发育与形态创新" },
  { key: "aquaculture_breeding", label: "水产育种与海洋生态" },
];

export const FOCAL_LAB_DOMAIN_KEYS = [
  "wgd_fish",
  "sex_evolution",
  "assembly_methods",
  "regulatory_singlecell",
  "te_polyploidy_cross",
  "popgen_speciation",
  "phylogenetics_macro",
  "ai_protein_evo",
  "evo_devo",
  "aquaculture_breeding",
] as const satisfies readonly FocalLabDomain[];

export interface MatchedPiBadge {
  slug: string;
  piName: string;
  institution?: string;
}

export interface LabMatchedTool {
  name: string;
  softwareSlug: string | null;
  latestVersion: string | null;
  topicSlug: string | null;
}

export interface LabOverlapInfo {
  level: "high" | "medium" | "explore";
  label: string;
  matchedAreas: string[];
  matchedTopics: Array<{ slug: string; name: string }>;
  matchedTrendSlug: string | null;
}

export interface LabWorkItem {
  id: string;
  title: string;
  year: number | null;
  doi: string | null;
  url: string | null;
  journal: string | null;
  citedByCount: number;
  topics: string[];
  publishedDate?: string | null;
  authors?: string | null;
  abstractSnippet?: string | null;
  pubType?: string | null;
  isOpenAccess?: boolean;
  localArticleId?: string | null;
  hasInsights?: boolean;
  titleZh?: string | null;
  note?: string | null;
}

export interface LabEraItem {
  era: string;
  label: string;
  yearRange: string;
  worksCount: number;
  topTopics: string[];
  highlightWork: LabWorkItem | null;
}

export interface FocalLabItem {
  slug: string;
  piName: string;
  labName: string;
  institution: string;
  country: string | null;
  domain: FocalLabDomain;
  orcid: string | null;
  openalexAuthorId: string | null;
  extraOpenalexIds?: string[];
  googleScholarId?: string | null;
  institutionRor: string | null;
  focusAreas: string[];
  relevanceToMe: string | null;
  keyTools: string[];
  worksCount: number;
  citedByCount: number;
  hIndex: number | null;
  yearlyWorks: Record<string, number>;
  syncStatus: string;
  syncedAt: string | null;
  latestWork?: LabWorkItem | null;
  recentWorksPreview?: LabWorkItem[];
  matchedTools?: LabMatchedTool[];
  overlap?: LabOverlapInfo;
  recent30dCount?: number;
}

export interface FocalLabDetail extends FocalLabItem {
  topicEvolution: LabEraItem[];
  foundationalWorks: LabWorkItem[];
  recentWorks: LabWorkItem[];
  localArticles: Array<{
    articleId: string;
    title: string;
    url: string;
    publishedAt: string | null;
    journal: string | null;
    isPreprint: boolean;
  }>;
}

export interface RecommendedPiCandidate {
  piName: string;
  institution: string | null;
  country: string | null;
  orcid: string | null;
  institutionRor: string | null;
  domain: FocalLabDomain;
  mustReadCount: number;
  highRelCount: number;
  sampleArticleId: string;
  sampleTitle: string;
}

export interface ResolvedPiCandidate {
  piName: string;
  institution: string | null;
  country: string | null;
  orcid: string | null;
  openalexAuthorId: string | null;
  institutionRor: string | null;
  worksCount?: number;
  citedByCount?: number;
  source: "enrichment" | "openalex_work" | "crossref" | "europepmc" | "openalex_search" | "article_author";
}

export interface ResolveArticlePiResponse {
  articleId: string;
  inferredDomain: FocalLabDomain;
  primary: ResolvedPiCandidate | null;
  candidates: ResolvedPiCandidate[];
}

export interface FocalLabsResponse {
  domain: FocalLabDomain | "all";
  domains: Array<{ key: FocalLabDomain; label: string; count: number }>;
  selectedLab: FocalLabDetail | null;
  items: FocalLabItem[];
  hiddenLabs?: Array<{ slug: string; piName: string; institution: string }>;
  recommendedPis?: RecommendedPiCandidate[];
  recent30dWorks?: number;
  recent90dWorks?: number;
}

export interface TrendNetworkResponse {
  nodes: TrendNetworkNode[];
  edges: TrendNetworkEdge[];
  methodDiffusion: MethodDiffusionItem[];
}

export interface ItemIntelligenceResponse {
  articleId: string;
  metadata: {
    doi: string | null;
    pmid: string | null;
    journal: string | null;
    versionStatus: VersionStatus;
    isPreprint: boolean;
    preprintDoi: string | null;
    publishedDoi: string | null;
    linkedArticleId: string | null;
    linkedTitle: string | null;
    preprintDate: string | null;
    onlineDate: string | null;
    indexedDate: string | null;
    firstSeenAt: string;
    evidenceScope: string;
    imageUrl?: string | null;
  } | null;
  relevance: {
    relevanceScore: number;
    scientificScore: number | null;
    strategy: RelevanceStrategy;
    matchedTopics: string[];
    crossDomainBridge: string | null;
    connectionNote: string | null;
    profileVersion: string;
  } | null;
  insights: ResearchInsights | null;
  software: Array<{
    slug: string;
    name: string;
    repo: string | null;
    homepage: string | null;
    latestVersion: string | null;
    watched: boolean;
  }>;
  dataResources: Array<{
    id: string;
    accession: string | null;
    repository: string;
    resourceType: string;
    url: string;
    organism: string | null;
  }>;
  topics?: Array<{
    slug: string;
    name: string;
    status: TrendStatus;
  }>;
  enrichment?: PaperEnrichmentInfo | null;
  feedback?: ReadingFeedbackSummary | null;
  bookmarkNote?: string | null;
  notes?: ResearchNoteItem[];
  matchedPis?: MatchedPiBadge[];
}

export interface CardScholarlyBadge {
  journal: string | null;
  versionStatus: string;
  isPreprint: boolean;
  doi: string | null;
  relevanceScore: number | null;
  strategy: RelevanceStrategy | null;
  hasCode: boolean;
  hasData: boolean;
  citedByCount: number | null;
  feedbackLabel?: FeedbackLabel | null;
  feedbackNote?: string | null;
  imageUrl?: string | null;
  originalTitle?: string | null;
  matchedPis?: MatchedPiBadge[];
}

export interface TodayBriefingResponse {
  date: string;
  todayArticles: number;
  todaySelected: number;
  recentPreprintUpgrades7d: number;
  recentSoftwareUpdates7d: number;
  todayCalls: number;
  todayTokens: number;
  wechatConfigured: boolean;
  wechatLastPushedDate: string | null;
}

export interface ConsoleOverviewResponse {
  windowDays: number;
  modelCallsEnabled: boolean;
  insightsPolicy: {
    enabled: boolean;
    minScore: number;
    minRelevance: number;
    maxAgeDays: number;
    dailyCap: number;
  };
  costSavingsPolicy?: {
    skipPrefilterJournals: boolean;
    skipLowScoreSummary: boolean;
    skipLlmForBackfill: boolean;
    scoreSingleVote: boolean;
    scoreCriticalBand: number;
  };
  systemHealth?: {
    totalArticles: number;
    totalPublic: number;
    pendingQueue: number;
    totalBookmarks: number;
    unknownReceipts?: number;
  };
  scoreDistribution?: {
    total: number;
    p95: number | null;
    p90: number | null;
    p80: number | null;
    buckets: Array<{ score: number; count: number }>;
  };
  tokenUsage: {
    calls24h: number;
    tokens24h: number;
    calls7d: number;
    tokens7d: number;
    calls30d: number;
    tokens30d: number;
    windowTokensIn: number;
    windowTokensOut: number;
    windowCachedTokens: number;
    windowTotalTokens: number;
    windowCalls: number;
    estimatedRmbWindow?: number;
    pricingNote?: string;
    recentFailures?: Array<{ purpose: string; label: string; error: string; count: number }>;
    topPurpose: { purpose: string; label: string; tip: string; totalTokens: number; sharePct: number; calls: number; failed: number } | null;
    byPurpose: Array<{ purpose: string; label: string; tip: string; calls: number; failed: number; tokensIn: number; tokensOut: number; cachedTokens: number; totalTokens: number; sharePct: number }>;
    byModel: Array<{ service: string; model: string; calls: number; tokens: number }>;
    dailySeries: Array<{ day: string; calls: number; tokens: number }>;
  };
  budgets: Array<{ service: string; perMinute: number; perHour: number; perDay: number; usedHour: number; usedDay: number; note: string | null }>;
  sourcesSummary: { total: number; ok: number; degraded: number; failing: number; paused: number; unknown: number };
  sources: Array<{
    id: string;
    name: string;
    kind: string;
    tier: string;
    participationMode: string;
    enabled: boolean;
    health: string;
    failCount: number;
    lastOkAt: string | null;
    lastError: string | null;
    intervalMinutes: number;
  }>;
  wechat: { configured: boolean; channel: string | null; lastPushedDate: string | null; lastPushedAt: string | null };
  availableBookmarkTags: Array<{ tag: string; count: number }>;
  availableTrendTopics: Array<{ slug: string; name: string; count30d: number }>;
}

export interface CrossSpeciesOpportunity {
  datasetId: string;
  datasetTitle: string;
  repository: string;
  accession: string | null;
  organism: string | null;
  taxonGroup: string;
  datasetUrl: string;
  matchedPaperId: string;
  matchedPaperTitle: string;
  matchedJournal: string | null;
  sharedKeywords: string[];
  opportunityNote: string;
}

export interface SynthesisResponse {
  ok: boolean;
  mode: "deterministic" | "llm";
  paperCount: number;
  title: string;
  markdown: string;
  tokensUsed: number;
  error?: string;
}

export type BookmarkReadingStatus = "to_read" | "reading" | "annotated" | "citable";

export type TrackedJournalGroup =
  | "evolution"
  | "genomics_bioinfo"
  | "fish_aquaculture"
  | "genetics_evodevo"
  | "general_flagship"
  | "preprint"
  | "custom";

export interface TrackedJournalEntry {
  id: string;
  name: string;
  issn: string | null;
  group: TrackedJournalGroup;
  groupLabel: string;
  channel: "rss" | "epmc_group" | "epmc_issn" | "crossref_issn" | "openalex_issn" | "preprint_rss";
  sourceId: string;
  sourceName: string;
  tier: string;
  enabled: boolean;
  health: string;
  intervalMinutes: number;
  count30d: number;
  countTotal: number;
  isCustom: boolean;
}

export interface TrackedJournalCatalogResponse {
  total: number;
  builtinCount: number;
  customCount: number;
  groups: Array<{ key: TrackedJournalGroup; label: string; count: number }>;
  items: TrackedJournalEntry[];
}

export type ArchiveBucket = "filtered" | "completed" | "shelved";
export type ArchiveAction =
  | "restore"
  | "promote_must_read"
  | "promote_useful"
  | "toggle_noise"
  | "edit_note"
  | "attach_project"
  | "preview"
  | "view_clip"
  | "export_md"
  | "purge";

export interface ArchiveRegisteredType {
  type: string;
  label: string;
  defaultBucket: ArchiveBucket;
  count: number;
  core: boolean;
}

export interface ArchiveUnifiedEntry {
  uid: string;
  entityType: string;
  entityId: string;
  bucket: ArchiveBucket;
  reason: string;
  title: string;
  subtitle?: string | null;
  url?: string | null;
  sourceName?: string | null;
  publishedAt?: string | null;
  summary?: string | null;
  note?: string | null;
  tags: string[];
  scientificScore?: number | null;
  relevanceScore?: number | null;
  archivedAt: string;
  meta?: Record<string, unknown>;
  actions: ArchiveAction[];
}

export interface ArchiveNoiseInsight {
  sourceName: string;
  count: number;
  noiseCount: number;
  neutralCount: number;
}

export interface UnifiedArchiveResponse {
  type: string;
  bucket: "all" | ArchiveBucket;
  reason: string;
  counts: {
    total: number;
    byBucket: Record<ArchiveBucket, number>;
    byType: Record<string, number>;
  };
  registeredTypes: ArchiveRegisteredType[];
  noiseInsights: ArchiveNoiseInsight[];
  items: ArchiveUnifiedEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface HotNewsFeedItem {
  id: string;
  name: string;
  url: string;
  lang: "zh" | "en";
  filterMode: "keyword" | "light" | "all";
  enabled: boolean;
  isCustom: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  itemCount: number;
}

export type ContentKind = "paper" | "preprint" | "software" | "news" | "blog";

export interface HotNewsEntry {
  id: string;
  feedId: string;
  feedName: string;
  lang: "zh" | "en";
  title: string;
  url: string;
  summary: string | null;
  matchedTags: string[];
  publishedAt: string;
  imageUrl?: string | null;
  titleZh?: string | null;
  contentKind?: ContentKind;
  hasContent?: boolean;
  feedbackLabel?: FeedbackLabel | null;
  feedbackNote?: string | null;
}

export interface HotNewsResponse {
  updatedAt: string | null;
  counts: { total: number; zh: number; en: number; custom: number };
  feeds: HotNewsFeedItem[];
  items: HotNewsEntry[];
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export interface HotItemContentResponse {
  ok: boolean;
  id?: string;
  title?: string;
  titleZh?: string | null;
  url?: string;
  feedName?: string;
  lang?: "zh" | "en";
  publishedAt?: string;
  summary?: string | null;
  contentMd?: string | null;
  cached?: boolean;
  isPdf?: boolean;
  sourceType?: "cached" | "article" | "scholarly_meta" | "summary_fallback";
  fallbackNote?: string | null;
  error?: string;
}

export interface PositiveFeedbackItem {
  articleId: string;
  title: string;
  summary: string | null;
  url: string | null;
  journal: string | null;
  sourceName: string;
  publishedAt: string | null;
  label: "must_read" | "useful";
  note: string | null;
  scientificScore: number | null;
  relevanceScore: number | null;
  updatedAt: string;
  isStarred: boolean;
  contentKind?: ContentKind;
  origin?: "article" | "hot";
  hotItemId?: string | null;
  titleOriginal?: string | null;
}

export interface PositiveFeedbackResponse {
  counts: { total: number; mustRead: number; useful: number };
  items: PositiveFeedbackItem[];
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export type ResearchProjectKind = "ongoing_grant" | "grant" | "paper" | "direction" | "idea";
export type ResearchProjectStatus =
  | "active"
  | "drafting"
  | "paused"
  | "completed"
  | "outlining"
  | "revising"
  | "submitted"
  | "under_review"
  | "major_revision"
  | "minor_revision"
  | "accepted"
  | "published"
  | "rejected"
  | "preparing"
  | "review"
  | "funded"
  | "midpoint"
  | "closing";
export type ProjectItemRole = "evidence" | "method" | "comparison" | "controversy" | "inspiration";
export type ResearchNoteType = "idea" | "reading" | "grant" | "experiment";
export type ProjectThinkMode = "critique" | "grant_outline" | "methods_plan" | "qa" | "rebuttal";

export type ProjectMilestoneCategory = "analysis" | "experiment" | "figure" | "writing" | "review" | "admin";

export interface ProjectMilestoneItem {
  id: string;
  title: string;
  done: boolean;
  dueDate?: string | null;
  category?: ProjectMilestoneCategory;
  note?: string | null;
}

export type ProjectReviewStatus = "todo" | "analyzing" | "revised" | "done";

export interface ProjectReviewCommentItem {
  id: string;
  reviewer: string;
  severity?: "major" | "minor" | "general";
  comment: string;
  status: ProjectReviewStatus;
  response?: string | null;
  manuscriptChange?: string | null;
  linkedItemKeys?: string[];
  updatedAt?: string;
}

export type ProjectRunbookKind = "dataset" | "software";

export interface ProjectRunbookEntry {
  id: string;
  kind: ProjectRunbookKind;
  name: string;
  versionOrAccession?: string | null;
  speciesOrStep?: string | null;
  paramsOrMetrics?: string | null;
  url?: string | null;
  note?: string | null;
}

export interface ProjectSavedThinkEntry {
  at: string;
  mode: ProjectThinkMode;
  title: string;
  modelUsed: string;
  markdown: string;
  tokensIn?: number;
  tokensOut?: number;
}

export interface ProjectRadarConfig {
  keywords?: string[];
  taxa?: string[];
  linkedTrendSlugs?: string[];
  linkedLabSlugs?: string[];
  thinkHistory?: ProjectSavedThinkEntry[];
}

export interface ProjectEnrichedMatrixRow {
  itemId: string;
  itemKey: string;
  itemKind: string;
  role: ProjectItemRole;
  title: string;
  originalTitle?: string | null;
  author?: string | null;
  journal?: string | null;
  year?: string | null;
  doi?: string | null;
  url?: string | null;
  sourceName?: string | null;
  takeaway?: string | null;
  isPreprint?: boolean;
  versionStatus?: string | null;
  publishedDoi?: string | null;
  linkedArticleId?: string | null;
  studyDesign?: string | null;
  coreFindings?: string | null;
  limitations?: string | null;
  evidenceBoundary?: string | null;
  summary?: string | null;
}

export interface ProjectLiveRadarResponse {
  projectId: string;
  keywords: string[];
  papers: Array<{
    articleId: string;
    title: string;
    journal: string | null;
    publishedAt: string | null;
    score: number | null;
    relevanceScore: number | null;
    matchedKeywords: string[];
    isPreprint: boolean;
  }>;
  piWorks: Array<{
    slug: string;
    piName: string;
    title: string;
    titleZh: string | null;
    journal: string | null;
    doi: string | null;
    year: number | null;
    url: string | null;
  }>;
  software: Array<{
    slug: string;
    name: string;
    latestVersion: string | null;
    latestReleaseAt: string | null;
    descriptionZh: string | null;
    repo: string | null;
    homepage: string | null;
  }>;
  datasets: Array<{
    id: string;
    accession: string | null;
    repository: string;
    title: string;
    organism: string | null;
    url: string;
    publishedAt: string | null;
  }>;
  trends: Array<{
    slug: string;
    name: string;
    status: TrendStatus;
    count30d: number;
    growthFold: number;
    globalY1Count: number | null;
    globalY1Pct: number | null;
  }>;
}

export interface ProjectStageEntry {
  at: string;
  stage: ResearchProjectStatus;
  version?: string | null;
  venue?: string | null;
  note: string;
}

export interface ProjectThinkResponse {
  ok: boolean;
  mode: ProjectThinkMode;
  projectId: string;
  projectTitle: string;
  modelUsed: string;
  isThinkModel: boolean;
  title: string;
  markdown: string;
  reasoning?: string | null;
  tokensIn: number;
  tokensOut: number;
  paperCount: number;
  noteCount: number;
  error?: string;
}

export interface WorkspaceThinkStatusResponse {
  enabled: boolean;
  configuredModel: string;
  actualModelName: string;
  isThinkMode: boolean;
  envVar: string;
  presets: string[];
}

export interface ResearchProjectSummary {
  id: string;
  title: string;
  kind: ResearchProjectKind;
  status: ResearchProjectStatus;
  scientificGoal: string | null;
  hypothesis: string | null;
  keyMethods: string | null;
  deadline: string | null;
  notes: string | null;
  targetVenue?: string | null;
  currentVersion?: string | null;
  stageHistory?: ProjectStageEntry[];
  milestones?: ProjectMilestoneItem[];
  reviewItems?: ProjectReviewCommentItem[];
  runbookEntries?: ProjectRunbookEntry[];
  radarConfig?: ProjectRadarConfig;
  itemCount: number;
  noteCount: number;
  roleCounts: Record<ProjectItemRole, number>;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
}

export interface ResearchProjectItem {
  id: string;
  projectId: string;
  itemKey: string;
  itemKind: string;
  title: string;
  url: string | null;
  sourceName: string | null;
  role: ProjectItemRole;
  takeaway: string | null;
  addedAt: string;
}

export interface ResearchNoteItem {
  id: string;
  projectId: string | null;
  articleId: string | null;
  articleTitle: string | null;
  noteType: ResearchNoteType;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SyncedAnnotationItem {
  key: string;
  source: "bookmark" | "feedback" | "hot" | "clip";
  articleId: string;
  title: string;
  sourceName: string;
  label: string | null;
  note: string;
  tags: string[];
  url?: string | null;
  updatedAt: string;
}

export interface ProjectMembershipEntry {
  itemId: string;
  projectId: string;
  projectTitle: string;
  role: ProjectItemRole;
}

export interface ProjectMembershipsResponse {
  projects: Array<{ id: string; title: string; kind: ResearchProjectKind; status: ResearchProjectStatus }>;
  memberships: Record<string, ProjectMembershipEntry[]>;
}

export interface TopicEnrichmentEntry {
  slug: string;
  poolTotal: number;
  poolRecent: number;
  latestPool: { id: string; title: string; at: string } | null;
  isCoreFocus: boolean;
  personalWeight: number;
  personalHint: string | null;
  trend: {
    slug: string;
    name: string;
    status: string;
    growthFold: number;
    growthGAdj: number;
    count30d: number;
    sparkline: number[];
  } | null;
  software: {
    slug: string;
    name: string;
    latestVersion: string | null;
    repo: string | null;
    homepage: string | null;
  } | null;
}

export interface TopicsEnrichmentResponse {
  bySlug: Record<string, TopicEnrichmentEntry>;
  trendToTopic: Record<string, { slug: string; name: string }>;
  softwareToTopic: Record<string, { slug: string; name: string }>;
  updatedAt: string;
}

export interface TopicPoolResponse {
  slug: string;
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  items: unknown[];
}

export interface WorkspaceOverviewResponse {
  projects: ResearchProjectSummary[];
  items: ResearchProjectItem[];
  notes: ResearchNoteItem[];
  syncedAnnotations: SyncedAnnotationItem[];
  diskBackupPath: string;
}

export type ClipKind = "wechat" | "ai_chat" | "markdown" | "web";
export type ClipCategory =
  | "paper_reading"
  | "evobio_genomics"
  | "bioinfo_methods"
  | "ai_coding"
  | "grant_writing"
  | "cross_science"
  | "general";
export type ClipFetchStatus = "ok" | "pending" | "bookmark_only" | "failed";

export interface ClipItem {
  id: string;
  kind: ClipKind;
  category?: ClipCategory;
  categories?: ClipCategory[];
  title: string;
  url: string | null;
  sourceName: string;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
  contentMd: string | null;
  hasContent?: boolean;
  contentLength?: number;
  coverUrl: string | null;
  tags: string[];
  note: string | null;
  fetchStatus: ClipFetchStatus;
  projectNames?: string[];
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
}

export interface ClipsListResponse {
  items: ClipItem[];
  counts: {
    total: number;
    wechat: number;
    ai_chat: number;
    markdown: number;
    web: number;
    pendingFetch: number;
    byCategory?: Record<ClipCategory, number>;
  };
  diskBackupPath: string;
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export type CalendarReminderCategory = "paper" | "grant" | "meeting" | "experiment" | "reminder";
export type CalendarReminderPriority = "high" | "normal";

export interface CalendarEventItem {
  id: string;
  source: "project" | "custom";
  title: string;
  dueDate: string;
  rawDateLabel: string;
  daysLeft: number;
  category: CalendarReminderCategory;
  priority: CalendarReminderPriority;
  done: boolean;
  projectId: string | null;
  projectKind?: ResearchProjectKind | null;
  projectStatus?: ResearchProjectStatus | null;
  subtitle?: string | null;
  note?: string | null;
  href?: string | null;
}

export interface CalendarOverviewResponse {
  today: string;
  month: string;
  events: CalendarEventItem[];
  urgentCount: number;
  upcomingCount: number;
}

export interface WechatDigestPreviewResponse {
  ok: boolean;
  date: string;
  channel: string | null;
  title: string;
  markdown: string;
  byteLength: number;
  wouldSkipQuietDay: boolean;
  counts: {
    deadlines: number;
    piAndUpgrades: number;
    mustRead: number;
    hotAlerts: number;
    updates: number;
    risingTrends: number;
  };
}
