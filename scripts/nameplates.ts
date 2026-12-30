// Generates the report nameplates (site/brand/nameplates/*.svg and index.json) as static SVG paths
// using the bundled Noto Sans SC Bold font (assets/og-fonts/noto-sans-sc-700.ttf).
// Uses opentype.js when installed, falling back to macOS CoreText via /usr/bin/swift offline.
//
// Usage: node scripts/nameplates.ts [prefix]
//   default prefix: "科研" (produces 科研日报 / 科研周报 / 科研月报 / 日报合订本)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FONT_PATH = path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-700.ttf");
const prefix = (process.argv[2] ?? "科研").trim() || "科研";

/** Ink height of the Chinese glyphs, in the nameplate's units. */
const H = 220;
/** Latin capitals a touch shorter than the ideographs, which read larger. */
const CAPS = H * 0.94;
const MARGIN = 12;
const isLatin = (ch: string) => /[A-Za-z0-9]/.test(ch);

function gap(a: string, b: string): number {
  if (isLatin(a) && isLatin(b)) return H * 0.07;
  if (isLatin(a) !== isLatin(b)) return H * 0.17;
  return H * 0.085;
}

const NAMEPLATES: Record<string, Array<{ text: string; accent: boolean }>> = {
  daily: [
    { text: prefix, accent: true },
    { text: "日报", accent: false },
  ],
  weekly: [
    { text: prefix, accent: true },
    { text: "周报", accent: false },
  ],
  monthly: [
    { text: prefix, accent: true },
    { text: "月报", accent: false },
  ],
  archive: [
    { text: "日报", accent: false },
    { text: "合订本", accent: true },
  ],
};

type PathCmd =
  | { t: "M"; x: number; y: number }
  | { t: "L"; x: number; y: number }
  | { t: "Q"; x1: number; y1: number; x: number; y: number }
  | { t: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { t: "Z" };

interface GlyphOutline {
  box: { x1: number; y1: number; x2: number; y2: number };
  cmds: PathCmd[];
}

async function loadGlyphsOpentype(chars: string[]): Promise<Map<string, GlyphOutline> | null> {
  let opentype: typeof import("opentype.js");
  try {
    opentype = (await import("opentype.js")).default ?? (await import("opentype.js"));
  } catch {
    return null;
  }
  const buf = readFileSync(FONT_PATH);
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const map = new Map<string, GlyphOutline>();
  for (const ch of chars) {
    if (font.charToGlyphIndex(ch) === 0) throw new Error(`Missing glyph "${ch}" in ${FONT_PATH}`);
    const p = font.getPath(ch, 0, 0, 1000);
    const b = p.getBoundingBox();
    const cmds: PathCmd[] = p.commands.map((c) => {
      if (c.type === "M" || c.type === "L") return { t: c.type, x: c.x, y: c.y };
      if (c.type === "Q") return { t: "Q", x1: c.x1, y1: c.y1, x: c.x, y: c.y };
      if (c.type === "C") return { t: "C", x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, x: c.x, y: c.y };
      return { t: "Z" };
    });
    map.set(ch, { box: { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 }, cmds });
  }
  return map;
}

function loadGlyphsCoreText(chars: string[]): Map<string, GlyphOutline> {
  const swiftSrc = `
import Foundation
import CoreText
import CoreGraphics

let fontPath = CommandLine.arguments[1]
let charsArg = CommandLine.arguments[2]
let url = URL(fileURLWithPath: fontPath) as CFURL
guard let descs = CTFontManagerCreateFontDescriptorsFromURL(url) as? [CTFontDescriptor], let desc = descs.first else {
  fputs("failed to load font descriptor\\n", stderr); exit(1)
}
let font = CTFontCreateWithFontDescriptor(desc, 1000.0, nil)
var result: [String: Any] = [:]

for ch in charsArg {
  let utf16 = Array(String(ch).utf16)
  var glyphs = [CGGlyph](repeating: 0, count: utf16.count)
  if !CTFontGetGlyphsForCharacters(font, utf16, &glyphs, utf16.count) || glyphs[0] == 0 {
    fputs("missing glyph: \\(ch)\\n", stderr); exit(2)
  }
  guard let cgPath = CTFontCreatePathForGlyph(font, glyphs[0], nil) else {
    fputs("empty path: \\(ch)\\n", stderr); exit(3)
  }
  let bbox = cgPath.boundingBoxOfPath
  var cmds: [[String: Any]] = []
  cgPath.applyWithBlock { elemPtr in
    let elem = elemPtr.pointee
    let pts = elem.points
    switch elem.type {
    case .moveToPoint:
      cmds.append(["t": "M", "x": Double(pts[0].x), "y": Double(-pts[0].y)])
    case .addLineToPoint:
      cmds.append(["t": "L", "x": Double(pts[0].x), "y": Double(-pts[0].y)])
    case .addQuadCurveToPoint:
      cmds.append(["t": "Q", "x1": Double(pts[0].x), "y1": Double(-pts[0].y), "x": Double(pts[1].x), "y": Double(-pts[1].y)])
    case .addCurveToPoint:
      cmds.append(["t": "C", "x1": Double(pts[0].x), "y1": Double(-pts[0].y), "x2": Double(pts[1].x), "y2": Double(-pts[1].y), "x": Double(pts[2].x), "y": Double(-pts[2].y)])
    case .closeSubpath:
      cmds.append(["t": "Z"])
    @unknown default:
      break
    }
  }
  // CoreText Y-up -> SVG Y-down: y1 = -maxY, y2 = -minY
  result[String(ch)] = [
    "box": ["x1": Double(bbox.minX), "y1": Double(-bbox.maxY), "x2": Double(bbox.maxX), "y2": Double(-bbox.minY)],
    "cmds": cmds
  ]
}
let data = try JSONSerialization.data(withJSONObject: result, options: [])
FileHandle.standardOutput.write(data)
`;
  const raw = execFileSync("/usr/bin/swift", ["-", FONT_PATH, chars.join("")], {
    input: swiftSrc,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  const parsed = JSON.parse(raw) as Record<string, GlyphOutline>;
  return new Map(Object.entries(parsed));
}

function formatPath(cmds: PathCmd[], originX: number, baselineY: number, scale: number): string {
  const f = (n: number) => Number(n.toFixed(1));
  const out: string[] = [];
  for (const c of cmds) {
    if (c.t === "M" || c.t === "L") {
      out.push(`${c.t}${f(originX + c.x * scale)} ${f(baselineY + c.y * scale)}`);
    } else if (c.t === "Q") {
      out.push(`Q${f(originX + c.x1 * scale)} ${f(baselineY + c.y1 * scale)} ${f(originX + c.x * scale)} ${f(baselineY + c.y * scale)}`);
    } else if (c.t === "C") {
      out.push(
        `C${f(originX + c.x1 * scale)} ${f(baselineY + c.y1 * scale)} ${f(originX + c.x2 * scale)} ${f(baselineY + c.y2 * scale)} ${f(originX + c.x * scale)} ${f(baselineY + c.y * scale)}`,
      );
    } else {
      out.push("Z");
    }
  }
  return out.join("");
}

const chars = [...new Set(Object.values(NAMEPLATES).flatMap((parts) => parts.flatMap((p) => [...p.text])))];
const glyphs = (await loadGlyphsOpentype(chars)) ?? loadGlyphsCoreText(chars);

function fit(group: string[], height: number) {
  const top = Math.min(...group.map((ch) => glyphs.get(ch)!.box.y1));
  const bottom = Math.max(...group.map((ch) => glyphs.get(ch)!.box.y2));
  const size = (1000 * height) / (bottom - top);
  return { size, baseline: -((top + bottom) / 2) * (size / 1000) };
}

const cjkChars = chars.filter((ch) => !isLatin(ch));
const latinChars = chars.filter(isLatin);
const cjk = cjkChars.length ? fit(cjkChars, H) : fit(latinChars, CAPS);
const latin = latinChars.length ? fit(latinChars, CAPS) : cjk;

const out: Record<string, { viewBox: string; accent: string; ink: string }> = {};
for (const [name, parts] of Object.entries(NAMEPLATES)) {
  const accent: string[] = [];
  const ink: string[] = [];
  let x = MARGIN;
  let prev: string | null = null;
  for (const part of parts) {
    for (const ch of part.text) {
      const { size, baseline } = isLatin(ch) ? latin : cjk;
      const g = glyphs.get(ch)!;
      const scale = size / 1000;
      if (prev) x += gap(prev, ch);
      const origin = x - g.box.x1 * scale;
      (part.accent ? accent : ink).push(formatPath(g.cmds, origin, baseline, scale));
      x = origin + g.box.x2 * scale;
      prev = ch;
    }
  }
  const half = Math.max(H, CAPS) / 2 + MARGIN;
  out[name] = {
    viewBox: `0 ${(-half).toFixed(1)} ${(x + MARGIN).toFixed(1)} ${(2 * half).toFixed(1)}`,
    accent: accent.join(" "),
    ink: ink.join(" "),
  };
}

const target = path.join(REPO_ROOT, "site/brand/nameplates");
mkdirSync(target, { recursive: true });
for (const [name, n] of Object.entries(out)) {
  writeFileSync(
    path.join(target, `${name}.svg`),
    `<!-- Generated by scripts/nameplates.ts. Noto Sans SC Bold (SIL OFL 1.1). -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n.viewBox}"><path id="accent" d="${n.accent}"/><path id="ink" d="${n.ink}"/></svg>\n`,
  );
}
writeFileSync(
  path.join(target, "index.json"),
  `${JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.viewBox])), null, 2)}\n`,
);
console.log(
  "nameplates generated:",
  Object.fromEntries(Object.entries(out).map(([k, v]) => [k, `${v.viewBox} · ${((v.accent.length + v.ink.length) / 1000).toFixed(1)} kB`])),
);
