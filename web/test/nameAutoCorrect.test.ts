/** Name AutoCorrect: renaming a field, table or query updates what refers to it, as Access does. */
import { describe, expect, it, vi } from "vitest";

vi.mock("sql.js/dist/sql-wasm.wasm?url", async () => {
  const { createRequire } = await import("node:module");
  return { default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm") };
});

import { defaultFieldProps, emptyProject, type Field, type FieldType, type ProjectDoc, type QueryColumn, type QueryDef } from "../../shared/model";
import { designSql } from "../src/engine/queryDesign";
import { renameColumnInExpr, renameColumnInSql, renameSourceInSql } from "../src/engine/renameRefs";
import { renameField, renameObject } from "../src/workspace/docOps";
import { runQuery } from "../src/engine/engine";

const field = (id: string, name: string, type: FieldType = "ShortText"): Field => ({ id, name, type, ...defaultFieldProps(type) }) as Field;
const col = (c: Partial<QueryColumn>): QueryColumn => ({ table: "", field: "", show: true, sort: "", criteria: "", ...c });

function makeDoc(): ProjectDoc {
  const d = emptyProject();
  d.tables.push({
    id: "t1",
    name: "People",
    fields: [field("p1", "ID", "Number"), field("p2", "First"), field("p3", "Name")],
    rows: [
      { _id: "a", p1: 1, p2: "Ann", p3: "Lee" },
      { _id: "b", p1: 2, p2: "Bo", p3: "Cruz" },
    ],
    nextAutoNumber: 3,
  });
  d.tables.push({ id: "t2", name: "Orders", fields: [field("o1", "PersonID", "Number"), field("o2", "Name")], rows: [{ _id: "x", o1: 1, o2: "Pens" }], nextAutoNumber: 1 });
  return d;
}
const addQuery = (d: ProjectDoc, q: Partial<QueryDef> & { id: string; name: string }) => {
  const full = { mode: "sql", sql: "", ...q } as QueryDef;
  if (full.design && !q.sql) full.sql = designSql(d, full.design);
  d.queries.push(full);
  return full;
};
const people = (d: ProjectDoc) => d.tables[0];
const run = async (d: ProjectDoc, name: string) => (await runQuery(d, d.queries.find((q) => q.name === name)!.sql, {})).rows;

describe("renaming a field", () => {
  it("updates a design query's grid, calculated columns, criteria and saved SQL", async () => {
    const d = makeDoc();
    addQuery(d, {
      id: "q1",
      name: "Q",
      mode: "design",
      design: { tables: ["People"], columns: [col({ table: "People", field: "First" }), col({ field: "UCase([First])", expr: true, alias: "Up" }), col({ table: "People", field: "ID", criteria: "<> 0 And [First] Like \"A*\"" })] },
    });
    renameField(d, people(d), "p2", "Given");
    const q = d.queries[0];
    expect(q.design!.columns.map((c) => c.field)).toEqual(["Given", "UCase([Given])", "ID"]);
    expect(q.design!.columns[2].criteria).toBe('<> 0 And [Given] Like "A*"');
    expect(q.sql).not.toMatch(/First/);
    expect(await run(d, "Q")).toEqual([["Ann", "ANN", 1]]);
  });

  it("updates SQL View queries without touching text, aliases, functions or other tables' fields", async () => {
    const sql = `SELECT p.First, First & " First" AS Label, First(o.Name) AS FirstOrder, People.Name FROM People AS p INNER JOIN Orders AS o ON p.ID = o.PersonID WHERE Name = "x"`;
    const otherHas = (src: string, c: string) => src === "orders" && c.toLowerCase() === "name";
    expect(renameColumnInSql(sql, "People", "First", "Given", otherHas).sql).toBe(
      `SELECT p.[Given], [Given] & " First" AS Label, First(o.Name) AS FirstOrder, People.Name FROM People AS p INNER JOIN Orders AS o ON p.ID = o.PersonID WHERE Name = "x"`,
    );
    // Name is in both tables: only the qualified reference to People's is changed.
    expect(renameColumnInSql(sql, "People", "Name", "Surname", otherHas).sql).toContain("People.[Surname] FROM");
    expect(renameColumnInSql(sql, "People", "Name", "Surname", otherHas).sql).toContain(`WHERE Name = "x"`);
    // A query that doesn't read People isn't changed.
    expect(renameColumnInSql("SELECT First FROM Orders", "People", "First", "Given", () => false).sql).toBe("SELECT First FROM Orders");
  });

  it("follows the field through queries based on queries, and their forms", async () => {
    const d = makeDoc();
    addQuery(d, { id: "q1", name: "Q1", sql: "SELECT First, ID FROM People" });
    addQuery(d, { id: "q2", name: "Q2", sql: "SELECT * FROM Q1 WHERE First <> 'Zed'" });
    addQuery(d, { id: "q3", name: "Q3", sql: "SELECT Q2.First AS Nick FROM Q2" });
    addQuery(d, { id: "q4", name: "Q4", sql: "SELECT Nick FROM Q3" });
    d.forms.push({
      id: "f1",
      name: "F",
      title: "F",
      source: { kind: "query", id: "q2" },
      columns: ["First", "ID"],
      layout: {
        width: 400,
        sections: { header: 0, detail: 200, footer: 0 },
        theme: "office",
        controls: [
          { id: "c1", type: "textbox", name: "First", section: "detail", x: 0, y: 0, w: 100, h: 20, field: "First", label: "First" },
          { id: "c2", type: "textbox", name: "Hello", section: "detail", x: 0, y: 30, w: 100, h: 20, field: '="Hi " & [First]' },
        ],
      },
    } as never);
    renameField(d, people(d), "p2", "Given");
    expect(d.queries.map((q) => q.sql)).toEqual([
      "SELECT [Given], ID FROM People",
      "SELECT * FROM Q1 WHERE [Given] <> 'Zed'",
      "SELECT Q2.[Given] AS Nick FROM Q2",
      "SELECT Nick FROM Q3", // Q3 keeps its own column name, so nothing past it changes
    ]);
    const f = d.forms[0];
    expect(f.columns).toEqual(["Given", "ID"]);
    expect(f.layout!.controls.map((c) => [c.field, c.label])).toEqual([
      ["Given", "Given"],
      ['="Hi " & [Given]', undefined],
    ]);
    expect(await run(d, "Q4")).toEqual([["Ann"], ["Bo"]]);
  });

  it("updates append and update queries' fields", () => {
    const has = () => false;
    expect(renameColumnInSql("INSERT INTO People (ID, First) SELECT PersonID, Name FROM Orders", "People", "First", "Given", has).sql).toBe("INSERT INTO People (ID, [Given]) SELECT PersonID, Name FROM Orders");
    expect(renameColumnInSql("UPDATE People SET First = UCase(First) WHERE ID = 1", "People", "First", "Given", has).sql).toBe("UPDATE People SET [Given] = UCase([Given]) WHERE ID = 1");
  });

  it("handles the Access templates' SQL (IIf/IsNull, Table.*, DISTINCTROW, form references)", () => {
    const sql =
      'SELECT DISTINCTROW IIf(IsNull([Last Name]),[First Name],[Last Name] & ", " & [First Name]) AS [Contact Name], Contacts.* FROM Contacts WHERE Contacts.ID = Forms![Contact Details]![First Name] ORDER BY Contacts.[First Name];';
    const r = renameColumnInSql(sql, "Contacts", "First Name", "Given Name", () => false);
    expect(r.sql).toBe(
      'SELECT DISTINCTROW IIf(IsNull([Last Name]),[Given Name],[Last Name] & ", " & [Given Name]) AS [Contact Name], Contacts.* FROM Contacts WHERE Contacts.ID = Forms![Contact Details]![First Name] ORDER BY Contacts.[Given Name];',
    );
    // Contacts.* shows the field under its new name, so queries and forms based on this one follow.
    expect(r.outputRenamed).toBe(true);
  });

  it("only changes [Field] in label templates", () => {
    expect(renameColumnInExpr("Dear [First], it's First class", "First", "Given", { unqualified: true, bracketsOnly: true })).toBe("Dear [Given], it's First class");
  });
});

describe("renaming a table or query", () => {
  it("updates FROM, joins and Table.Field references, not fields or aliases with that name", async () => {
    expect(renameSourceInSql("SELECT People.First, Orders.People FROM People INNER JOIN Orders ON People.ID = Orders.PersonID", "People", "Person")).toBe(
      "SELECT [Person].First, Orders.People FROM [Person] INNER JOIN Orders ON [Person].ID = Orders.PersonID",
    );
    expect(renameSourceInSql("SELECT People.First FROM Staff AS People", "People", "Person")).toBe("SELECT People.First FROM Staff AS People");

    const d = makeDoc();
    addQuery(d, { id: "q1", name: "Q1", mode: "design", design: { tables: ["People"], columns: [col({ table: "People", field: "First" }), col({ field: "[People].[First] & '!'", expr: true, alias: "X" })] } });
    addQuery(d, { id: "q2", name: "Q2", sql: "SELECT Q1.First FROM Q1" });
    renameObject(d, "table", "t1", "Person");
    renameObject(d, "query", "q1", "Names");
    expect(d.queries[0].design!.columns[1].field).toBe("[Person].[First] & '!'");
    expect(d.queries[1].sql).toBe("SELECT [Names].First FROM [Names]");
    expect(await run(d, "Q2")).toEqual([["Ann"], ["Bo"]]);
  });
});
