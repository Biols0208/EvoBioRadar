// Zero-dependency HTTP response compression (Brotli / Gzip) using node:zlib.
// Mounted strictly AFTER origin-cache so pre-compressed cache hits pass through untouched,
// while uncached API JSON, no-store SSR HTML, and static JS/CSS/SVG streams are compressed.
import { Readable } from "node:stream";
import { promisify } from "node:util";
import {
  brotliCompress,
  constants as zlibConstants,
  createBrotliCompress,
  createGzip,
  gzip,
} from "node:zlib";
import type { FastifyInstance, FastifyReply } from "fastify";
import { selectContentEncoding } from "@aihot/contracts/http-cache";

const MIN_COMPRESS_BYTES = 1_024;
const COMPRESSIBLE_TYPE = /^(?:text\/(?!event-stream\b)|application\/(?:json|javascript|xml|problem\+json|ld\+json|manifest\+json|rss\+xml|atom\+xml|x-sh)|image\/svg\+xml)/i;

const compressBr = promisify(brotliCompress);
const compressGzip = promisify(gzip);

export function shouldCompressType(contentType: string): boolean {
  return COMPRESSIBLE_TYPE.test(contentType);
}

function mergeVaryAcceptEncoding(reply: FastifyReply): void {
  const existing = reply.getHeader("vary");
  if (!existing) {
    reply.header("vary", "Accept-Encoding");
    return;
  }
  const raw = Array.isArray(existing) ? existing.join(", ") : String(existing);
  if (/accept-encoding/i.test(raw)) return;
  reply.header("vary", `${raw}, Accept-Encoding`);
}

function weakenEtagIfStrong(reply: FastifyReply): void {
  const etag = reply.getHeader("etag");
  if (typeof etag !== "string") return;
  const trimmed = etag.trim();
  if (!trimmed || trimmed === "*" || trimmed.startsWith("W/")) return;
  reply.header("etag", `W/${trimmed}`);
}

export function attachResponseCompression(app: FastifyInstance): void {
  app.addHook("onSend", async (req, reply, payload) => {
    if (payload === null || payload === undefined) return payload;
    if (req.method === "HEAD") return payload;
    if (reply.statusCode < 200 || reply.statusCode >= 300 || reply.statusCode === 204 || reply.statusCode === 206) {
      return payload;
    }
    if (reply.getHeader("content-encoding")) return payload;

    const enc = selectContentEncoding(req.headers["accept-encoding"]);
    if (!enc) return payload;

    const ct = String(reply.getHeader("content-type") ?? "");
    if (!shouldCompressType(ct)) return payload;

    if (typeof payload === "string" || Buffer.isBuffer(payload)) {
      const raw = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
      if (raw.byteLength < MIN_COMPRESS_BYTES) return payload;

      const compressed = enc === "br"
        ? await compressBr(raw, {
          params: {
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
          },
        })
        : await compressGzip(raw, { level: 6 });

      if (compressed.byteLength >= raw.byteLength) return payload;

      mergeVaryAcceptEncoding(reply);
      weakenEtagIfStrong(reply);
      reply.header("content-encoding", enc);
      reply.header("content-length", compressed.byteLength);
      return compressed;
    }

    if (payload instanceof Readable) {
      const cl = reply.getHeader("content-length");
      const clNum = typeof cl === "number" ? cl : (typeof cl === "string" ? Number(cl) : NaN);
      if (Number.isFinite(clNum) && clNum >= 0 && clNum < MIN_COMPRESS_BYTES) {
        return payload;
      }
      reply.removeHeader("content-length");
      mergeVaryAcceptEncoding(reply);
      weakenEtagIfStrong(reply);
      reply.header("content-encoding", enc);

      const compressor = enc === "br"
        ? createBrotliCompress({
          params: {
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          },
        })
        : createGzip({ level: 6 });

      payload.on("error", (err) => compressor.destroy(err));
      compressor.on("close", () => {
        if (!payload.destroyed) payload.destroy();
      });
      return payload.pipe(compressor);
    }

    return payload;
  });
}
