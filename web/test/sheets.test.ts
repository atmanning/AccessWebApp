/** Linked Google Sheets become read-only tables that queries can use (joined with local tables). */
import { describe, expect, it, vi } from "vitest";

vi.mock("sql.js/dist/sql-wasm.wasm?url", async () => {
  const { createRequire } = await import("node:module");
  return { default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm") };
});

const reads: string[] = [];
vi.mock("../src/api", () => ({
  ApiError: class extends Error {},
  downloadBlob: () => {},
  api: {
    sheetCsv: async (url: string) => {
      reads.push(url);
      return { csv: 'Student,Score,Joined,Paid\nAnn,91.5,9/1/2026,yes\n"Lee, Bo",78,9/3/2026,no\n', title: "Scores - Sheet1" };
    },
  },
}));

import { emptyProject, type ProjectDoc } from "../../shared/model";
import { loadLinkedTables } from "../src/engine/linked";
import { runQuery } from "../src/engine/engine";
import { sheetTable } from "../src/engine/sheets";

const URL = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0";

describe("Linked Google Sheets", () => {
  it("types each column from its values", () => {
    const { table } = sheetTable("Name,Qty,When\nA,1,1/2/2026\nB,,3/4/2026\n", true, "lt1", "Stock");
    expect(table.fields.map((f) => [f.name, f.type])).toEqual([
      ["Name", "ShortText"],
      ["Qty", "Number"],
      ["When", "DateTime"],
    ]);
    expect(table.rows[1]).toMatchObject({ _id: "lt1:1", c0: "B", c1: null });
    // Without a header row the columns are named Field1, Field2, …
    expect(sheetTable("A,1\n", false, "lt1", "Stock").table.fields.map((f) => f.name)).toEqual(["Field1", "Field2"]);
  });

  it("is read once for a query and can be queried like a table", async () => {
    const doc: ProjectDoc = { ...emptyProject(), linkedTables: [{ id: "lt1", name: "Scores", sheetUrl: URL, sheetHeader: true }] };
    const sql = "SELECT Student, Score FROM Scores WHERE Paid = True ORDER BY Student";
    const linked = await loadLinkedTables(doc, "p1", sql);
    expect(reads).toEqual([URL]);
    const r = await runQuery(doc, sql, { extraTables: linked.tables });
    expect(r.rows).toEqual([["Ann", 91.5]]);
    // Queries that don't name the sheet don't read it.
    await loadLinkedTables(doc, "p1", "SELECT 1");
    expect(reads).toHaveLength(1);
  });
});
