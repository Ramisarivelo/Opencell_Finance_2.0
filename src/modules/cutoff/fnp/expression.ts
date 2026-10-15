import type { Dec } from "@/lib/core/money";
import { PD } from "../core/parsing";

/**
 * Évaluation sûre des expressions arithmétiques FNP (port de
 * `cutoff/expression.py`). Un petit analyseur descendant récursif construit
 * l'arbre puis l'évalue en décimal (28 chiffres, comme `localcontext(prec=28)`).
 * Le texte n'est jamais exécuté (ni `eval`, ni `Function`).
 */

export class ExpressionError extends Error {}

const MAX_LENGTH = 200;
const MAX_ABS = new PD("1e12");

type Node =
  | { type: "number"; text: string; float: boolean }
  | { type: "name"; id: string }
  | { type: "string" }
  | { type: "unary"; op: "+" | "-"; operand: Node }
  | { type: "binary"; op: "+" | "-" | "*" | "/"; left: Node; right: Node }
  // Constructions valides en Python mais interdites ici (appel, puissance, //, %).
  | { type: "forbidden"; children: Node[] };

type Token = { kind: "number" | "name" | "string" | "op"; text: string };

function prepare(text: unknown): string {
  if (text === null || text === undefined) throw new ExpressionError("L'expression est vide.");
  let value = String(text).trim();
  if (value.startsWith("=")) value = value.slice(1).trim();
  if (!value) throw new ExpressionError("L'expression est vide.");
  if (value.length > MAX_LENGTH) throw new ExpressionError("L'expression dépasse 200 caractères.");
  // Les espaces entre deux chiffres sont des séparateurs de milliers ; les
  // autres espaces sont supprimés pour accepter une saisie Excel courante.
  value = value.replace(/(?<=\d)[ {2}](?=\d)/g, "");
  value = value.replace(/\s+/g, "");
  return value.replaceAll(",", ".");
}

const SYNTAX = "Syntaxe d'expression invalide.";

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const number = /^(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?/.exec(
      rest,
    );
    if (number) {
      const raw = number[0];
      const after = text[index + raw.length];
      if (after !== undefined && /[\p{L}_]/u.test(after)) throw new ExpressionError(SYNTAX);
      const float = /[.eE]/.test(raw);
      // Python refuse les entiers décimaux à zéro de tête (« 007 »).
      if (!float && /^0+[1-9_]/.test(raw)) throw new ExpressionError(SYNTAX);
      tokens.push({ kind: "number", text: raw.replaceAll("_", "") });
      index += raw.length;
      continue;
    }
    const name = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
    if (name) {
      tokens.push({ kind: "name", text: name[0] });
      index += name[0].length;
      continue;
    }
    const string = /^(?:'[^'\\]*'|"[^"\\]*")/.exec(rest);
    if (string) {
      tokens.push({ kind: "string", text: string[0] });
      index += string[0].length;
      continue;
    }
    const op = /^(?:\*\*|\/\/|[+\-*/%()])/.exec(rest);
    if (op) {
      tokens.push({ kind: "op", text: op[0] });
      index += op[0].length;
      continue;
    }
    throw new ExpressionError(SYNTAX);
  }
  return tokens;
}

class Parser {
  private position = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): Node {
    if (!this.tokens.length) throw new ExpressionError(SYNTAX);
    const node = this.expression();
    if (this.position !== this.tokens.length) throw new ExpressionError(SYNTAX);
    return node;
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private isOp(...ops: string[]): boolean {
    const token = this.peek();
    return token !== undefined && token.kind === "op" && ops.includes(token.text);
  }

  private next(): Token {
    const token = this.tokens[this.position++];
    if (!token) throw new ExpressionError(SYNTAX);
    return token;
  }

  private expression(): Node {
    let node = this.term();
    while (this.isOp("+", "-")) {
      const op = this.next().text as "+" | "-";
      node = { type: "binary", op, left: node, right: this.term() };
    }
    return node;
  }

  private term(): Node {
    let node = this.unary();
    while (this.isOp("*", "/", "//", "%")) {
      const op = this.next().text;
      const right = this.unary();
      node =
        op === "*" || op === "/"
          ? { type: "binary", op, left: node, right }
          : { type: "forbidden", children: [node, right] };
    }
    return node;
  }

  private unary(): Node {
    if (this.isOp("+", "-")) {
      const op = this.next().text as "+" | "-";
      return { type: "unary", op, operand: this.unary() };
    }
    return this.power();
  }

  private power(): Node {
    const base = this.postfix();
    if (this.isOp("**")) {
      this.next();
      return { type: "forbidden", children: [base, this.unary()] };
    }
    return base;
  }

  private postfix(): Node {
    let node = this.atom();
    while (this.isOp("(")) {
      this.next();
      const args: Node[] = [];
      if (!this.isOp(")")) args.push(this.expression());
      if (!this.isOp(")")) throw new ExpressionError(SYNTAX);
      this.next();
      node = { type: "forbidden", children: [node, ...args] };
    }
    return node;
  }

  private atom(): Node {
    const token = this.next();
    if (token.kind === "number") return { type: "number", text: token.text, float: /[.eE]/.test(token.text) };
    if (token.kind === "name") return { type: "name", id: token.text };
    if (token.kind === "string") {
      // Concaténation implicite Python de chaînes adjacentes.
      while (this.peek()?.kind === "string") this.next();
      return { type: "string" };
    }
    if (token.text === "(") {
      const node = this.expression();
      if (!this.isOp(")")) throw new ExpressionError(SYNTAX);
      this.next();
      return node;
    }
    throw new ExpressionError(SYNTAX);
  }
}

function parse(text: unknown): Node {
  return new Parser(tokenize(prepare(text))).parse();
}

function checkResult(value: Dec): Dec {
  if (!value.isFinite()) throw new ExpressionError("Le résultat de l'expression n'est pas fini.");
  if (value.abs().gt(MAX_ABS)) throw new ExpressionError("Le résultat dépasse la limite autorisée (10^12).");
  return value;
}

function constant(node: { text: string; float: boolean }): Dec {
  // Une constante décimale Python est un float : `Decimal(str(float))`
  // reprend sa représentation la plus courte, que `Number#toString` reproduit.
  const result = node.float ? new PD(String(Number(node.text))) : new PD(node.text);
  if (!result.isFinite()) throw new ExpressionError("Le résultat doit être fini.");
  return result;
}

function evaluate(node: Node, variables: Record<string, unknown>): Dec {
  switch (node.type) {
    case "number":
      return constant(node);
    case "string":
      throw new ExpressionError("Seuls les nombres sont autorisés dans l'expression.");
    case "name": {
      if (node.id !== "MOIS" || !("MOIS" in variables)) {
        throw new ExpressionError("Seul le nom MOIS fourni par le moteur est autorisé.");
      }
      let value: Dec;
      try {
        value = new PD(String(variables.MOIS));
      } catch {
        throw new ExpressionError("La valeur de MOIS est invalide.");
      }
      if (value.isNaN()) throw new ExpressionError("La valeur de MOIS est invalide.");
      return checkResult(value);
    }
    case "unary": {
      const value = evaluate(node.operand, variables);
      return checkResult(node.op === "+" ? value.plus(0) : value.negated());
    }
    case "binary": {
      const left = evaluate(node.left, variables);
      const right = evaluate(node.right, variables);
      let result: Dec;
      if (node.op === "+") result = left.plus(right);
      else if (node.op === "-") result = left.minus(right);
      else if (node.op === "*") result = left.times(right);
      else {
        if (right.isZero()) throw new ExpressionError("Division par zéro interdite.");
        result = left.div(right);
      }
      return checkResult(result);
    }
    default:
      throw new ExpressionError("Expression non autorisée : seuls +, -, *, / et MOIS sont acceptés.");
  }
}

/** `safe_eval` : évalue une expression autorisée en décimal (28 chiffres). */
export function safeEval(text: unknown, variables: Record<string, unknown> = {}): Dec {
  return checkResult(evaluate(parse(text), variables));
}

function hasName(node: Node): boolean {
  switch (node.type) {
    case "name":
      return true;
    case "unary":
      return hasName(node.operand);
    case "binary":
      return hasName(node.left) || hasName(node.right);
    case "forbidden":
      return node.children.some(hasName);
    default:
      return false;
  }
}

/** `is_pure_arithmetic` : expression lisible sans aucun nom (ni MOIS). */
export function isPureArithmetic(text: unknown): boolean {
  let tree: Node;
  try {
    tree = parse(text);
  } catch {
    return false;
  }
  return !hasName(tree);
}
