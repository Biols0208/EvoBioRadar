// Pure zero-DB, zero-network thumbnail & Graphical Abstract URL extractors for EvoBioRadar V8.6.

const REJECT_PATTERNS = [
  /(?:^|[/_.-])(1x1|pixel|spacer|blank|transparent|beacon|tracking)(?:[/_.-]|$)/i,
  /(?:favicon|gravatar|emoji|smiley|avatar|badge|icon|sprite|doubleclick|feedburner|adservice)/i,
  /(?:default[-_]?og|biorxiv[-_]?logo|publisher[-_]?logo|site[-_]?logo|journal[-_]?logo|logo[-_.]|\/logos?\/)/i,
  /\.svg(?:[?#]|$)/i,
];

function decodeAttr(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

export function isLikelyContentImageUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (trimmed.length < 12 || trimmed.length > 1000) return false;
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  for (const re of REJECT_PATTERNS) {
    if (re.test(trimmed)) return false;
  }
  return true;
}

function resolveImageUrl(candidate: string | null | undefined, baseUrl?: string): string | null {
  if (!candidate) return null;
  const decoded = decodeAttr(candidate);
  if (!decoded || decoded.startsWith("data:")) return null;
  try {
    const abs = baseUrl ? new URL(decoded, baseUrl).toString() : decoded;
    return isLikelyContentImageUrl(abs) ? abs : null;
  } catch {
    return isLikelyContentImageUrl(decoded) ? decoded : null;
  }
}

export function extractImageUrlFromRssBlock(block: string): string | null {
  if (!block || typeof block !== "string") return null;

  // 1) media:thumbnail / media:content
  for (const re of [
    /<media:thumbnail[^>]+url=["']([^"']+)["'][^>]*\/?>/gi,
    /<media:content[^>]+(?:medium=["']image["']|type=["']image\/[^"']*["'])[^>]*url=["']([^"']+)["'][^>]*\/?>/gi,
    /<media:content[^>]+url=["']([^"']+)["'][^>]*(?:medium=["']image["']|type=["']image\/[^"']*["'])[^>]*\/?>/gi,
    /<media:content[^>]+url=["']([^"']+\.(?:jpe?g|png|webp|gif)(?:\?[^"']*)?)["'][^>]*\/?>/gi,
  ]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(block)) !== null) {
      const url = resolveImageUrl(m[1]);
      if (url) return url;
    }
  }

  // 2) enclosure with image mime type
  for (const re of [
    /<enclosure[^>]+type=["']image\/[^"']*["'][^>]*url=["']([^"']+)["'][^>]*\/?>/gi,
    /<enclosure[^>]+url=["']([^"']+)["'][^>]*type=["']image\/[^"']*["'][^>]*\/?>/gi,
  ]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(block)) !== null) {
      const url = resolveImageUrl(m[1]);
      if (url) return url;
    }
  }

  // 3) <img> inside description / content:encoded (plain or entity-escaped)
  const decoded = block
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  const imgRe = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = imgRe.exec(decoded)) !== null) {
    const url = resolveImageUrl(imgMatch[1]);
    if (url) return url;
  }

  return null;
}

export function extractOgImageFromHtml(html: string, baseUrl?: string): string | null {
  if (!html || typeof html !== "string") return null;
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image|twitter:image:src|citation_image)["'][^>]+content=["']([^"']+)["'][^>]*>/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image|twitter:image:src|citation_image)["'][^>]*>/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const url = resolveImageUrl(m[1], baseUrl);
      if (url) return url;
    }
  }
  return null;
}

export function extractImageUrlFromRaw(raw: Record<string, unknown> | null | undefined): string | null {
  if (!raw || typeof raw !== "object") return null;
  for (const key of ["imageUrl", "image_url", "image", "thumbnail", "ogImage", "og_image"]) {
    const val = raw[key];
    if (typeof val === "string") {
      const url = resolveImageUrl(val);
      if (url) return url;
    } else if (val && typeof val === "object" && typeof (val as { url?: unknown }).url === "string") {
      const url = resolveImageUrl((val as { url: string }).url);
      if (url) return url;
    }
  }
  const enc = raw.enclosure as { url?: unknown; type?: unknown } | undefined;
  if (enc && typeof enc.url === "string" && (!enc.type || String(enc.type).startsWith("image/"))) {
    const url = resolveImageUrl(enc.url);
    if (url) return url;
  }
  if (Array.isArray(raw.media)) {
    for (const item of raw.media) {
      const url = item && typeof item === "object" ? resolveImageUrl((item as { url?: unknown }).url as string | undefined) : null;
      if (url) return url;
    }
  }
  return null;
}
