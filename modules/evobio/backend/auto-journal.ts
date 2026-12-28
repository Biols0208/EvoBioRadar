// Automatic journal discovery & registration for EvoBioRadar V9.7.
// When a bookmarked/imported academic paper belongs to an untracked journal, resolves its ISSN
// (from metadata, Crossref DOI, or OpenAlex/Crossref journal search) and registers it into
// evobio_custom_journals + sources so future papers from that journal are fetched automatically.
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { isTrackableAcademicJournal, normalizeIssn, normalizeJournalKey } from "./content-kind.ts";
import { addCustomJournal, searchOpenAlexJournals } from "./interactive.ts";
import { ISSN_JOURNAL_NAMES } from "./journal-catalog-math.ts";

interface TrackedJournalSets {
  issns: Set<string>;
  names: Set<string>;
}

const ISSN_GLOBAL_RE = /\b\d{4}-\d{3}[\dXx]\b/g;

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto ? `EvoBioRadar/1.0 (mailto:${mailto})` : "EvoBioRadar/1.0 (+local-research-radar)",
  };
}

async function loadTrackedJournalSets(): Promise<TrackedJournalSets> {
  const issns = new Set<string>(Object.keys(ISSN_JOURNAL_NAMES).map((k) => k.toUpperCase()));
  const names = new Set<string>(Object.values(ISSN_JOURNAL_NAMES).map(normalizeJournalKey).filter(Boolean));

  const [customRows, sourceRows] = await Promise.all([
    sql<{ name: string; issn: string | null }[]>`SELECT name, issn FROM evobio_custom_journals`,
    sql<{ name: string; cfg: string | null }[]>`SELECT name, config::text AS cfg FROM sources`,
  ]);

  for (const row of customRows) {
    const key = normalizeJournalKey(row.name);
    if (key) names.add(key);
    const nIssn = normalizeIssn(row.issn);
    if (nIssn) issns.add(nIssn);
  }
  for (const row of sourceRows) {
    const key = normalizeJournalKey(row.name);
    if (key) names.add(key);
    if (row.cfg) {
      const matches = row.cfg.match(ISSN_GLOBAL_RE);
      if (matches) {
        for (const m of matches) {
          const n = normalizeIssn(m);
          if (n) issns.add(n);
        }
      }
    }
  }

  return { issns, names };
}

async function resolveJournalIssn(input: {
  journal?: string | null;
  issn?: string | null;
  doi?: string | null;
}): Promise<{ name: string; issn: string } | null> {
  const rawName = (input.journal ?? "").trim();
  const directIssn = normalizeIssn(input.issn);

  if (directIssn && isTrackableAcademicJournal(rawName, directIssn)) {
    return { name: rawName, issn: directIssn };
  }

  if (input.doi && /^10\.\d{4,}\/\S+/.test(input.doi.trim())) {
    try {
      const res = await guardedFetch(
        `https://api.crossref.org/works/${encodeURIComponent(input.doi.trim())}`,
        {
          headers: scholarlyHeaders(),
          route: "direct-first",
          timeoutMs: 8_000,
          maxBytes: 1024 * 1024,
          truncate: true,
        },
      );
      if (res.status >= 200 && res.status < 300) {
        const json = JSON.parse(res.text()) as { message?: Record<string, unknown> };
        const msg = json.message;
        if (msg) {
          const titles = Array.isArray(msg["container-title"]) ? (msg["container-title"] as unknown[]) : [];
          const crJournal = (typeof titles[0] === "string" ? titles[0].trim() : "") || rawName;
          const issnArr = Array.isArray(msg.ISSN) ? (msg.ISSN as unknown[]) : [];
          for (const candidate of issnArr) {
            if (typeof candidate !== "string") continue;
            const norm = normalizeIssn(candidate);
            if (norm && isTrackableAcademicJournal(crJournal, norm)) {
              return { name: crJournal, issn: norm };
            }
          }
        }
      }
    } catch {
      // Fall through to OpenAlex / Crossref journal search.
    }
  }

  if (rawName && isTrackableAcademicJournal(rawName)) {
    try {
      const targetKey = normalizeJournalKey(rawName);
      const hits = await searchOpenAlexJournals(rawName);
      const exact = hits.find((h) => normalizeJournalKey(h.name) === targetKey && normalizeIssn(h.issn));
      if (exact) {
        const norm = normalizeIssn(exact.issn)!;
        if (isTrackableAcademicJournal(exact.name, norm)) {
          return { name: exact.name, issn: norm };
        }
      }
    } catch {
      // Non-fatal.
    }
  }

  return null;
}

export interface AutoTrackJournalResult {
  added: boolean;
  journalName?: string;
  issn?: string;
  reason?: string;
}

export async function ensureJournalTrackedForPaper(input: {
  journal?: string | null;
  issn?: string | null;
  doi?: string | null;
}): Promise<AutoTrackJournalResult> {
  const rawName = (input.journal ?? "").trim();
  const rawIssn = normalizeIssn(input.issn);

  if (!isTrackableAcademicJournal(rawName, rawIssn)) {
    return { added: false, reason: "not_academic_journal" };
  }

  try {
    const tracked = await loadTrackedJournalSets();
    const key = normalizeJournalKey(rawName);
    if ((rawIssn && tracked.issns.has(rawIssn)) || (key && tracked.names.has(key))) {
      return { added: false, reason: "already_tracked" };
    }

    const resolved = await resolveJournalIssn({ journal: rawName, issn: rawIssn, doi: input.doi });
    if (!resolved) {
      return { added: false, reason: "issn_not_found" };
    }

    const resolvedKey = normalizeJournalKey(resolved.name);
    if (tracked.issns.has(resolved.issn) || (resolvedKey && tracked.names.has(resolvedKey))) {
      return { added: false, reason: "already_tracked" };
    }

    await addCustomJournal({ name: resolved.name, issn: resolved.issn, tier: "T1_5" });
    return { added: true, journalName: resolved.name, issn: resolved.issn };
  } catch (err) {
    return { added: false, reason: err instanceof Error ? err.message.slice(0, 120) : "error" };
  }
}

export async function scanBookmarksForUntrackedJournals(limit = 3): Promise<{
  added: Array<{ name: string; issn: string }>;
  checked: number;
}> {
  const safeLimit = Math.max(1, Math.min(limit, 5));
  const candidates = await sql<{ journal: string; sample_doi: string | null }[]>`
    SELECT
      btrim(m.journal) AS journal,
      max(m.doi) AS sample_doi
    FROM evobio_bookmarks b
    JOIN evobio_paper_metadata m ON m.article_id = b.article_id
    WHERE m.is_preprint = false
      AND m.version_status IN ('published', 'preprint_and_published')
      AND m.journal IS NOT NULL
      AND btrim(m.journal) <> ''
    GROUP BY btrim(m.journal)
    ORDER BY count(*) DESC, max(b.saved_at) DESC
    LIMIT 60`;

  if (candidates.length === 0) return { added: [], checked: 0 };

  const tracked = await loadTrackedJournalSets();
  const added: Array<{ name: string; issn: string }> = [];
  let checked = 0;

  for (const row of candidates) {
    if (added.length >= safeLimit) break;
    if (!isTrackableAcademicJournal(row.journal)) continue;
    const key = normalizeJournalKey(row.journal);
    if (!key || tracked.names.has(key)) continue;

    checked++;
    try {
      const resolved = await resolveJournalIssn({ journal: row.journal, doi: row.sample_doi });
      if (!resolved) continue;
      const rKey = normalizeJournalKey(resolved.name);
      if (tracked.issns.has(resolved.issn) || (rKey && tracked.names.has(rKey))) continue;

      await addCustomJournal({ name: resolved.name, issn: resolved.issn, tier: "T1_5" });
      tracked.issns.add(resolved.issn);
      if (rKey) tracked.names.add(rKey);
      tracked.names.add(key);
      added.push({ name: resolved.name, issn: resolved.issn });
    } catch {
      // Non-fatal: continue scanning remaining candidates.
    }
  }

  return { added, checked };
}
