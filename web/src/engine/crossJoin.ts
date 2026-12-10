/**
 * Spotting queries whose tables aren't joined (a cross join): every record of one table paired with
 * every record of another, which for two big tables is millions of records — almost always a
 * missing join line rather than what was meant.
 */
import type { ProjectDoc, TableDef } from "../../../shared/model";
import { joinGroups, outputNamesOf, sourcesOf } from "./renameRefs";

/** Results this big from unjoined tables get a warning, and only the first CROSS_JOIN_LIMIT records are fetched. */
export const CROSS_JOIN_WARN_AT = 5_000;
export const CROSS_JOIN_LIMIT = 100;

export interface CrossJoin {
  /** Roughly how many records the query makes. */
  estimate: number;
  message: string;
}

function makeLookup(doc: ProjectDoc, extraTables: TableDef[]) {
  const tables = new Map<string, TableDef>();
  for (const t of [...doc.tables, ...extraTables]) tables.set(t.name.toLowerCase(), t);
  const queries = new Map(doc.queries.map((q) => [q.name.toLowerCase(), q]));
  const columnsOf = (lower: string): string[] => {
    const t = tables.get(lower);
    if (t) return t.fields.map((f) => f.name);
    const q = queries.get(lower);
    return q ? outputNamesOf(q.sql).filter((n): n is string => !!n) : [];
  };
  /** Records a table has, or (roughly) a saved query makes. */
  const rowsOf = (lower: string, depth = 0): number => {
    const t = tables.get(lower);
    if (t) return t.rows.length;
    const q = queries.get(lower);
    if (!q || depth > 8) return 0;
    const srcs = [...sourcesOf(q.sql)];
    const groups = joinGroups(q.sql, columnsOf) ?? [srcs];
    return groups.reduce((n, g) => n * Math.max(1, ...g.map((x) => rowsOf(x, depth + 1))), 1);
  };
  const nameOf = (lower: string) => tables.get(lower)?.name ?? queries.get(lower)?.name ?? lower;
  return { columnsOf, rowsOf, nameOf };
}

/** A warning for a select query that pairs up big unjoined tables, or null. */
export function findCrossJoin(doc: ProjectDoc, sql: string, extraTables: TableDef[] = []): CrossJoin | null {
  const { columnsOf, rowsOf, nameOf } = makeLookup(doc, extraTables);
  let groups: string[][] | null;
  try {
    groups = joinGroups(sql, columnsOf);
  } catch {
    return null;
  }
  if (!groups || groups.length < 2) return null;
  const sized = groups.map((g) => {
    const biggest = g.reduce((a, b) => (rowsOf(b) > rowsOf(a) ? b : a));
    return { names: g.map(nameOf), rows: rowsOf(biggest) };
  });
  const estimate = sized.reduce((n, g) => n * Math.max(1, g.rows), 1);
  if (estimate < CROSS_JOIN_WARN_AT) return null;
  const parts = sized.map((g) => `${g.names.join(" + ")} (${g.rows.toLocaleString()} record${g.rows === 1 ? "" : "s"})`);
  const list = parts.length === 2 ? `${parts[0]} and ${parts[1]}` : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return {
    estimate,
    message:
      `This query uses ${list} without joining them, so every record of one is paired with every record of the other: about ${estimate.toLocaleString()} records. ` +
      `In Design View, drag a field from one table onto the matching field of the other to join them (or join them in SQL View with INNER JOIN … ON).`,
  };
}
