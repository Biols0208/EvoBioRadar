// Small site-wide facts for the web shell (e.g. the changelog red-dot anchor).
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ChangelogResponse, SiteMeta } from "@aihot/contracts/site";
import { REPO_ROOT } from "../config.ts";

const CHANGELOG_PATH = path.join(REPO_ROOT, "site/changelog.json");
let changelogCache: { mtimeMs: number; data: ChangelogResponse } | null = null;

/** Changelog is published as a data file of the site (site/changelog.json), newest first. */
export function loadChangelog(): ChangelogResponse {
  const mtimeMs = statSync(CHANGELOG_PATH).mtimeMs;
  if (!changelogCache || changelogCache.mtimeMs !== mtimeMs) {
    changelogCache = {
      mtimeMs,
      data: JSON.parse(readFileSync(CHANGELOG_PATH, "utf8")) as ChangelogResponse,
    };
  }
  return changelogCache.data;
}

export function siteMeta(): SiteMeta {
  return { changelogVersion: loadChangelog().latestVersion };
}
