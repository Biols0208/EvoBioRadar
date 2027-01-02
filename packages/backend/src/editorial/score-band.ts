// Shared score-band helpers kept dependency-free so standalone Node tests can import them directly.
export const SCORE_CALLS = 2;

/** Default half-width of the critical band around a source's selection threshold (`[threshold - 12, threshold + 12]`). */
export const SCORE_CRITICAL_BAND = 12;

export interface ScoreRunLike {
  model: string;
  threshold: number;
  values: number[];
  receiptIds: number[];
  reused: boolean;
  refused?: boolean;
}

/** Maximum independent score calls configured at runtime (1 when EVOBIO_SCORE_SINGLE_VOTE=true). */
export function effectiveScoreCalls(env: NodeJS.ProcessEnv = process.env): number {
  return env.EVOBIO_SCORE_SINGLE_VOTE === "true" ? 1 : SCORE_CALLS;
}

/** Active half-width of the critical band (defaults to SCORE_CRITICAL_BAND=12 when unset or blank). */
export function effectiveCriticalBand(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.EVOBIO_SCORE_CRITICAL_BAND;
  if (!raw || raw.trim() === "") return SCORE_CRITICAL_BAND;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return SCORE_CRITICAL_BAND;
  return Math.max(0, Math.min(20, n));
}

/** Whether the first score requires a second independent vote under the active runtime configuration. */
export function scoreNeedsSecondVote(
  firstScore: number,
  threshold: number,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (effectiveScoreCalls(env) < SCORE_CALLS) return false;
  return Math.abs(firstScore - threshold) <= effectiveCriticalBand(env);
}

/** Projects a recorded score run onto `threshold` under the active critical-band rule. */
export function scoresAtThreshold<T extends ScoreRunLike | null>(
  scores: T,
  threshold: number,
  env: NodeJS.ProcessEnv = process.env,
): T {
  if (!scores || scores.refused || scores.values.length === 0) return scores;
  const values = scoreNeedsSecondVote(scores.values[0]!, threshold, env)
    ? scores.values.slice(0, SCORE_CALLS)
    : scores.values.slice(0, 1);
  return { ...scores, threshold, values } as T;
}

/** Valid complete score list under active single-vote / critical-band settings; null when refused or incomplete. */
export function completeScores(
  scores: ScoreRunLike | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number[] | null {
  if (!scores || scores.refused) return null;
  if (scores.values.length === SCORE_CALLS) return scores.values;
  if (scores.values.length === 1 && !scoreNeedsSecondVote(scores.values[0]!, scores.threshold, env)) {
    return scores.values;
  }
  return null;
}

/** The score shown: floored mean of completed votes (single valid score or mean of two votes). */
export function shownScore(
  scores: ScoreRunLike | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const values = completeScores(scores, env);
  if (!values) return null;
  const sum = values.reduce((total, v) => total + v, 0);
  return Math.floor(sum / values.length);
}

/**
 * The selection rule on the scores: completed votes average to at least the source's threshold (or `threshold`,
 * when an evaluation sweeps it), compared by exact integer sum (`sum >= threshold * votes`).
 */
export function scoresSelect(
  scores: ScoreRunLike | null | undefined,
  threshold = scores?.threshold ?? null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const values = completeScores(scores, env);
  if (!values || threshold === null) return false;
  const sum = values.reduce((total, v) => total + v, 0);
  return sum >= threshold * values.length;
}
