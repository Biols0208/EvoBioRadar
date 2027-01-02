// Pure, zero-dependency auth guard and receipt-release cooldown helpers for EvoBioRadar.
// Imported by modules/evobio/server.ts, modules/evobio/backend/insights.ts, and standalone node:test suites.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const WRITE_SESSION_COOKIE = "evobio_write_session";

/** Cooldown before a manual retry may release an `unknown` paid receipt (matches engine 30m safety window). */
export const MANUAL_RECEIPT_RELEASE_COOLDOWN_MS = 30 * 60_000;

export function safeTokenEquals(given: string, expected: string): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return given.length === expected.length && timingSafeEqual(a, b);
}

export function makeWriteSessionValue(secret: string): string {
  return createHmac("sha256", secret).update("evobio:write-session:v1").digest("hex");
}

export function parseCookieValue(cookieHeader: unknown, name: string): string {
  if (typeof cookieHeader !== "string" || !cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return "";
      }
    }
  }
  return "";
}

/** Prefers dedicated EVOBIO_ADMIN_TOKEN; falls back to INGEST_TOKEN for backward compatibility. */
export function resolveAdminWriteToken(opts: {
  adminToken?: string | null;
  ingestToken?: string | null;
}): string {
  const admin = typeof opts.adminToken === "string" ? opts.adminToken.trim() : "";
  if (admin) return admin;
  const ingest = typeof opts.ingestToken === "string" ? opts.ingestToken.trim() : "";
  return ingest;
}

export function isTokenOrSessionAuthorized(
  headers: Record<string, unknown>,
  expected: string,
): boolean {
  if (expected.length < 16) return false;
  const authHeader = typeof headers.authorization === "string" ? headers.authorization : "";
  const givenBearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() ?? "";
  if (safeTokenEquals(givenBearer, expected)) return true;
  const cookieSig = parseCookieValue(headers.cookie, WRITE_SESSION_COOKIE);
  if (cookieSig && safeTokenEquals(cookieSig, makeWriteSessionValue(expected))) return true;
  return false;
}

export type PrivateAccessResult =
  | { ok: true }
  | { ok: false; status: 401 | 403; code: "write_token_unconfigured" | "unauthorized" };

export function evaluatePrivateAccess(opts: {
  writeProtectEnabled: boolean;
  adminToken?: string | null;
  ingestToken?: string | null;
  headers: Record<string, unknown>;
}): PrivateAccessResult {
  if (!opts.writeProtectEnabled) return { ok: true };
  const expected = resolveAdminWriteToken({
    adminToken: opts.adminToken,
    ingestToken: opts.ingestToken,
  });
  if (expected.length < 16) {
    return { ok: false, status: 403, code: "write_token_unconfigured" };
  }
  if (!isTokenOrSessionAuthorized(opts.headers, expected)) {
    return { ok: false, status: 401, code: "unauthorized" };
  }
  return { ok: true };
}

/**
 * Only allows releasing an `unknown` paid receipt on the first attempt of a brand-new user request
 * after the safety cooldown has elapsed, preventing same-request double billing.
 */
export function canReleaseUnknownReceipt(opts: {
  attempt: number;
  updatedAtMs: number;
  nowMs?: number;
  cooldownMs?: number;
}): boolean {
  if (opts.attempt !== 0) return false;
  if (!Number.isFinite(opts.updatedAtMs)) return false;
  const now = opts.nowMs ?? Date.now();
  const cooldown = opts.cooldownMs ?? MANUAL_RECEIPT_RELEASE_COOLDOWN_MS;
  return now - opts.updatedAtMs >= cooldown;
}
