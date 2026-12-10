/** Queries that pair up big unjoined tables are flagged and only their first 100 records fetched. */
import { describe, expect, it, vi } from "vitest";

vi.mock("sql.js/dist/sql-wasm.wasm?url", async () => {
  const { createRequire } = await import("node:module");
  return { default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm") };
});

import { defaultFieldProps, emptyProject, type Field, type FieldType, type ProjectDoc } from "../../shared/model";
import { runQuery } from "../src/engine/engine";
import { findCrossJoin } from "../src/engine/crossJoin";
import { designSql } from "../src/engine/queryDesign";

const field = (id: string, name: string, type: FieldType = "Number"): Field => ({ id, name, type, ...defaultFieldProps(type) }) as Field;

function makeDoc(customers = 200, orders = 300): ProjectDoc {
  const d = emptyProject();
  d.tables.push({
    id: "t1",
    name: "Customers",
    fields: [field("c1", "CustomerID"), field("c2", "Company", "ShortText")],
    rows: Array.from({ length: customers }, (_, i) => ({ _id: `c${i}`, c1: i + 1, c2: `Co ${i + 1}` })),
    nextAutoNumber: 1,
  });
  d.tables.push({
    id: "t2",
    name: "Orders",
    fields: [field("o1", "OrderID"), field("o2", "Customer"), field("o3", "Amount")],
    rows: Array.from({ length: orders }, (_, i) => ({ _id: `o${i}`, o1: i + 1, o2: (i % customers) + 1, o3: i })),
    nextAutoNumber: 1,
  });
  return d;
}

describe("cross joins", () => {
  it("warns about unjoined big tables and fetches only the first 100 records", async () => {
    const d = makeDoc();
    const r = await runQuery(d, "SELECT Customers.Company, Orders.Amount FROM Customers, Orders ORDER BY Orders.Amount DESC");
    expect(r.rows).toHaveLength(100);
    expect(r.rows[0]).toEqual(["Co 1", 299]);
    expect(r.crossJoin).toMatchObject({ estimate: 60_000, limited: true });
    expect(r.crossJoin!.message).toContain("Customers (200 records) and Orders (300 records)");
    // Asked for: all of them (up to the usual 50,000).
    expect((await runQuery(d, "SELECT * FROM Customers, Orders", { allowCrossJoin: true })).rows).toHaveLength(50_000);
  });

  it("doesn't warn when the tables are joined, or small", () => {
    const d = makeDoc();
    const ok = [
      "SELECT * FROM Customers INNER JOIN Orders ON Customers.CustomerID = Orders.Customer",
      "SELECT * FROM Customers AS c, Orders AS o WHERE c.CustomerID = o.Customer AND o.Amount > 5",
      "SELECT * FROM Customers, Orders WHERE CustomerID = Customer",
      "SELECT * FROM Customers LEFT JOIN Orders ON Orders.Customer = Customers.CustomerID WHERE Amount > 3",
      "SELECT * FROM Orders WHERE Customer IN (SELECT CustomerID FROM Customers)",
    ];
    for (const sql of ok) expect(findCrossJoin(d, sql), sql).toBeNull();
    expect(findCrossJoin(makeDoc(20, 30), "SELECT * FROM Customers, Orders")).toBeNull();
    // A WHERE on one table doesn't join it to the other.
    expect(findCrossJoin(d, "SELECT * FROM Customers, Orders WHERE Orders.Amount > 5 AND Customers.CustomerID < 3")).not.toBeNull();
  });

  it("spots Design View queries missing a join line, and saved queries based on big tables", () => {
    const d = makeDoc();
    const sql = designSql(d, { tables: ["Customers", "Orders"], columns: [{ table: "Customers", field: "Company", show: true, sort: "", criteria: "" }], joins: [] } as never);
    expect(findCrossJoin(d, sql)?.estimate).toBe(60_000);
    d.queries.push({ id: "q1", name: "Big orders", mode: "sql", sql: "SELECT * FROM Orders WHERE Amount > 0" });
    expect(findCrossJoin(d, "SELECT * FROM Customers, [Big orders]")?.message).toContain("Big orders (300 records)");
  });
});
