// Zero-dependency recursive-descent LaTeX -> MathML AST parser for EvoBioRadar /clips.
// Safely parses ChatGPT / scientific Markdown formulas without eval, dangerouslySetInnerHTML, or npm deps.

export type MathNode =
  | { type: "ident"; value: string; variant?: "normal" | "bold" | "italic" | "double-struck" }
  | { type: "number"; value: string }
  | { type: "op"; value: string; stretchy?: boolean }
  | { type: "text"; value: string }
  | { type: "space"; width: string }
  | { type: "row"; children: MathNode[] }
  | { type: "frac"; num: MathNode; den: MathNode }
  | { type: "sqrt"; inner: MathNode }
  | { type: "root"; inner: MathNode; index: MathNode }
  | { type: "sub"; base: MathNode; sub: MathNode }
  | { type: "sup"; base: MathNode; sup: MathNode }
  | { type: "subsup"; base: MathNode; sub: MathNode; sup: MathNode }
  | { type: "over"; base: MathNode; accent: MathNode }
  | { type: "under"; base: MathNode; under: MathNode }
  | { type: "underover"; base: MathNode; under: MathNode; over: MathNode }
  | { type: "fenced"; open: string; close: string; inner: MathNode }
  | { type: "table"; rows: MathNode[][]; align?: "left" | "center" };

const GREEK: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "ϖ",
  rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ",
  phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};

const OPERATORS: Record<string, string> = {
  times: "×", cdot: "⋅", div: "÷", pm: "±", mp: "∓", ast: "∗", star: "⋆",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", sim: "∼", simeq: "≃", equiv: "≡", cong: "≅", propto: "∝",
  ll: "≪", gg: "≫", lt: "<", gt: ">",
  in: "∈", notin: "∉", ni: "∋", subset: "⊂", subseteq: "⊆", supset: "⊃", supseteq: "⊇",
  cup: "∪", cap: "∩", setminus: "∖", emptyset: "∅", varnothing: "∅",
  to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔",
  Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", implies: "⟹", iff: "⟺",
  mapsto: "↦", uparrow: "↑", downarrow: "↓",
  sum: "∑", prod: "∏", int: "∫", iint: "∬", oint: "∮",
  partial: "∂", nabla: "∇", infty: "∞", forall: "∀", exists: "∃",
  ldots: "…", cdots: "⋯", dots: "…", vdots: "⋮", ddots: "⋱",
  degree: "°", prime: "′", perp: "⊥", parallel: "∥",
  langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉",
  vert: "|", Vert: "‖", mid: "|",
};

const BIG_OPS = new Set(["∑", "∏", "∫", "∬", "∮", "lim", "max", "min", "sup", "inf", "arg max", "arg min"]);

const FUNCTIONS = new Set([
  "log", "ln", "exp", "sin", "cos", "tan", "cot", "sec", "csc",
  "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
  "max", "min", "sup", "inf", "lim", "arg", "det", "dim", "ker", "Pr", "rank", "mod",
]);

const ACCENTS: Record<string, string> = {
  hat: "^", widehat: "^", bar: "¯", overline: "¯", tilde: "~", widetilde: "~",
  vec: "→", dot: "˙", ddot: "¨", underline: "_",
};

const SPACES: Record<string, string> = {
  ",": "0.17em",
  ";": "0.28em",
  ":": "0.22em",
  "!": "0em",
  " ": "0.25em",
  quad: "1em",
  qquad: "2em",
};

function wrapRow(nodes: MathNode[]): MathNode {
  if (nodes.length === 0) return { type: "text", value: "" };
  if (nodes.length === 1) return nodes[0]!;
  return { type: "row", children: nodes };
}

class LatexParser {
  private readonly s: string;
  private pos = 0;

  constructor(input: string) {
    this.s = input;
  }

  private eof(): boolean {
    return this.pos >= this.s.length;
  }

  private peek(): string {
    return this.s[this.pos] ?? "";
  }

  private skipSpaces(): void {
    while (!this.eof() && /\s/.test(this.s[this.pos]!)) this.pos++;
  }

  private readCommand(): string {
    this.pos++; // skip backslash
    if (this.eof()) return "";
    const ch = this.s[this.pos]!;
    if (!/[A-Za-z]/.test(ch)) {
      this.pos++;
      return ch;
    }
    const start = this.pos;
    while (!this.eof() && /[A-Za-z]/.test(this.s[this.pos]!)) this.pos++;
    return this.s.slice(start, this.pos);
  }

  private readBraceRaw(): string {
    this.skipSpaces();
    if (this.peek() !== "{") {
      if (this.eof()) return "";
      if (this.peek() === "\\") return `\\${this.readCommand()}`;
      return this.s[this.pos++]!;
    }
    this.pos++; // skip {
    let depth = 1;
    const start = this.pos;
    while (!this.eof() && depth > 0) {
      const ch = this.s[this.pos++]!;
      if (ch === "\\" && !this.eof()) {
        this.pos++;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    return this.s.slice(start, depth === 0 ? this.pos - 1 : this.pos);
  }

  private readOptionalBracketRaw(): string | null {
    this.skipSpaces();
    if (this.peek() !== "[") return null;
    this.pos++;
    let depth = 1;
    const start = this.pos;
    while (!this.eof() && depth > 0) {
      const ch = this.s[this.pos++]!;
      if (ch === "[") depth++;
      else if (ch === "]") depth--;
    }
    return this.s.slice(start, depth === 0 ? this.pos - 1 : this.pos);
  }

  private readDelimiter(): string {
    this.skipSpaces();
    if (this.eof()) return "";
    const ch = this.peek();
    if (ch === "\\") {
      const cmd = this.readCommand();
      if (cmd === "{" || cmd === "}") return cmd;
      if (cmd === "|") return "‖";
      return OPERATORS[cmd] ?? cmd;
    }
    this.pos++;
    return ch === "." ? "" : ch;
  }

  private readScriptAtom(): MathNode {
    this.skipSpaces();
    if (this.eof()) return { type: "text", value: "" };
    if (this.peek() === "{") {
      this.pos++;
      return this.parseSequence("}");
    }
    return this.parseAtom();
  }

  private parseEnvironment(envName: string): MathNode {
    const endToken = `\\end{${envName}}`;
    const endIdx = this.s.indexOf(endToken, this.pos);
    const body = endIdx >= 0 ? this.s.slice(this.pos, endIdx) : this.s.slice(this.pos);
    this.pos = endIdx >= 0 ? endIdx + endToken.length : this.s.length;

    const rawRows = body.split(/\\\\(?:\[[^\]]*\])?/);
    const rows: MathNode[][] = [];
    for (const r of rawRows) {
      const trimmed = r.trim();
      if (!trimmed && rawRows.length > 1) continue;
      const cells = r.split("&").map((c) => new LatexParser(c).parseSequence(null));
      rows.push(cells);
    }

    const table: MathNode = {
      type: "table",
      rows,
      align: envName === "cases" || envName.startsWith("align") ? "left" : "center",
    };
    if (envName === "cases") return { type: "fenced", open: "{", close: "", inner: table };
    if (envName === "pmatrix") return { type: "fenced", open: "(", close: ")", inner: table };
    if (envName === "bmatrix") return { type: "fenced", open: "[", close: "]", inner: table };
    if (envName === "Bmatrix") return { type: "fenced", open: "{", close: "}", inner: table };
    if (envName === "vmatrix") return { type: "fenced", open: "|", close: "|", inner: table };
    if (envName === "Vmatrix") return { type: "fenced", open: "‖", close: "‖", inner: table };
    return table;
  }

  private parseAtom(): MathNode {
    this.skipSpaces();
    if (this.eof()) return { type: "text", value: "" };
    const ch = this.peek();

    if (ch === "{") {
      this.pos++;
      return this.parseSequence("}");
    }

    if (ch === "\\") {
      const cmd = this.readCommand();
      if (!cmd) return { type: "text", value: "" };

      // Escaped literal characters
      if (["%", "_", "{", "}", "&", "$", "#"].includes(cmd)) {
        return { type: "text", value: cmd };
      }
      if (cmd in SPACES) {
        return { type: "space", width: SPACES[cmd]! };
      }
      if (cmd === "displaystyle" || cmd === "textstyle" || cmd === "scriptstyle" || cmd === "limits" || cmd === "nolimits") {
        return { type: "text", value: "" };
      }
      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac" || cmd === "cfrac") {
        const num = this.readScriptAtom();
        const den = this.readScriptAtom();
        return { type: "frac", num, den };
      }
      if (cmd === "sqrt") {
        const opt = this.readOptionalBracketRaw();
        const inner = this.readScriptAtom();
        if (opt !== null && opt.trim()) {
          return { type: "root", inner, index: new LatexParser(opt).parseSequence(null) };
        }
        return { type: "sqrt", inner };
      }
      if (cmd === "mathrm" || cmd === "text" || cmd === "textrm" || cmd === "operatorname" || cmd === "operatorname*") {
        const raw = this.readBraceRaw().replace(/\\_/g, "_").replace(/\\%/g, "%").replace(/\\ /g, " ");
        return { type: "text", value: raw };
      }
      if (cmd === "mathbf" || cmd === "textbf" || cmd === "bm" || cmd === "boldsymbol") {
        const raw = this.readBraceRaw();
        return { type: "ident", value: raw, variant: "bold" };
      }
      if (cmd === "mathit" || cmd === "textit") {
        const raw = this.readBraceRaw();
        return { type: "ident", value: raw, variant: "italic" };
      }
      if (cmd === "mathbb") {
        const raw = this.readBraceRaw();
        return { type: "ident", value: raw, variant: "double-struck" };
      }
      if (cmd in ACCENTS) {
        const base = this.readScriptAtom();
        if (cmd === "underline") {
          return { type: "under", base, under: { type: "op", value: "_" } };
        }
        return { type: "over", base, accent: { type: "op", value: ACCENTS[cmd]! } };
      }
      if (cmd === "left") {
        const open = this.readDelimiter();
        const inner = this.parseSequence("\\right");
        const close = this.readDelimiter();
        return { type: "fenced", open, close, inner };
      }
      if (cmd === "begin") {
        const envName = this.readBraceRaw().trim();
        return this.parseEnvironment(envName);
      }
      if (cmd in GREEK) {
        return { type: "ident", value: GREEK[cmd]! };
      }
      if (cmd in OPERATORS) {
        return { type: "op", value: OPERATORS[cmd]! };
      }
      if (FUNCTIONS.has(cmd)) {
        return { type: "ident", value: cmd, variant: "normal" };
      }
      // Graceful fallback for unknown commands
      return { type: "ident", value: cmd, variant: "normal" };
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const start = this.pos;
      while (!this.eof() && /[0-9.]/.test(this.s[this.pos]!)) this.pos++;
      return { type: "number", value: this.s.slice(start, this.pos) };
    }

    // Single Latin variable letter
    if (/[A-Za-z]/.test(ch)) {
      this.pos++;
      return { type: "ident", value: ch };
    }

    // Operators / punctuation
    this.pos++;
    if (ch === "-") return { type: "op", value: "−" };
    if (ch === "*") return { type: "op", value: "∗" };
    if ("+=<>/()[]|,.:;!?~'".includes(ch)) return { type: "op", value: ch };
    return { type: "text", value: ch };
  }

  private parseWithScripts(): MathNode {
    let base = this.parseAtom();
    let sub: MathNode | null = null;
    let sup: MathNode | null = null;

    for (;;) {
      this.skipSpaces();
      const ch = this.peek();
      if (ch === "_" && sub === null) {
        this.pos++;
        sub = this.readScriptAtom();
      } else if (ch === "^" && sup === null) {
        this.pos++;
        sup = this.readScriptAtom();
      } else {
        break;
      }
    }

    const baseVal = base.type === "op" || base.type === "ident" ? base.value : "";
    const isBig = BIG_OPS.has(baseVal);
    if (sub && sup) {
      return isBig ? { type: "underover", base, under: sub, over: sup } : { type: "subsup", base, sub, sup };
    }
    if (sub) {
      return isBig ? { type: "under", base, under: sub } : { type: "sub", base, sub };
    }
    if (sup) {
      return isBig ? { type: "over", base, accent: sup } : { type: "sup", base, sup };
    }
    return base;
  }

  parseSequence(stopToken: "}" | "\\right" | null): MathNode {
    const nodes: MathNode[] = [];
    while (!this.eof()) {
      this.skipSpaces();
      if (this.eof()) break;
      if (stopToken === "}" && this.peek() === "}") {
        this.pos++;
        break;
      }
      if (stopToken === "\\right" && this.s.startsWith("\\right", this.pos) && !/[A-Za-z]/.test(this.s[this.pos + 6] ?? "")) {
        this.pos += 6;
        break;
      }
      const next = this.parseWithScripts();
      if (next.type === "text" && next.value === "") continue;
      nodes.push(next);
    }
    return wrapRow(nodes);
  }
}

export function parseLatexToAst(latex: string): MathNode {
  const cleaned = latex.trim();
  if (!cleaned) return { type: "text", value: "" };
  try {
    return new LatexParser(cleaned).parseSequence(null);
  } catch {
    return { type: "text", value: cleaned };
  }
}
