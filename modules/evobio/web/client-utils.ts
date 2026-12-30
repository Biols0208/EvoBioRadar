// Shared lightweight browser utilities for EvoBioRadar web modules.

/** Safely parses a JSON response without throwing SyntaxError on HTML 502/504/413 proxy error pages. */
export async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Triggers a browser download for a UTF-8 text/Markdown file and immediately releases the object URL. */
export function downloadTextFile(filename: string, content: string, mime = "text/markdown;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Formats token counts cleanly (e.g. 12500 -> "12.5k", 1500000 -> "1.50M"). */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}
