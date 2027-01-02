// Pure React Markdown renderer for EvoBioRadar /clips (AI chats, Markdown notes, WeChat snapshots).
// Zero dangerouslySetInnerHTML, zero extra dependencies; safe against untrusted HTML.
import { Fragment, useState, type ReactNode } from "react";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { LatexMath } from "./LatexMath";

function stripFrontmatter(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n?/, "");
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url.trim());
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Order matters: math delimiters (\(...\), $...$) and code run before italic/bold so underscores never break formulas.
  const tokenRe = /(\\\(([\s\S]+?)\\\)|\$([^\s$](?:[^$\n]*?[^\s$])?)\$|!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|(https?:\/\/[^\s<>）)]+))/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text))) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const key = `${keyPrefix}-${idx++}`;
    if (match[2] !== undefined) {
      nodes.push(<LatexMath key={key} tex={match[2]} />);
    } else if (match[3] !== undefined && !/^\d[\d,.]*$/.test(match[3].trim())) {
      nodes.push(<LatexMath key={key} tex={match[3]} />);
    } else if (match[3] !== undefined) {
      nodes.push(match[0]);
    } else if (match[4] !== undefined && match[5] !== undefined && isSafeHttpUrl(match[5])) {
      nodes.push(
        <img
          key={key}
          src={match[5]}
          alt={match[4] || "image"}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="my-2 block max-h-[420px] max-w-full rounded-lg border border-line-soft bg-bg-sunk object-contain"
        />,
      );
    } else if (match[6] !== undefined && match[7] !== undefined && isSafeHttpUrl(match[7])) {
      nodes.push(
        <a
          key={key}
          href={match[7]}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
        >
          {match[6]}
        </a>,
      );
    } else if (match[8] !== undefined) {
      nodes.push(
        <code key={key} className="mono rounded bg-bg-sunk px-1.5 py-0.5 text-[0.9em] text-ink">
          {match[8]}
        </code>,
      );
    } else if (match[9] !== undefined || match[10] !== undefined) {
      const inner = match[9] ?? match[10] ?? "";
      nodes.push(<strong key={key} className="font-semibold text-ink">{renderInline(inner, key)}</strong>);
    } else if (match[11] !== undefined) {
      nodes.push(<del key={key} className="text-ink-4">{renderInline(match[11], key)}</del>);
    } else if (match[12] !== undefined) {
      nodes.push(<em key={key} className="italic">{renderInline(match[12], key)}</em>);
    } else if (match[13] !== undefined && isSafeHttpUrl(match[13])) {
      nodes.push(
        <a
          key={key}
          href={match[13]}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
        >
          {match[13]}
        </a>,
      );
    } else {
      nodes.push(match[0]);
    }
    lastIdx = tokenRe.lastIndex;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-line bg-bg">
      <div className="flex items-center justify-between border-b border-line-soft bg-bg-sunk px-3 py-1 text-[11px] text-ink-4">
        <span className="mono font-medium uppercase">{lang || "code"}</span>
        <button
          type="button"
          onClick={() => {
            void tryCopyText(code).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="rounded px-1.5 py-0.5 text-ink-3 hover:bg-surface hover:text-accent"
        >
          {copied ? "已复制" : "复制代码"}
        </button>
      </div>
      <pre className="mono overflow-x-auto p-3 text-[12px] leading-relaxed text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function isTableSeparator(line: string): boolean {
  const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

export function MarkdownPreview({
  content,
  variant = "default",
}: {
  content: string;
  variant?: "default" | "article";
}) {
  const isArticle = variant === "article";
  const lines = stripFrontmatter(content).split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let bKey = 0;

  while (i < lines.length) {
    const loopStart = i;
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (supports ```{r, fig.width=6}, ```python title="demo", ````, etc.)
    const fence = /^(`{3,})(.*)$/.exec(trimmed);
    if (fence) {
      const fenceTicks = fence[1]!;
      const rawInfo = (fence[2] ?? "").trim();
      const lang = /^[{\s.]*([A-Za-z0-9_+#.-]+)/.exec(rawInfo)?.[1] ?? "";
      const closeFenceRe = new RegExp(`^\`{${fenceTicks.length},}\\s*$`);
      i++;
      const buf: string[] = [];
      while (i < lines.length && !closeFenceRe.test(lines[i]!.trim())) {
        buf.push(lines[i++]!);
      }
      if (i < lines.length) i++;
      blocks.push(<CodeBlock key={`b-${bKey++}`} lang={lang} code={buf.join("\n")} />);
      continue;
    }

    // Block math: \[ ... \] (single-line or multi-line)
    if (trimmed.startsWith("\\[")) {
      const rest = trimmed.slice(2);
      const sameLineEnd = rest.indexOf("\\]");
      if (sameLineEnd >= 0) {
        blocks.push(<LatexMath key={`b-${bKey++}`} tex={rest.slice(0, sameLineEnd)} display />);
        i++;
        continue;
      }
      const buf: string[] = rest.trim() ? [rest] : [];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const endPos = cur.indexOf("\\]");
        if (endPos >= 0) {
          if (cur.slice(0, endPos).trim()) buf.push(cur.slice(0, endPos));
          i++;
          break;
        }
        buf.push(cur);
        i++;
      }
      blocks.push(<LatexMath key={`b-${bKey++}`} tex={buf.join("\n")} display />);
      continue;
    }

    // Block math: $$ ... $$ (single-line or multi-line)
    if (trimmed.startsWith("$$")) {
      const rest = trimmed.slice(2);
      const sameLineEnd = rest.indexOf("$$");
      if (sameLineEnd >= 0) {
        blocks.push(<LatexMath key={`b-${bKey++}`} tex={rest.slice(0, sameLineEnd)} display />);
        i++;
        continue;
      }
      const buf: string[] = rest.trim() ? [rest] : [];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const endPos = cur.indexOf("$$");
        if (endPos >= 0) {
          if (cur.slice(0, endPos).trim()) buf.push(cur.slice(0, endPos));
          i++;
          break;
        }
        buf.push(cur);
        i++;
      }
      blocks.push(<LatexMath key={`b-${bKey++}`} tex={buf.join("\n")} display />);
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push(<hr key={`b-${bKey++}`} className="my-3 border-line-soft" />);
      i++;
      continue;
    }

    // Heading (# .. ######)
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const lvl = heading[1]!.length;
      const text = heading[2]!.trim();
      const k = `b-${bKey++}`;
      if (lvl === 1) {
        blocks.push(
          <h1
            key={k}
            className={
              isArticle
                ? "mb-3 mt-6 border-b border-line-soft pb-2 text-[20px] font-bold leading-snug text-ink first:mt-0"
                : "mb-2 mt-4 text-ui-heading-sm font-bold text-ink first:mt-0"
            }
          >
            {renderInline(text, k)}
          </h1>,
        );
      } else if (lvl === 2) {
        blocks.push(
          <h2
            key={k}
            className={
              isArticle
                ? "mb-2.5 mt-6 border-l-[3px] border-accent pl-3 text-[17.5px] font-bold leading-snug text-ink first:mt-0"
                : "mb-1.5 mt-3.5 text-ui-body-plus font-semibold text-ink first:mt-0"
            }
          >
            {renderInline(text, k)}
          </h2>,
        );
      } else if (lvl === 3) {
        blocks.push(
          <h3
            key={k}
            className={
              isArticle
                ? "mb-2 mt-5 border-l-2 border-accent/60 pl-2.5 text-[16px] font-semibold leading-snug text-ink first:mt-0"
                : "mb-1 mt-3 text-ui-body font-semibold text-ink first:mt-0"
            }
          >
            {renderInline(text, k)}
          </h3>,
        );
      } else {
        blocks.push(
          <h4
            key={k}
            className={
              isArticle
                ? "mb-1.5 mt-4 text-[15px] font-semibold text-ink first:mt-0"
                : "mb-1 mt-2.5 text-ui-caption-lg font-semibold text-ink-2 first:mt-0"
            }
          >
            {renderInline(text, k)}
          </h4>,
        );
      }
      i++;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const header = splitTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
        bodyRows.push(splitTableRow(lines[i++]!));
      }
      const k = `b-${bKey++}`;
      blocks.push(
        <div key={k} className="my-2.5 overflow-x-auto rounded-lg border border-line-soft">
          <table className="min-w-full border-collapse text-left text-ui-caption">
            <thead className="bg-bg-sunk text-ink">
              <tr>
                {header.map((cell, ci) => (
                  <th key={`${k}-h-${ci}`} className="border-b border-line px-2.5 py-1.5 font-semibold">
                    {renderInline(cell, `${k}-h-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={`${k}-r-${ri}`} className="border-b border-line-soft last:border-b-0">
                  {row.map((cell, ci) => (
                    <td key={`${k}-r-${ri}-${ci}`} className="px-2.5 py-1.5 text-ink-2">
                      {renderInline(cell, `${k}-r-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        buf.push(lines[i++]!.trim().replace(/^>\s?/, ""));
      }
      const k = `b-${bKey++}`;
      blocks.push(
        <blockquote
          key={k}
          className={
            isArticle
              ? "my-4 rounded-r-lg border-l-[3px] border-accent/55 bg-bg-sunk/60 px-4 py-2.5 text-[14.5px] leading-[1.8] text-ink-3"
              : "my-2 border-l-2 border-accent/60 bg-accent/[0.04] px-3 py-1.5 text-ink-2"
          }
        >
          {buf.map((l, li) => (
            <p key={`${k}-${li}`} className={li > 0 ? "mt-1" : ""}>
              {renderInline(l, `${k}-${li}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Lists (- / * / + or 1. / 1)) with indentation awareness for nested bullets
    if (/^[-*+]\s+/.test(trimmed) || /^\d+[.、)]\s+/.test(trimmed)) {
      const ordered = /^\d+[.、)]\s+/.test(trimmed);
      const listItems: Array<{ text: string; indent: number }> = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const lt = l.trim();
        if (!lt) break;
        const leadSpaces = /^(\s*)/.exec(l)?.[1]?.replace(/\t/g, "  ").length ?? 0;
        if (/^[-*+]\s+/.test(lt)) {
          listItems.push({ text: lt.replace(/^[-*+]\s+/, ""), indent: Math.floor(leadSpaces / 2) });
          i++;
        } else if (/^\d+[.、)]\s+/.test(lt)) {
          listItems.push({ text: lt.replace(/^\d+[.、)]\s+/, ""), indent: Math.floor(leadSpaces / 2) });
          i++;
        } else if (leadSpaces >= 2 && listItems.length > 0) {
          listItems[listItems.length - 1]!.text += ` ${lt}`;
          i++;
        } else {
          break;
        }
      }
      const k = `b-${bKey++}`;
      const inner = listItems.map((it, li) => (
        <li
          key={`${k}-${li}`}
          className={`${isArticle ? "leading-[1.85]" : "leading-relaxed"} ${it.indent > 0 ? "ml-4 list-[circle]" : ""}`}
        >
          {renderInline(it.text, `${k}-${li}`)}
        </li>
      ));
      blocks.push(
        ordered
          ? <ol key={k} className={`${isArticle ? "my-3 space-y-1.5 leading-[1.85]" : "my-2 space-y-1"} list-decimal pl-5 text-ink-2`}>{inner}</ol>
          : <ul key={k} className={`${isArticle ? "my-3 space-y-1.5 leading-[1.85]" : "my-2 space-y-1"} list-disc pl-5 text-ink-2`}>{inner}</ul>,
      );
      continue;
    }

    // Paragraph (keep soft line breaks readable for chat logs & Q&A)
    const para: string[] = [];
    while (i < lines.length) {
      const lt = lines[i]!.trim();
      if (
        !lt
        || /^```/.test(lt)
        || lt.startsWith("\\[")
        || lt.startsWith("$$")
        || /^#{1,6}\s+/.test(lt)
        || /^(?:---|\*\*\*|___)\s*$/.test(lt)
        || /^>\s?/.test(lt)
        || /^[-*+]\s+/.test(lt)
        || /^\d+[.、)]\s+/.test(lt)
        || (lt.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      para.push(lines[i++]!.trim());
    }
    // Invariant safety guard: guarantee forward progress even on unexpected syntax edge cases.
    if (para.length === 0 && i === loopStart) {
      para.push(lines[i++]!.trim());
    }
    const k = `b-${bKey++}`;
    const soloImgMatch = para.length === 1
      ? /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/.exec(para[0]!)
      : null;
    if (isArticle && soloImgMatch && isSafeHttpUrl(soloImgMatch[2]!)) {
      const altText = soloImgMatch[1]?.trim() ?? "";
      blocks.push(
        <figure key={k} className="my-5 flex flex-col items-center">
          <img
            src={soloImgMatch[2]!}
            alt={altText || "image"}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="mx-auto max-h-[520px] max-w-full rounded-xl border border-line-soft bg-bg-sunk object-contain shadow-xs"
          />
          {altText && altText.toLowerCase() !== "image" && (
            <figcaption className="mt-2 text-center text-ui-caption text-ink-4">
              {altText}
            </figcaption>
          )}
        </figure>,
      );
      continue;
    }

    blocks.push(
      <p key={k} className={isArticle ? "my-3.5 leading-[1.9] text-ink-2" : "my-2 leading-[1.75] text-ink-2"}>
        {para.map((pl, pi) => (
          <Fragment key={`${k}-${pi}`}>
            {pi > 0 && <br />}
            {renderInline(pl, `${k}-${pi}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return (
    <div
      className={
        isArticle
          ? "space-y-1 text-[15.5px] leading-[1.9] tracking-[0.01em] text-ink-2"
          : "space-y-0.5 text-ui-body-sm"
      }
    >
      {blocks}
    </div>
  );
}
