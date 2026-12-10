/**
 * Name AutoCorrect: rewrites references in Access SQL and expressions when a table, query or field
 * is renamed, as Access does. It reads the SQL's structure enough to tell a table reference (after
 * FROM / JOIN / INTO / UPDATE, or before a dot) from a field reference, an alias, a function call or
 * text in quotes, so only real references to the renamed object change.
 */
import { tokenize, type Token } from "./accessSql";

type Role = "source" | "alias" | "qual" | "member" | "ref" | "insertCol" | "star";

const KEYWORDS = new Set(
  (
    "SELECT FROM WHERE GROUP BY ORDER HAVING UNION ALL JOIN INNER LEFT RIGHT OUTER FULL CROSS ON AS AND OR NOT LIKE IS NULL IN " +
    "BETWEEN DISTINCT DISTINCTROW TOP PERCENT ASC DESC INSERT INTO VALUES UPDATE SET DELETE TRANSFORM PIVOT TRUE FALSE YES NO MOD " +
    "XOR EQV IMP EXISTS WITH PARAMETERS ANY SOME"
  ).split(" "),
);
/** Words that end the FROM clause at their level. */
const END_FROM = new Set(["WHERE", "GROUP", "ORDER", "HAVING", "UNION", "SELECT", "SET", "VALUES", "TRANSFORM", "PIVOT"]);
/** Form/report references ([Forms]![Orders]![ID]) are about controls, not fields. */
const OBJECT_ROOTS = new Set(["forms", "reports", "form", "report", "me", "tempvars", "screen", "parent"]);

interface Scanned {
  sql: string;
  tokens: Token[];
  roles: Map<number, Role>;
  /** Lower-case source name of each qualifier, alias resolved. */
  qualTarget: Map<number, string>;
  /** Lower-case names of the tables and queries the SQL reads (FROM, JOIN, UPDATE, INTO). */
  sources: Set<string>;
  /** alias (lower case) → source (lower case). */
  aliases: Map<string, string>;
  /** Columns of INSERT INTO t (a, b): the target table. */
  insertTarget?: string;
  /** The first SELECT's items, as lists of token indexes (no whitespace). */
  selectItems: number[][];
}

const isName = (t: Token | undefined) => !!t && (t.kind === "ident" || (t.kind === "word" && !KEYWORDS.has(t.text.toUpperCase())));
export const nameOf = (t: Token) => (t.kind === "ident" ? t.text.slice(1, -1) : t.text);
const upper = (t: Token | undefined) => (t && t.kind === "word" ? t.text.toUpperCase() : "");

function scan(sql: string): Scanned | null {
  let all: Token[];
  try {
    all = tokenize(sql);
  } catch {
    return null;
  }
  const tokens = all.filter((t) => t.kind !== "ws");
  const roles = new Map<number, Role>();
  const qualTarget = new Map<number, string>();
  const sources = new Set<string>();
  const aliases = new Map<string, string>();
  const quals: number[] = [];
  const selectItems: number[][] = [];
  let insertTarget: string | undefined;

  let depth = 0;
  const inFrom = new Set<number>();
  const inOn = new Set<number>();
  let expectSource = false;
  let into = false;
  let insertDepth = -1;
  let lastSource: string | null = null; // just read a source: an alias may follow
  let selectDepth0 = -1; // collecting the first SELECT's items
  let item: number[] = [];
  let itemsDone = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const up = upper(t);
    const afterSource = lastSource;
    lastSource = null;

    // The first SELECT's items.
    if (selectDepth0 >= 0 && !itemsDone) {
      if (depth === selectDepth0 && (up === "FROM" || up === "INTO" || up === "UNION" || up === "WHERE") ) {
        if (item.length) selectItems.push(item);
        itemsDone = true;
      } else if (depth === selectDepth0 && t.text === ",") {
        selectItems.push(item);
        item = [];
      } else if (!(item.length === 0 && (up === "DISTINCT" || up === "DISTINCTROW" || up === "ALL"))) {
        if (item.length === 0 && up === "TOP") {
          i++; // TOP n [PERCENT]
          if (upper(tokens[i + 1]) === "PERCENT") i++;
          continue;
        }
        item.push(i);
      }
    }

    if (t.text === "(") {
      if (inFrom.has(depth) && !inOn.has(depth)) {
        inFrom.add(depth + 1);
        expectSource = upper(tokens[i + 1]) !== "SELECT";
      }
      if (into && insertTarget && tokens[i - 1] && roles.get(i - 1) === "source") insertDepth = depth + 1;
      depth++;
      continue;
    }
    if (t.text === ")") {
      inFrom.delete(depth);
      inOn.delete(depth);
      if (insertDepth === depth) insertDepth = -1;
      depth--;
      continue;
    }
    if (up && KEYWORDS.has(up)) {
      if (up === "SELECT" && selectDepth0 < 0) selectDepth0 = depth;
      if (up === "FROM") {
        inFrom.add(depth);
        inOn.delete(depth);
        expectSource = true;
      } else if (up === "JOIN") {
        inOn.delete(depth);
        expectSource = true;
      } else if (up === "ON") inOn.add(depth);
      else if (END_FROM.has(up)) {
        inFrom.delete(depth);
        inOn.delete(depth);
      }
      if (up === "UPDATE") expectSource = true;
      if (up === "INTO") {
        expectSource = true;
        into = true;
      }
      if (up === "AS" && afterSource && isName(tokens[i + 1])) {
        roles.set(i + 1, "alias");
        aliases.set(nameOf(tokens[i + 1]).toLowerCase(), afterSource);
        i++;
      } else if (up === "AS" && isName(tokens[i + 1])) {
        roles.set(i + 1, "alias"); // a column's output name
        if (selectDepth0 >= 0 && !itemsDone) item.push(i + 1);
        i++;
      }
      continue;
    }
    if (t.text === ",") {
      if (inFrom.has(depth) && !inOn.has(depth)) expectSource = true;
      continue;
    }
    if (!isName(t)) {
      if (t.text === "*") roles.set(i, "star");
      continue;
    }

    // A name.
    if (expectSource) {
      expectSource = false;
      const name = nameOf(t).toLowerCase();
      // [Other DB].[Table] / owner.table: the last part is the table.
      roles.set(i, "source");
      sources.add(name);
      lastSource = name;
      if (into && !insertTarget) insertTarget = name;
      continue;
    }
    if (afterSource && tokens[i + 1]?.text !== "." && tokens[i + 1]?.text !== "!" && tokens[i + 1]?.text !== "(") {
      roles.set(i, "alias");
      aliases.set(nameOf(t).toLowerCase(), afterSource);
      continue;
    }
    if (insertDepth === depth && insertDepth > 0) {
      roles.set(i, "insertCol");
      continue;
    }
    // A chain: a, a.b, a!b, a.b.c …
    const chain = [i];
    while ((tokens[chain[chain.length - 1] + 1]?.text === "." || tokens[chain[chain.length - 1] + 1]?.text === "!") && tokens[chain[chain.length - 1] + 2]) {
      const next = tokens[chain[chain.length - 1] + 2];
      if (!isName(next) && next.text !== "*") break;
      chain.push(chain[chain.length - 1] + 2);
    }
    const last = chain[chain.length - 1];
    if (chain.length === 1) {
      if (tokens[i + 1]?.text !== "(") roles.set(i, "ref");
    } else if (chain.length === 2 && !OBJECT_ROOTS.has(nameOf(t).toLowerCase())) {
      roles.set(i, "qual");
      quals.push(i);
      roles.set(last, tokens[last].text === "*" ? "star" : "member");
    }
    // Keep the chain's tokens in the current SELECT item.
    if (selectDepth0 >= 0 && !itemsDone) for (let k = i + 2; k <= last; k += 2) item.push(k);
    i = last;
  }
  if (selectDepth0 >= 0 && !itemsDone && item.length) selectItems.push(item);
  for (const q of quals) {
    const n = nameOf(tokens[q]).toLowerCase();
    qualTarget.set(q, aliases.get(n) ?? n);
  }
  return { sql, tokens, roles, qualTarget, sources, aliases, insertTarget, selectItems };
}

/** The source text with some tokens replaced by [new name]. */
function rewrite(s: Scanned, replace: Map<number, string>): string {
  if (!replace.size) return s.sql;
  let out = "";
  let pos = 0;
  for (const i of [...replace.keys()].sort((a, b) => a - b)) {
    const t = s.tokens[i];
    const end = t.kind === "ident" ? s.sql.indexOf("]", t.start) + 1 : t.start + t.text.length;
    out += s.sql.slice(pos, t.start) + `[${replace.get(i)}]`;
    pos = end;
  }
  return out + s.sql.slice(pos);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The tables and queries a query's SQL reads, lower case. */
export function sourcesOf(sql: string): Set<string> {
  return scan(sql)?.sources ?? new Set();
}

/**
 * Output column names of a select query, where they can be told from the SQL (an alias, or a plain
 * field); null for an item whose name can't be known this way (an expression without AS, or *).
 */
export function outputNamesOf(sql: string): (string | null)[] {
  const s = scan(sql);
  if (!s) return [];
  return s.selectItems.map((it) => {
    const alias = it.find((i) => s.roles.get(i) === "alias");
    if (alias !== undefined) return nameOf(s.tokens[alias]);
    if (it.length === 1 && s.roles.get(it[0]) === "ref") return nameOf(s.tokens[it[0]]);
    if (it.length === 2 && s.roles.get(it[1]) === "member") return nameOf(s.tokens[it[1]]);
    return null;
  });
}

/** A table or query renamed: its references in SQL (FROM/JOIN/INTO/UPDATE, and Table.Field qualifiers). */
export function renameSourceInSql(sql: string, oldName: string, newName: string): string {
  const s = scan(sql);
  if (!s) return sql;
  const replace = new Map<number, string>();
  // A qualifier that is also an alias in this SQL names the alias, not the table.
  const aliasClash = s.aliases.has(oldName.toLowerCase());
  s.tokens.forEach((t, i) => {
    const role = s.roles.get(i);
    if (role === "source" && same(nameOf(t), oldName)) replace.set(i, newName);
    if (role === "qual" && !aliasClash && same(nameOf(t), oldName)) replace.set(i, newName);
  });
  return rewrite(s, replace);
}

export interface ColumnRenameResult {
  sql: string;
  /** The query's own output column with the old name is now called the new name (it showed the field plainly, or with *). */
  outputRenamed: boolean;
}

/**
 * A field of `source` (a table or query, by name) renamed: Source.Field references, and unqualified
 * references when the SQL reads `source` and no other source it reads has a field of that name.
 */
export function renameColumnInSql(sql: string, source: string, oldName: string, newName: string, otherHas: (sourceLower: string, column: string) => boolean): ColumnRenameResult {
  const s = scan(sql);
  if (!s) return { sql, outputRenamed: false };
  const src = source.toLowerCase();
  const reads = s.sources.has(src);
  const unqualified = reads && ![...s.sources].some((o) => o !== src && otherHas(o, oldName)) && !s.aliases.has(oldName.toLowerCase());
  const replace = new Map<number, string>();
  s.tokens.forEach((t, i) => {
    const role = s.roles.get(i);
    if (!same(nameOf(t), oldName)) return;
    if (role === "member" && s.qualTarget.get(i - 2) === src) replace.set(i, newName);
    else if (role === "ref" && unqualified) replace.set(i, newName);
    else if (role === "insertCol" && s.insertTarget === src) replace.set(i, newName);
  });
  let outputRenamed = false;
  for (const it of s.selectItems) {
    if (it.some((i) => s.roles.get(i) === "alias")) continue;
    if (it.length === 1 && s.roles.get(it[0]) === "star" && reads) outputRenamed = true;
    if (it.length === 1 && replace.has(it[0])) outputRenamed = true;
    if (it.length === 2 && (replace.has(it[1]) || (s.roles.get(it[1]) === "star" && s.qualTarget.get(it[0]) === src))) outputRenamed = true;
  }
  return { sql: rewrite(s, replace), outputRenamed };
}

/**
 * A field renamed, in an expression (a calculated control "=[First] & ' ' & [Last]", a criteria,
 * a calculated query column): `qualifiers` are the names that can stand before the field
 * (Table.Field); unqualified references change when `unqualified`. `bracketsOnly`: only [Field]
 * changes (label templates such as "Dear [First],").
 */
export function renameColumnInExpr(expr: string, oldName: string, newName: string, opts: { qualifiers?: string[]; unqualified: boolean; bracketsOnly?: boolean }): string {
  if (!expr || !expr.toLowerCase().includes(oldName.toLowerCase())) return expr;
  // Label templates are free text: quotes and # in them aren't SQL (same length, so offsets hold).
  const s = scan(opts.bracketsOnly ? expr.replace(/['"#]/g, " ") : expr);
  if (!s) return expr;
  s.sql = expr;
  const quals = new Set((opts.qualifiers ?? []).map((q) => q.toLowerCase()));
  const replace = new Map<number, string>();
  s.tokens.forEach((t, i) => {
    if (!same(nameOf(t), oldName)) return;
    if (opts.bracketsOnly && t.kind !== "ident") return;
    const role = s.roles.get(i);
    if (role === "member" && quals.has(s.qualTarget.get(i - 2) ?? "")) replace.set(i, newName);
    else if (role === "ref" && opts.unqualified) replace.set(i, newName);
  });
  return rewrite(s, replace);
}

/** A table or query renamed, in an expression: its Table.Field qualifiers. */
export function renameSourceInExpr(expr: string, oldName: string, newName: string): string {
  if (!expr || !expr.toLowerCase().includes(oldName.toLowerCase())) return expr;
  const s = scan(expr);
  if (!s) return expr;
  const replace = new Map<number, string>();
  s.tokens.forEach((t, i) => {
    if (s.roles.get(i) === "qual" && same(nameOf(t), oldName)) replace.set(i, newName);
  });
  return rewrite(s, replace);
}

/**
 * How a query's tables are joined: groups of the tables and queries it reads that its ON and WHERE
 * conditions connect. More than one group is a cross join: every record of one group paired with
 * every record of the others (usually a missing join line in Design View). Null when the SQL
 * can't be read this way (subqueries, UNION, crosstabs).
 * `columnsOf` gives a source's field names, to tell which table an unqualified field belongs to.
 */
export function joinGroups(sql: string, columnsOf: (sourceLower: string) => string[]): string[][] | null {
  const s = scan(sql);
  if (!s || s.sources.size < 2) return null;
  const words = s.tokens.map(upper);
  if (words.filter((w) => w === "SELECT").length !== 1 || words.includes("UNION") || words.includes("TRANSFORM") || words.includes("INTO") || words.includes("UPDATE")) return null;
  const sources = [...s.sources];
  const parent = new Map(sources.map((x) => [x, x]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  const owner = (col: string) => {
    const has = sources.filter((src) => columnsOf(src).some((c) => c.toLowerCase() === col.toLowerCase()));
    return has.length === 1 ? has[0] : null;
  };
  let inCond = false;
  let seg = new Set<string>();
  const close = () => {
    const list = [...seg];
    for (let k = 1; k < list.length; k++) union(list[0], list[k]);
    seg = new Set();
  };
  s.tokens.forEach((t, i) => {
    const w = words[i];
    if (w === "ON" || w === "WHERE") {
      close();
      inCond = true;
    } else if (w === "AND" || w === "OR") close();
    else if (["JOIN", "GROUP", "ORDER", "HAVING", "INNER", "LEFT", "RIGHT"].includes(w)) {
      close();
      inCond = false;
    } else if (inCond) {
      const role = s.roles.get(i);
      const src = role === "qual" ? s.qualTarget.get(i) : role === "ref" ? owner(nameOf(t)) : null;
      if (src && s.sources.has(src)) seg.add(src);
    }
  });
  close();
  const groups = new Map<string, string[]>();
  for (const x of sources) groups.set(find(x), [...(groups.get(find(x)) ?? []), x]);
  return [...groups.values()];
}
