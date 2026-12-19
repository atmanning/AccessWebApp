/** Query Design's live preview: the first records, a count of all of them, and why there are none. */
import { describe, expect, it, vi } from "vitest";

vi.mock("sql.js/dist/sql-wasm.wasm?url", async () => {
  const { createRequire } = await import("node:module");
  return { default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm") };
});
vi.mock("../src/api", () => ({ api: {}, ApiError: class extends Error {}, downloadBlob: () => {} }));

import { emptyProject, type ProjectDoc, type QueryColumn } from "../../shared/model";
import { runQuery } from "../src/engine/engine";
import { designSql } from "../src/engine/queryDesign";
import { emptyReasons } from "../src/views/QueryPreview";

const col = (field: string, extra: Partial<QueryColumn> = {}): QueryColumn => ({ table: "Customers", field, show: true, sort: "", criteria: "", ...extra });

function makeDoc(): ProjectDoc {
  const d = emptyProject();
  const cities = ["Austin", "Boston", "Chicago"];
  d.tables.push({
    id: "t1",
    name: "Customers",
    fields: [
      { id: "c1", name: "Company", type: "ShortText", size: 255 },
      { id: "c2", name: "City", type: "ShortText", size: 255 },
      { id: "c3", name: "Balance", type: "Number", numberSize: "Double" },
    ],
    rows: Array.from({ length: 120 }, (_, i) => ({ _id: `r${i}`, c1: `Co ${i}`, c2: cities[i % 3], c3: i })),
    nextAutoNumber: 1,
  });
  return d;
}

describe("query preview", () => {
  it("fetches only the first records and counts them all", async () => {
    const d = makeDoc();
    const r = await runQuery(d, "SELECT Company, City FROM Customers WHERE City = 'Boston' ORDER BY Company", { maxRows: 25, preview: true });
    expect(r.rows).toHaveLength(25);
    expect(r.total).toBe(40);
    expect((await runQuery(d, "SELECT Company FROM Customers WHERE Balance < 5", { maxRows: 25, preview: true })).total).toBe(5);
  });

  it("says which criteria leaves out every record", async () => {
    const d = makeDoc();
    const design = { tables: ["Customers"], columns: [col("Company"), col("City", { criteria: '"Boston"' }), col("Balance", { criteria: '"lots"' })] };
    expect((await runQuery(d, designSql(d, design), { maxRows: 25, preview: true })).rows).toHaveLength(0);
    expect(await emptyReasons(d, design, "q", [])).toEqual(['Balance holds numbers, so the text "lots" never matches it.']);
    const design2 = { tables: ["Customers"], columns: [col("Company"), col("City", { criteria: '"Paris"' }), col("Balance", { criteria: "<50" })] };
    expect(await emptyReasons(d, design2, "q", [])).toEqual([`City's criteria "Paris" leaves out every record.`]);
  });
});
