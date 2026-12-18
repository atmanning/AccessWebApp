import { describe, expect, it } from "vitest";
import { emptyProject, type ProjectDoc } from "../../shared/model.js";
import { exportNotes, toExportDocument } from "../src/export.js";

describe("exporting fields that allow multiple values", () => {
  it("writes them as text holding the values, drops their relationships, and says so", () => {
    const d: ProjectDoc = emptyProject();
    d.tables.push({ id: "t1", name: "Clubs", fields: [{ id: "c1", name: "ID", type: "AutoNumber", primaryKey: true }], rows: [{ _id: "a", c1: 1 }], nextAutoNumber: 2 });
    d.tables.push({
      id: "t2",
      name: "Students",
      fields: [{ id: "s1", name: "Clubs", type: "Number", numberSize: "Long", lookup: { display: "combo", rowSourceType: "table", rowSource: "t1", multiple: true } }],
      rows: [{ _id: "x", s1: "1, 2" }],
      nextAutoNumber: 1,
    });
    d.relationships.push({ id: "r", fromTable: "t1", fromField: "c1", toTable: "t2", toField: "s1", enforce: false });
    const x = toExportDocument(d);
    expect(x.tables[1].columns[0]).toMatchObject({ name: "Clubs", type: "ShortText", size: 255 });
    expect(x.tables[1].columns[0].numberSize).toBeUndefined();
    expect(x.tables[1].rows).toEqual([["1, 2"]]);
    expect(x.relationships).toEqual([]);
    expect(exportNotes(d)[0]).toMatch(/Students\.Clubs allows multiple values/);
  });
});
