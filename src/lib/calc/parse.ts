// LaTeX (as produced by MathLive) → expression tree.
//
// The worksheet language follows Mathcad's conventions:
//   name := expr          define a variable
//   f(x, y) := expr       define a function
//   expr =                evaluate and show the result
// Names are runs of letters/digits with an optional subscript (M_1, I_x, θ_1), so `EI` is one
// name and multiplication must be explicit (E·I), exactly as in Mathcad. A number followed by a
// name multiplies (5 kN, 2 m), which is how units are written.

export type Node =
  | { type: "num"; value: number }
  | { type: "id"; name: string }
  | { type: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: Node; b: Node }
  | { type: "neg"; a: Node }
  | { type: "cmp"; op: "<" | ">" | "<=" | ">=" | "!=" | "=="; a: Node; b: Node }
  | { type: "apply"; name: string; args: Node[] }
  | { type: "func"; name: string; args: Node[] }
  | { type: "root"; a: Node; index: Node | null }
  | { type: "abs"; a: Node }
  | { type: "fact"; a: Node }
  | { type: "deriv"; order: number; variable: string; body: Node }
  | { type: "integral"; variable: string; lower: Node; upper: Node; body: Node }
  | { type: "laplace"; inverse: boolean; body: Node }
  | { type: "series"; kind: "sum" | "prod"; variable: string; lower: Node; upper: Node; body: Node };

export type Statement =
  | { kind: "define"; name: string; params: string[] | null; body: Node; show: boolean }
  | { kind: "evaluate"; expr: Node }
  | { kind: "expression"; expr: Node };

export class ParseError extends Error {}

// ---------------------------------------------------------------------------------------------
// Tokens

type Token =
  | { t: "num"; v: string }
  | { t: "letter"; v: string }
  | { t: "cmd"; v: string }
  | { t: "sym"; v: string };

const GREEK: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η",
  theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", rho: "ρ",
  sigma: "σ", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};

/** Built-in functions written as LaTeX commands or \operatorname{…}. */
export const FUNCTIONS = new Set([
  "sin", "cos", "tan", "sec", "csc", "cot", "arcsin", "arccos", "arctan", "asin", "acos", "atan",
  "sinh", "cosh", "tanh", "ln", "log", "exp", "max", "min", "floor", "ceil", "round", "mod", "sign",
  "if", "atan2", "gcd", "lcm", "arg",
]);

const SPACING = new Set([",", ";", ":", "!", " ", "quad", "qquad", "enspace", "thinspace", "medspace", "thickspace", "negthinspace", "displaystyle", "textstyle", "limits", "nolimits"]);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = source;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      // MathLive writes decimal commas as {,}; treat 3{,}5 as 3.5.
      tokens.push({ t: "num", v: s.slice(i, j) });
      i = j;
      continue;
    }
    if (c === "\\") {
      let j = i + 1;
      if (j < s.length && /[a-zA-Z]/.test(s[j])) {
        while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
      } else {
        j++;
      }
      const name = s.slice(i + 1, j);
      i = j;
      if (SPACING.has(name)) continue;
      if (name === "left" || name === "right" || name === "bigl" || name === "bigr" || name === "Bigl" || name === "Bigr") {
        // \left( \right) \left| \left\vert \left. …
        while (i < s.length && /\s/.test(s[i])) i++;
        if (s[i] === "\\") {
          let k = i + 1;
          while (k < s.length && /[a-zA-Z]/.test(s[k])) k++;
          if (k === i + 1) k++;
          const inner = s.slice(i + 1, k);
          i = k;
          if (inner === "vert" || inner === "lvert" || inner === "rvert" || inner === "|") tokens.push({ t: "sym", v: "|" });
          else if (inner === "{" ) tokens.push({ t: "sym", v: "(" });
          else if (inner === "}") tokens.push({ t: "sym", v: ")" });
          else if (inner === "lbrack" || inner === "lbrace") tokens.push({ t: "sym", v: "(" });
          else if (inner === "rbrack" || inner === "rbrace") tokens.push({ t: "sym", v: ")" });
          continue;
        }
        const d = s[i];
        i++;
        if (d === "(" || d === "[") tokens.push({ t: "sym", v: "(" });
        else if (d === ")" || d === "]") tokens.push({ t: "sym", v: ")" });
        else if (d === "|") tokens.push({ t: "sym", v: "|" });
        // "." is an invisible delimiter
        continue;
      }
      if (name === "vert" || name === "lvert" || name === "rvert" || name === "mid") {
        tokens.push({ t: "sym", v: "|" });
        continue;
      }
      if (name === "placeholder") {
        // \placeholder[..]{..}: skip optional and required args
        if (s[i] === "[") i = s.indexOf("]", i) + 1;
        if (s[i] === "{") i = skipGroup(s, i);
        continue;
      }
      if (name === "lbrace" || name === "rbrace") {
        tokens.push({ t: "sym", v: name === "lbrace" ? "(" : ")" });
        continue;
      }
      if (name === "{" || name === "}") {
        tokens.push({ t: "sym", v: name === "{" ? "(" : ")" });
        continue;
      }
      if (name === "%") {
        tokens.push({ t: "letter", v: "%" });
        continue;
      }
      tokens.push({ t: "cmd", v: name });
      continue;
    }
    if (c === "{" && s.startsWith("{,}", i)) {
      tokens.push({ t: "sym", v: "." });
      i += 3;
      continue;
    }
    if (/[a-zA-Z]/.test(c)) {
      tokens.push({ t: "letter", v: c });
      i++;
      continue;
    }
    // Unicode that sometimes slips in.
    const unicode: Record<string, Token> = {
      "·": { t: "sym", v: "*" }, "×": { t: "sym", v: "*" }, "÷": { t: "sym", v: "/" }, "−": { t: "sym", v: "-" },
      "≤": { t: "sym", v: "<=" }, "≥": { t: "sym", v: ">=" }, "≠": { t: "sym", v: "!=" }, "≔": { t: "sym", v: ":=" },
      "°": { t: "letter", v: "°" }, "π": { t: "cmd", v: "pi" }, "Ω": { t: "cmd", v: "Omega" }, "μ": { t: "cmd", v: "mu" },
    };
    if (unicode[c]) {
      tokens.push(unicode[c]);
      i++;
      continue;
    }
    if (c === ":" && s[i + 1] === "=") {
      tokens.push({ t: "sym", v: ":=" });
      i += 2;
      continue;
    }
    tokens.push({ t: "sym", v: c });
    i++;
  }
  // Fold decimal-comma tokens back into numbers: num "." num.
  const folded: Token[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    if (token.t === "sym" && token.v === "." && folded.length && folded[folded.length - 1].t === "num" && tokens[k + 1]?.t === "num") {
      const previous = folded.pop() as { t: "num"; v: string };
      folded.push({ t: "num", v: `${previous.v}.${(tokens[k + 1] as { v: string }).v}` });
      k++;
      continue;
    }
    folded.push(token);
  }
  return folded;
}

function skipGroup(s: string, i: number) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return s.length;
}

// ---------------------------------------------------------------------------------------------
// Parser

const COMPARISON: Record<string, "<" | ">" | "<=" | ">=" | "!="> = {
  "<": "<", ">": ">", lt: "<", gt: ">", le: "<=", leq: "<=", leqslant: "<=", ge: ">=", geq: ">=", geqslant: ">=", ne: "!=", neq: "!=",
};

class Parser {
  private i = 0;
  private integralDepth = 0;

  constructor(private tokens: Token[]) {}

  private peek(offset = 0) {
    return this.tokens[this.i + offset];
  }
  private next() {
    return this.tokens[this.i++];
  }
  private atEnd() {
    return this.i >= this.tokens.length;
  }
  private isSym(v: string, offset = 0) {
    const token = this.peek(offset);
    return token?.t === "sym" && token.v === v;
  }
  private isCmd(v: string, offset = 0) {
    const token = this.peek(offset);
    return token?.t === "cmd" && token.v === v;
  }
  private expectSym(v: string) {
    if (!this.isSym(v)) throw new ParseError(`Expected “${v}”`);
    this.i++;
  }

  /** Tokens of a {…} group (or a single token), consumed. */
  private takeGroup(): Token[] {
    if (this.isSym("{")) {
      this.i++;
      const start = this.i;
      let depth = 1;
      while (!this.atEnd()) {
        const token = this.next();
        if (token.t === "sym" && token.v === "{") depth++;
        else if (token.t === "sym" && token.v === "}") {
          depth--;
          if (depth === 0) return this.tokens.slice(start, this.i - 1);
        }
      }
      throw new ParseError("Unclosed group");
    }
    const token = this.next();
    if (!token) throw new ParseError("Something is missing");
    return [token];
  }

  private parseTokens(tokens: Token[]): Node {
    const parser = new Parser(tokens);
    const node = parser.parseExpression();
    if (!parser.atEnd()) throw new ParseError("Couldn't read the whole expression");
    return node;
  }

  parseStatement(): Statement {
    // Trailing "=" means "show the result".
    let show = false;
    if (this.tokens.length && this.tokens[this.tokens.length - 1].t === "sym" && (this.tokens[this.tokens.length - 1] as { v: string }).v === "=") {
      show = true;
      this.tokens = this.tokens.slice(0, -1);
    }
    const defineAt = this.tokens.findIndex((token) => (token.t === "sym" && token.v === ":=") || (token.t === "cmd" && (token.v === "coloneq" || token.v === "coloneqq" || token.v === "defeq")));
    if (defineAt >= 0) {
      const lhs = new Parser(this.tokens.slice(0, defineAt)).parseDefinitionTarget();
      const body = this.parseTokens(this.tokens.slice(defineAt + 1));
      return { kind: "define", name: lhs.name, params: lhs.params, body, show };
    }
    const expr = this.parseTokens(this.tokens);
    return show ? { kind: "evaluate", expr } : { kind: "expression", expr };
  }

  parseDefinitionTarget(): { name: string; params: string[] | null } {
    const name = this.readName();
    if (!name) throw new ParseError("Put a name on the left of :=");
    if (this.atEnd()) return { name, params: null };
    if (!this.isSym("(")) throw new ParseError("Only a name or f(x) can go left of :=");
    this.i++;
    const params: string[] = [];
    while (!this.isSym(")")) {
      const param = this.readName();
      if (!param) throw new ParseError("Function parameters must be names");
      params.push(param);
      if (this.isSym(",")) this.i++;
      else if (!this.isSym(")")) throw new ParseError("Expected , or ) in the parameter list");
    }
    this.i++;
    if (!this.atEnd()) throw new ParseError("Unexpected text left of :=");
    return { name, params };
  }

  /** Read a name: letters/digits/greek, optional subscript. Returns null if none here. */
  readName(): string | null {
    let base = "";
    while (!this.atEnd()) {
      const token = this.peek();
      if (token.t === "letter") base += token.v;
      else if (token.t === "num" && base) base += token.v;
      else if (token.t === "cmd" && GREEK[token.v] !== undefined) {
        // Greek joins the name too, so kΩ and μm read as single names.
        base += GREEK[token.v];
      } else if (token.t === "cmd" && (token.v === "mathrm" || token.v === "mathit" || token.v === "text" || token.v === "mathbf" || token.v === "operatorname")) {
        if (token.v === "operatorname") break;
        // \mathrm{kN} → part of a name (unless it's \mathrm{d}, a differential)
        const save = this.i;
        this.i++;
        const inner = this.takeGroup();
        // \mathrm{kN\cdot m} or \mathrm{\frac{kN}{m}} is an expression, not a name.
        if (!isPlainName(inner)) {
          this.i = save;
          break;
        }
        const text = inner.map((t) => (t.t === "cmd" ? GREEK[t.v] ?? "" : t.v)).join("");
        if (text === "d" && this.integralDepth > 0) {
          this.i = save;
          break;
        }
        base += text;
        continue; // already moved past the group
      } else if (token.t === "cmd" && token.v === "degree") {
        base += "°";
      } else break;
      this.i++;
    }
    if (!base) return null;
    if (this.isSym("_")) {
      this.i++;
      // R_{\mathrm{LED}} → "R_LED": keep the letters, drop the formatting.
      const sub = this.takeGroup()
        .filter((t) => !(t.t === "cmd" && ["mathrm", "text", "mathit", "mathbf", "operatorname"].includes(t.v)) && !(t.t === "sym" && (t.v === "{" || t.v === "}")))
        .map((t) => (t.t === "cmd" ? GREEK[t.v] ?? t.v : t.v))
        .join("");
      base += `_${sub}`;
    }
    return base;
  }

  parseExpression(): Node {
    return this.parseComparison();
  }

  private parseComparison(): Node {
    let node = this.parseAdditive();
    for (;;) {
      const token = this.peek();
      let op: "<" | ">" | "<=" | ">=" | "!=" | "==" | undefined;
      if (token?.t === "sym" && (token.v === "<" || token.v === ">" || token.v === "<=" || token.v === ">=" || token.v === "!=")) op = token.v as never;
      else if (token?.t === "cmd" && COMPARISON[token.v]) op = COMPARISON[token.v];
      else if (token?.t === "sym" && token.v === "=") op = "==";
      if (!op) return node;
      this.i++;
      node = { type: "cmp", op, a: node, b: this.parseAdditive() };
    }
  }

  private parseAdditive(): Node {
    let node = this.parseMultiplicative();
    for (;;) {
      if (this.isSym("+") || this.isCmd("pm")) {
        this.i++;
        node = { type: "bin", op: "+", a: node, b: this.parseMultiplicative() };
      } else if (this.isSym("-")) {
        this.i++;
        node = { type: "bin", op: "-", a: node, b: this.parseMultiplicative() };
      } else return node;
    }
  }

  private startsDifferential() {
    if (this.integralDepth === 0) return false;
    const token = this.peek();
    if (token?.t === "cmd" && token.v === "differentialD") return true;
    if (token?.t === "cmd" && token.v === "mathrm") {
      const a = this.peek(1);
      const b = this.peek(2);
      const c = this.peek(3);
      return a?.t === "sym" && a.v === "{" && b?.t === "letter" && b.v === "d" && c?.t === "sym" && c.v === "}";
    }
    if (token?.t === "letter" && token.v === "d") {
      const after = this.peek(1);
      // "dx" with nothing (or only a closing bracket) following inside an integral.
      if (after?.t === "letter" || (after?.t === "cmd" && GREEK[after.v] !== undefined)) {
        let k = 1;
        while (this.peek(k)?.t === "letter") k++;
        const rest = this.peek(k);
        return !rest || (rest.t === "sym" && (rest.v === ")" || rest.v === "+" || rest.v === "-" || rest.v === "}")) || rest.t === "sym";
      }
    }
    return false;
  }

  private startsOperand() {
    const token = this.peek();
    if (!token) return false;
    if (this.startsDifferential()) return false;
    if (token.t === "num" || token.t === "letter") return true;
    // A bare "|" is ambiguous (it also closes |x|), so it never starts an implicit product.
    if (token.t === "sym") return token.v === "(";
    if (token.t === "cmd") {
      if (COMPARISON[token.v] || ["cdot", "times", "div", "coloneq", "coloneqq", "pm"].includes(token.v)) return false;
      return true;
    }
    return false;
  }

  private parseMultiplicative(): Node {
    let node = this.parseUnary();
    for (;;) {
      if (this.isSym("*") || this.isCmd("cdot") || this.isCmd("times") || this.isCmd("ast")) {
        this.i++;
        node = { type: "bin", op: "*", a: node, b: this.parseUnary() };
      } else if (this.isSym("/") || this.isCmd("div")) {
        this.i++;
        node = { type: "bin", op: "/", a: node, b: this.parseUnary() };
      } else if (this.startsOperand()) {
        // Implicit multiplication: 5 kN, 2(x+1), (a)(b)
        node = { type: "bin", op: "*", a: node, b: this.parsePower() };
      } else return node;
    }
  }

  private parseUnary(): Node {
    if (this.isSym("-")) {
      this.i++;
      return { type: "neg", a: this.parseUnary() };
    }
    if (this.isSym("+")) {
      this.i++;
      return this.parseUnary();
    }
    return this.parsePower();
  }

  private parsePower(): Node {
    let base = this.parsePostfix();
    while (this.isSym("^")) {
      this.i++;
      const exponentTokens = this.takeGroup();
      // x^\circ is degrees
      if (exponentTokens.length === 1 && exponentTokens[0].t === "cmd" && exponentTokens[0].v === "circ") {
        base = { type: "bin", op: "*", a: base, b: { type: "id", name: "°" } };
        continue;
      }
      if (exponentTokens.length === 1 && exponentTokens[0].t === "cmd" && exponentTokens[0].v === "prime") {
        throw new ParseError("Use d/dx for derivatives");
      }
      base = { type: "bin", op: "^", a: base, b: this.parseTokens(exponentTokens) };
    }
    return base;
  }

  private parsePostfix(): Node {
    let node = this.parsePrimary();
    while (this.isSym("!")) {
      this.i++;
      node = { type: "fact", a: node };
    }
    return node;
  }

  private parseArguments(): Node[] {
    this.expectSym("(");
    const args: Node[] = [];
    if (this.isSym(")")) {
      this.i++;
      return args;
    }
    for (;;) {
      args.push(this.parseExpression());
      if (this.isSym(",") || this.isSym(";")) {
        this.i++;
        continue;
      }
      this.expectSym(")");
      return args;
    }
  }

  private parsePrimary(): Node {
    const token = this.peek();
    if (!token) throw new ParseError("Something is missing");

    if (token.t === "num") {
      this.i++;
      const value = Number(token.v);
      if (!Number.isFinite(value)) throw new ParseError(`“${token.v}” isn't a number`);
      return { type: "num", value };
    }

    if (token.t === "sym" && token.v === "(") {
      this.i++;
      const inner = this.parseExpression();
      this.expectSym(")");
      return inner;
    }

    if (token.t === "sym" && token.v === "|") {
      this.i++;
      const inner = this.parseExpression();
      this.expectSym("|");
      return { type: "abs", a: inner };
    }

    if (token.t === "sym" && token.v === "{") {
      return this.parseTokens(this.takeGroup());
    }

    if (token.t === "cmd") {
      const name = token.v;
      if (name === "frac" || name === "dfrac" || name === "tfrac") {
        this.i++;
        const numerator = this.takeGroup();
        const denominator = this.takeGroup();
        const derivative = matchDerivative(numerator, denominator);
        if (derivative) {
          const body = this.parseUnary();
          return { type: "deriv", order: derivative.order, variable: derivative.variable, body };
        }
        return { type: "bin", op: "/", a: this.parseTokens(numerator), b: this.parseTokens(denominator) };
      }
      if (name === "sqrt") {
        this.i++;
        let index: Node | null = null;
        if (this.isSym("[")) {
          this.i++;
          const start = this.i;
          while (!this.atEnd() && !this.isSym("]")) this.i++;
          index = this.parseTokens(this.tokens.slice(start, this.i));
          this.i++;
        }
        return { type: "root", a: this.parseTokens(this.takeGroup()), index };
      }
      if (name === "pi") {
        this.i++;
        return { type: "id", name: "π" };
      }
      if (name === "infty") {
        this.i++;
        return { type: "id", name: "∞" };
      }
      if (name === "exponentialE") {
        this.i++;
        return { type: "id", name: "e" };
      }
      if (name === "int") return this.parseIntegral();
      if (name === "imaginaryI" || name === "imaginaryJ") {
        this.i++;
        return { type: "id", name: name === "imaginaryI" ? "i" : "j" };
      }
      if (name === "Re" || name === "Im") {
        this.i++;
        const args = this.isSym("(") ? this.parseArguments() : [this.parsePower()];
        return { type: "func", name, args };
      }
      if (name === "mathcal" || name === "mathscr") {
        // 𝓛{f(t)} and 𝓛^{-1}{F(s)}
        this.i++;
        const letter = this.takeGroup().map((t) => ("v" in t ? t.v : "")).join("");
        if (letter !== "L") throw new ParseError(`“\\${name}{${letter}}” isn't supported; 𝓛 is the Laplace transform`);
        let inverse = false;
        if (this.isSym("^")) {
          this.i++;
          const power = this.takeGroup().map((t) => ("v" in t ? t.v : "")).join("");
          if (power !== "-1") throw new ParseError("Write the inverse transform as 𝓛^{-1}");
          inverse = true;
        }
        if (!this.isSym("(")) throw new ParseError(inverse ? "Put F(s) in braces after 𝓛⁻¹" : "Put f(t) in braces after 𝓛");
        this.i++;
        const body = this.parseExpression();
        this.expectSym(")");
        return { type: "laplace", inverse, body };
      }
      if (name === "sum" || name === "prod") return this.parseSeries(name);
      if (name === "operatorname" || FUNCTIONS.has(name)) {
        this.i++;
        let fn = name;
        if (name === "operatorname") fn = this.takeGroup().map((t) => ("v" in t ? t.v : "")).join("");
        if (fn === "asin") fn = "arcsin";
        if (fn === "acos") fn = "arccos";
        if (fn === "atan") fn = "arctan";
        // log_{b}(x)
        let base: Node | null = null;
        if (this.isSym("_")) {
          this.i++;
          base = this.parseTokens(this.takeGroup());
        }
        let power: Node | null = null;
        if (this.isSym("^")) {
          // sin^2(x)
          this.i++;
          power = this.parseTokens(this.takeGroup());
        }
        const args = this.isSym("(") ? this.parseArguments() : [this.parsePower()];
        if (base) args.push(base);
        const call: Node = { type: "func", name: fn, args };
        return power ? { type: "bin", op: "^", a: call, b: power } : call;
      }
      if (name === "mathrm" || name === "mathit" || name === "text" || name === "mathbf") {
        const save = this.i;
        this.i++;
        const inner = this.takeGroup();
        if (!isPlainName(inner)) return this.parseTokens(inner);
        this.i = save;
        return this.parseNameOrCall();
      }
      if (GREEK[name] !== undefined || name === "degree") {
        return this.parseNameOrCall();
      }
      if (name === "lfloor" || name === "lceil") {
        this.i++;
        const inner = this.parseExpression();
        this.i++; // \rfloor / \rceil
        return { type: "func", name: name === "lfloor" ? "floor" : "ceil", args: [inner] };
      }
      throw new ParseError(`“\\${name}” isn't supported yet`);
    }

    if (token.t === "letter") return this.parseNameOrCall();

    throw new ParseError(`Unexpected “${"v" in token ? token.v : "?"}”`);
  }

  private parseNameOrCall(): Node {
    const name = this.readName();
    if (!name) throw new ParseError("Expected a name");
    if (this.isSym("(")) {
      return { type: "apply", name, args: this.parseArguments() };
    }
    return { type: "id", name };
  }

  private readLimits() {
    let lower: Token[] | null = null;
    let upper: Token[] | null = null;
    for (let k = 0; k < 2; k++) {
      if (this.isSym("_")) {
        this.i++;
        lower = this.takeGroup();
      } else if (this.isSym("^")) {
        this.i++;
        upper = this.takeGroup();
      }
    }
    return { lower, upper };
  }

  private parseIntegral(): Node {
    this.i++;
    const { lower, upper } = this.readLimits();
    if (!lower || !upper) throw new ParseError("Give the integral both limits");
    this.integralDepth++;
    const body = this.parseAdditive();
    // Differential: \mathrm{d}x, \differentialD x, or d x
    let variable: string | null = null;
    if (this.isCmd("differentialD")) {
      this.i++;
      variable = this.readName();
    } else if (this.isCmd("mathrm")) {
      this.i++;
      this.takeGroup();
      variable = this.readName();
    } else if (this.peek()?.t === "letter" && (this.peek() as { v: string }).v === "d") {
      this.i++;
      variable = this.readName();
    }
    this.integralDepth--;
    if (!variable) throw new ParseError("End the integral with dx (or d and the variable)");
    return { type: "integral", variable, lower: this.parseTokens(lower), upper: this.parseTokens(upper), body };
  }

  private parseSeries(kind: "sum" | "prod"): Node {
    this.i++;
    const { lower, upper } = this.readLimits();
    if (!lower || !upper) throw new ParseError(`Give the ${kind === "sum" ? "sum" : "product"} both limits, like i=1 to n`);
    const equals = lower.findIndex((t) => t.t === "sym" && t.v === "=");
    if (equals < 0) throw new ParseError("Write the lower limit as i=1");
    const variable = new Parser(lower.slice(0, equals)).readName();
    if (!variable) throw new ParseError("The index needs a name");
    const body = this.parseMultiplicative();
    return {
      type: "series",
      kind,
      variable,
      lower: this.parseTokens(lower.slice(equals + 1)),
      upper: this.parseTokens(upper),
      body,
    };
  }
}

function isPlainName(tokens: Token[]) {
  return tokens.length > 0 && tokens.every((t) => t.t === "letter" || t.t === "num" || (t.t === "cmd" && GREEK[t.v] !== undefined));
}

/** d/dx, d^2/dx^2, \mathrm{d}…, \differentialD… */
function matchDerivative(numerator: Token[], denominator: Token[]) {
  const stripD = (tokens: Token[]) => {
    if (tokens[0]?.t === "letter" && tokens[0].v === "d") return tokens.slice(1);
    if (tokens[0]?.t === "cmd" && tokens[0].v === "differentialD") return tokens.slice(1);
    if (tokens[0]?.t === "cmd" && tokens[0].v === "mathrm" && tokens[1]?.t === "sym" && tokens[1].v === "{" && tokens[2]?.t === "letter" && tokens[2].v === "d" && tokens[3]?.t === "sym" && tokens[3].v === "}") return tokens.slice(4);
    return null;
  };
  const readOrder = (tokens: Token[]) => {
    if (tokens.length === 0) return 1;
    if (tokens[0]?.t === "sym" && tokens[0].v === "^") {
      const rest = tokens.slice(1).filter((t) => !(t.t === "sym" && (t.v === "{" || t.v === "}")));
      if (rest.length === 1 && rest[0].t === "num") return Number(rest[0].v);
    }
    return null;
  };
  const top = stripD(numerator);
  if (top === null) return null;
  const topOrder = readOrder(top);
  if (topOrder === null) return null;
  const bottom = stripD(denominator);
  if (bottom === null || bottom.length === 0) return null;
  // variable is everything up to an optional ^n
  const caret = bottom.findIndex((t) => t.t === "sym" && t.v === "^");
  const variableTokens = caret >= 0 ? bottom.slice(0, caret) : bottom;
  const bottomOrder = caret >= 0 ? readOrder(bottom.slice(caret)) : 1;
  if (bottomOrder === null || bottomOrder !== topOrder) return null;
  const variable = new Parser(variableTokens).readName();
  if (!variable) return null;
  return { order: topOrder, variable };
}

export function parseStatement(latex: string): Statement {
  const cleaned = latex.replace(/\\placeholder(\[[^\]]*\])?\{[^}]*\}/g, "").trim();
  if (!cleaned) throw new ParseError("Empty");
  return new Parser(tokenize(cleaned)).parseStatement();
}
