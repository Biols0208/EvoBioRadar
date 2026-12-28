// Native HTML5 MathML renderer for EvoBioRadar /clips LaTeX formulas (zero npm dependencies).
// Uses React.createElement so React 19 strict JSX typing stays clean without global MathML augmentations.
import { createElement, type ReactNode } from "react";
import { parseLatexToAst, type MathNode } from "./latex-math-parser";

function m(tag: string, props: Record<string, unknown> | null, ...children: ReactNode[]): ReactNode {
  return createElement(tag, props, ...children);
}

function renderNode(node: MathNode, key: string): ReactNode {
  switch (node.type) {
    case "ident":
      return m("mi", node.variant ? { key, mathvariant: node.variant } : { key }, node.value);
    case "number":
      return m("mn", { key }, node.value);
    case "op":
      return m("mo", node.stretchy === false ? { key, stretchy: "false" } : { key }, node.value);
    case "text":
      return m("mtext", { key }, node.value);
    case "space":
      return m("mspace", { key, width: node.width });
    case "row":
      return m("mrow", { key }, ...node.children.map((c, i) => renderNode(c, `${key}-${i}`)));
    case "frac":
      return m("mfrac", { key }, renderNode(node.num, `${key}-n`), renderNode(node.den, `${key}-d`));
    case "sqrt":
      return m("msqrt", { key }, renderNode(node.inner, `${key}-r`));
    case "root":
      return m("mroot", { key }, renderNode(node.inner, `${key}-r`), renderNode(node.index, `${key}-i`));
    case "sub":
      return m("msub", { key }, renderNode(node.base, `${key}-b`), renderNode(node.sub, `${key}-s`));
    case "sup":
      return m("msup", { key }, renderNode(node.base, `${key}-b`), renderNode(node.sup, `${key}-p`));
    case "subsup":
      return m(
        "msubsup",
        { key },
        renderNode(node.base, `${key}-b`),
        renderNode(node.sub, `${key}-s`),
        renderNode(node.sup, `${key}-p`),
      );
    case "over":
      return m("mover", { key, accent: "true" }, renderNode(node.base, `${key}-b`), renderNode(node.accent, `${key}-o`));
    case "under":
      return m("munder", { key }, renderNode(node.base, `${key}-b`), renderNode(node.under, `${key}-u`));
    case "underover":
      return m(
        "munderover",
        { key },
        renderNode(node.base, `${key}-b`),
        renderNode(node.under, `${key}-u`),
        renderNode(node.over, `${key}-o`),
      );
    case "fenced":
      return m(
        "mrow",
        { key },
        node.open ? m("mo", { key: `${key}-o`, stretchy: "true" }, node.open) : null,
        renderNode(node.inner, `${key}-m`),
        node.close ? m("mo", { key: `${key}-c`, stretchy: "true" }, node.close) : null,
      );
    case "table":
      return m(
        "mtable",
        { key, columnalign: node.align === "left" ? "left" : "center", rowspacing: "0.35em", columnspacing: "0.6em" },
        ...node.rows.map((row, ri) =>
          m(
            "mtr",
            { key: `${key}-r${ri}` },
            ...row.map((cell, ci) => m("mtd", { key: `${key}-r${ri}c${ci}` }, renderNode(cell, `${key}-r${ri}c${ci}-x`))),
          ),
        ),
      );
  }
}

export function LatexMath({ tex, display = false }: { tex: string; display?: boolean }) {
  const ast = parseLatexToAst(tex);
  const mathEl = m(
    "math",
    {
      xmlns: "http://www.w3.org/1998/Math/MathML",
      display: display ? "block" : "inline",
      style: display ? { fontSize: "1.1em" } : { fontSize: "1.02em", verticalAlign: "-0.05em" },
    },
    renderNode(ast, "m"),
  );

  if (display) {
    return (
      <div
        className="my-3 overflow-x-auto rounded-lg border border-line-soft bg-bg/70 px-3.5 py-2.5 text-center text-ink"
        title={tex.trim()}
      >
        {mathEl}
      </div>
    );
  }

  return (
    <span className="mx-0.5 inline-block max-w-full align-baseline text-ink" title={tex.trim()}>
      {mathEl}
    </span>
  );
}
