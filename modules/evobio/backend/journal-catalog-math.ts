// Pure, zero-DB helpers for building the tracked journals & preprints directory.
import type {
  CustomJournalMode,
  TrackedJournalCatalogResponse,
  TrackedJournalEntry,
  TrackedJournalGroup,
} from "../shared/types.ts";

export const JOURNAL_GROUP_ORDER: readonly TrackedJournalGroup[] = [
  "evolution",
  "genomics_bioinfo",
  "fish_aquaculture",
  "genetics_evodevo",
  "general_flagship",
  "preprint",
  "custom",
];

export const JOURNAL_GROUP_LABELS: Record<TrackedJournalGroup, string> = {
  evolution: "进化生物学",
  genomics_bioinfo: "基因组与生信方法",
  fish_aquaculture: "鱼类与水产遗传",
  genetics_evodevo: "遗传学、TE 与演化发育",
  general_flagship: "综合顶刊与交叉",
  preprint: "预印本通道",
  custom: "自定义添加期刊",
};

export const ISSN_JOURNAL_NAMES: Record<string, string> = {
  "0737-4038": "Molecular Biology and Evolution",
  "1759-6653": "Genome Biology and Evolution",
  "0014-3820": "Evolution",
  "2056-3744": "Evolution Letters",
  "1063-5157": "Systematic Biology",
  "0962-1083": "Molecular Ecology",
  "0962-8452": "Proceedings of the Royal Society B",
  "0003-0147": "The American Naturalist",
  "1367-4803": "Bioinformatics",
  "1088-9051": "Genome Research",
  "2041-210X": "Methods in Ecology and Evolution",
  "2047-217X": "GigaScience",
  "1467-5463": "Briefings in Bioinformatics",
  "0305-1048": "Nucleic Acids Research",
  "0044-8486": "Aquaculture",
  "1753-5131": "Reviews in Aquaculture",
  "1436-2228": "Marine Biotechnology",
  "1874-7787": "Marine Genomics",
  "0022-1112": "Journal of Fish Biology",
  "1752-4571": "Evolutionary Applications",
  "1755-098X": "Molecular Ecology Resources",
  "0999-193X": "Genetics Selection Evolution",
  "1553-7390": "PLOS Genetics",
  "0016-6731": "Genetics",
  "2160-1836": "G3: Genes|Genomes|Genetics",
  "1759-8753": "Mobile DNA",
  "0018-067X": "Heredity",
  "1010-061X": "Journal of Evolutionary Biology",
  "2730-7182": "BMC Ecology and Evolution",
  "1471-2164": "BMC Genomics",
  "1055-7903": "Molecular Phylogenetics and Evolution",
  "0027-8424": "PNAS",
  "2375-2548": "Science Advances",
  "2041-1723": "Nature Communications",
  "2399-3642": "Communications Biology",
  "0950-1991": "Development",
  "1534-5807": "Developmental Cell",
  "0962-8436": "Philosophical Transactions of the Royal Society B",
};

const EPMC_GROUP_MAP: Record<string, TrackedJournalGroup> = {
  "epmc-pubmed-evo-journals": "evolution",
  "epmc-pubmed-bioinfo-journals": "genomics_bioinfo",
  "epmc-journals-fish-aquaculture": "fish_aquaculture",
  "epmc-journals-genetics-evodevo": "genetics_evodevo",
  "epmc-journals-general-evobio": "general_flagship",
};

const RSS_GROUP_MAP: Record<string, TrackedJournalGroup> = {
  "rss-nature-ecolevol": "evolution",
  "rss-elife-evobio": "evolution",
  "rss-trends-ecolevol": "evolution",
  "rss-nature-methods": "genomics_bioinfo",
  "rss-nature-genetics": "genomics_bioinfo",
  "rss-nature-biotech": "genomics_bioinfo",
  "rss-genome-biology": "genomics_bioinfo",
  "rss-plos-compbiol": "genomics_bioinfo",
  "rss-plos-biology": "general_flagship",
  "rss-current-biology": "general_flagship",
};

export const RSS_JOURNAL_ISSNS: Record<string, { issn: string; name: string; group: TrackedJournalGroup }> = {
  "rss-nature-ecolevol": { issn: "2397-334X", name: "Nature Ecology & Evolution", group: "evolution" },
  "rss-elife-evobio": { issn: "2050-084X", name: "eLife", group: "evolution" },
  "rss-trends-ecolevol": { issn: "0169-5347", name: "Trends in Ecology & Evolution", group: "evolution" },
  "rss-nature-methods": { issn: "1548-7091", name: "Nature Methods", group: "genomics_bioinfo" },
  "rss-nature-genetics": { issn: "1061-4036", name: "Nature Genetics", group: "genomics_bioinfo" },
  "rss-nature-biotech": { issn: "1087-0156", name: "Nature Biotechnology", group: "genomics_bioinfo" },
  "rss-genome-biology": { issn: "1474-760X", name: "Genome Biology", group: "genomics_bioinfo" },
  "rss-plos-compbiol": { issn: "1553-734X", name: "PLOS Computational Biology", group: "genomics_bioinfo" },
  "rss-plos-biology": { issn: "1544-9173", name: "PLOS Biology", group: "general_flagship" },
  "rss-current-biology": { issn: "0960-9822", name: "Current Biology", group: "general_flagship" },
};

export const BUILTIN_EPMC_ISSNS_BY_GROUP: Record<
  Exclude<TrackedJournalGroup, "preprint" | "custom">,
  readonly string[]
> = {
  evolution: ["0737-4038", "1759-6653", "0014-3820", "2056-3744", "1063-5157", "0962-1083", "0962-8452", "0003-0147"],
  genomics_bioinfo: ["1367-4803", "1088-9051", "2041-210X", "2047-217X", "1467-5463", "0305-1048"],
  fish_aquaculture: ["0044-8486", "1753-5131", "1436-2228", "1874-7787", "0022-1112", "1752-4571", "1755-098X", "0999-193X"],
  genetics_evodevo: ["1553-7390", "0016-6731", "2160-1836", "1759-8753", "0018-067X", "1010-061X", "2730-7182", "1471-2164", "1055-7903"],
  general_flagship: ["0027-8424", "2375-2548", "2041-1723", "2399-3642", "0950-1991", "1534-5807", "0962-8436"],
};

export function getBuiltinJournalIssnsByGroup(): Record<
  Exclude<TrackedJournalGroup, "preprint" | "custom">,
  string[]
> {
  const groups: Array<Exclude<TrackedJournalGroup, "preprint" | "custom">> = [
    "evolution",
    "genomics_bioinfo",
    "fish_aquaculture",
    "genetics_evodevo",
    "general_flagship",
  ];
  const out = {} as Record<Exclude<TrackedJournalGroup, "preprint" | "custom">, string[]>;
  for (const g of groups) {
    const set = new Set<string>(BUILTIN_EPMC_ISSNS_BY_GROUP[g]);
    for (const r of Object.values(RSS_JOURNAL_ISSNS)) {
      if (r.group === g) set.add(r.issn);
    }
    out[g] = [...set];
  }
  return out;
}

export interface SourceCatalogRow {
  id: string;
  name: string;
  kind: string;
  tier: string;
  enabled: boolean;
  health: string;
  intervalMinutes: number;
  config: Record<string, unknown> | null;
}

export interface CustomJournalCatalogRow {
  id: string;
  sourceId: string;
  name: string;
  issn: string | null;
  mode: CustomJournalMode;
}

export function extractIssnsFromEpmcUrl(url: string): string[] {
  if (!url) return [];
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    decoded = url;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /ISSN\s*:\s*"?(\d{4}-\d{3}[\dXx])"?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(decoded)) !== null) {
    const issn = m[1]!.toUpperCase();
    if (!seen.has(issn)) {
      seen.add(issn);
      out.push(issn);
    }
  }
  return out;
}

function normName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function buildTrackedJournalCatalog(input: {
  sources: readonly SourceCatalogRow[];
  customJournals: readonly CustomJournalCatalogRow[];
  journalStats: Readonly<Record<string, { count30d: number; countTotal: number }>>;
  sourceStats: Readonly<Record<string, { count30d: number; countTotal: number }>>;
}): TrackedJournalCatalogResponse {
  const sourceById = new Map(input.sources.map((s) => [s.id, s]));
  const items: TrackedJournalEntry[] = [];
  const customSourceIds = new Set(input.customJournals.map((j) => j.sourceId));

  const jStatMap = new Map<string, { count30d: number; countTotal: number }>();
  for (const [k, v] of Object.entries(input.journalStats)) {
    jStatMap.set(normName(k), v);
  }

  for (const src of input.sources) {
    if (customSourceIds.has(src.id) || src.id.startsWith("custom-journal-")) continue;

    if (src.id.startsWith("rss-biorxiv-") || src.id.startsWith("rss-arxiv-")) {
      const st = input.sourceStats[src.id] ?? { count30d: 0, countTotal: 0 };
      items.push({
        id: src.id,
        name: src.name,
        issn: null,
        group: "preprint",
        groupLabel: JOURNAL_GROUP_LABELS.preprint,
        channel: "preprint_rss",
        sourceId: src.id,
        sourceName: src.name,
        tier: src.tier,
        enabled: src.enabled,
        health: src.health,
        intervalMinutes: src.intervalMinutes,
        count30d: st.count30d,
        countTotal: st.countTotal,
        isCustom: false,
      });
      continue;
    }

    const epmcGroup = EPMC_GROUP_MAP[src.id];
    if (epmcGroup) {
      const url = typeof src.config?.url === "string" ? src.config.url : "";
      const issns = extractIssnsFromEpmcUrl(url);
      for (const issn of issns) {
        const name = ISSN_JOURNAL_NAMES[issn] ?? `ISSN ${issn}`;
        const st = jStatMap.get(normName(name)) ?? { count30d: 0, countTotal: 0 };
        items.push({
          id: `${src.id}:${issn}`,
          name,
          issn,
          group: epmcGroup,
          groupLabel: JOURNAL_GROUP_LABELS[epmcGroup],
          channel: "epmc_group",
          sourceId: src.id,
          sourceName: src.name,
          tier: src.tier,
          enabled: src.enabled,
          health: src.health,
          intervalMinutes: src.intervalMinutes,
          count30d: st.count30d,
          countTotal: st.countTotal,
          isCustom: false,
        });
      }
      continue;
    }

    if (src.id.startsWith("rss-")) {
      const group: TrackedJournalGroup = RSS_GROUP_MAP[src.id] ?? "general_flagship";
      const jSt = jStatMap.get(normName(src.name));
      const sSt = input.sourceStats[src.id];
      const count30d = Math.max(jSt?.count30d ?? 0, sSt?.count30d ?? 0);
      const countTotal = Math.max(jSt?.countTotal ?? 0, sSt?.countTotal ?? 0);
      items.push({
        id: src.id,
        name: src.name,
        issn: null,
        group,
        groupLabel: JOURNAL_GROUP_LABELS[group],
        channel: "rss",
        sourceId: src.id,
        sourceName: src.name,
        tier: src.tier,
        enabled: src.enabled,
        health: src.health,
        intervalMinutes: src.intervalMinutes,
        count30d,
        countTotal,
        isCustom: false,
      });
    }
  }

  for (const cj of input.customJournals) {
    const src = sourceById.get(cj.sourceId);
    const jSt = jStatMap.get(normName(cj.name));
    const sSt = input.sourceStats[cj.sourceId];
    items.push({
      id: `custom:${cj.id}`,
      name: cj.name,
      issn: cj.issn,
      group: "custom",
      groupLabel: JOURNAL_GROUP_LABELS.custom,
      channel: cj.mode,
      sourceId: cj.sourceId,
      sourceName: src?.name ?? cj.name,
      tier: src?.tier ?? "T1_5",
      enabled: src?.enabled ?? true,
      health: src?.health ?? "unknown",
      intervalMinutes: src?.intervalMinutes ?? 720,
      count30d: Math.max(jSt?.count30d ?? 0, sSt?.count30d ?? 0),
      countTotal: Math.max(jSt?.countTotal ?? 0, sSt?.countTotal ?? 0),
      isCustom: true,
    });
  }

  const groupOrderMap = new Map(JOURNAL_GROUP_ORDER.map((g, idx) => [g, idx]));
  items.sort((a, b) => {
    const ga = groupOrderMap.get(a.group) ?? 99;
    const gb = groupOrderMap.get(b.group) ?? 99;
    if (ga !== gb) return ga - gb;
    if (b.count30d !== a.count30d) return b.count30d - a.count30d;
    return a.name.localeCompare(b.name);
  });

  const groupCounts = new Map<TrackedJournalGroup, number>();
  for (const item of items) {
    groupCounts.set(item.group, (groupCounts.get(item.group) ?? 0) + 1);
  }
  const groups = JOURNAL_GROUP_ORDER.filter((g) => (groupCounts.get(g) ?? 0) > 0).map((key) => ({
    key,
    label: JOURNAL_GROUP_LABELS[key],
    count: groupCounts.get(key) ?? 0,
  }));

  const customCount = items.filter((i) => i.isCustom).length;
  return {
    total: items.length,
    builtinCount: items.length - customCount,
    customCount,
    groups,
    items,
  };
}
