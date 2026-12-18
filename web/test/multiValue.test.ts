/** Fields that allow multiple values (Access's multivalued lookup fields). */
import { describe, expect, it, vi } from "vitest";

vi.mock("sql.js/dist/sql-wasm.wasm?url", async () => {
  const { createRequire } = await import("node:module");
  return { default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm") };
});

import { defaultFieldProps, emptyProject, joinMulti, splitMulti, type Field, type FieldType, type ProjectDoc } from "../../shared/model";
import { parseInput, formatValue } from "../src/engine/values";
import { setFieldLookup, countMultiValueRecords } from "../src/workspace/docOps";
import { runQuery } from "../src/engine/engine";
import { multiLabels } from "../src/ui/MultiValueList";

const field = (id: string, name: string, type: FieldType = "ShortText"): Field => ({ id, name, type, ...defaultFieldProps(type) }) as Field;

describe("multiple values", () => {
  it("are stored as one text value, in list order, without repeats", () => {
    expect(joinMulti(["Blue", "Red", "Blue"], ["Red", "Green", "Blue"])).toBe("Red, Blue");
    expect(splitMulti("Red, Blue")).toEqual(["Red", "Blue"]);
    expect(splitMulti(null)).toEqual([]);
    // Listed values that contain commas are still found whole.
    expect(splitMulti("Smith, John, Lee", ["Smith, John", "Lee"])).toEqual(["Smith, John", "Lee"]);
  });

  it("check each value against the field's type", () => {
    const ids = { ...field("f1", "Tags", "Number"), lookup: { display: "combo", rowSourceType: "values", rowSource: "1;2;3", multiple: true } } as Field;
    expect(parseInput(ids, "3, 1")).toEqual({ ok: true, value: "3, 1" });
    expect(parseInput(ids, "")).toEqual({ ok: true, value: null });
    expect(parseInput(ids, "3, x").ok).toBe(false);
    expect(formatValue(ids, "3, 1")).toBe("3, 1");
    expect(multiLabels(["3", "1"], [{ value: "1", label: "Art" }, { value: "3", label: "Music" }])).toBe("Music, Art");
  });

  it("converts the data when Allow Multiple Values is turned on and off, and stops enforcing integrity", () => {
    const d: ProjectDoc = emptyProject();
    d.tables.push({ id: "t1", name: "Clubs", fields: [{ ...field("c1", "ID", "AutoNumber"), primaryKey: true }, field("c2", "Name")], rows: [{ _id: "a", c1: 1, c2: "Art" }, { _id: "b", c1: 2, c2: "Music" }], nextAutoNumber: 3 });
    d.tables.push({ id: "t2", name: "Students", fields: [field("s1", "Name"), { ...field("s2", "Club", "Number"), numberSize: "Long" } as Field], rows: [{ _id: "x", s1: "Ann", s2: 1 }, { _id: "y", s1: "Bo", s2: null }], nextAutoNumber: 1 });
    d.relationships.push({ id: "r1", fromTable: "t1", fromField: "c1", toTable: "t2", toField: "s2", enforce: true, cascadeDelete: true });
    const students = d.tables[1];
    const lookup = { display: "combo" as const, rowSourceType: "table" as const, rowSource: "t1", boundColumn: "ID", displayColumn: "Name" };

    expect(setFieldLookup(d, students, "s2", { ...lookup, multiple: true })).toEqual({ trimmed: 0, unenforced: 1 });
    expect(students.rows.map((r) => r.s2)).toEqual(["1", null]);
    expect(d.relationships[0]).toMatchObject({ enforce: false });
    expect(d.relationships[0].cascadeDelete).toBeUndefined();

    students.rows[0].s2 = "1, 2";
    expect(countMultiValueRecords(students, "s2")).toBe(1);
    expect(setFieldLookup(d, students, "s2", lookup)).toEqual({ trimmed: 1, unenforced: 0 });
    expect(students.rows.map((r) => r.s2)).toEqual([1, null]);
  });

  it("can be queried: shown as a list, found with Like", async () => {
    const d: ProjectDoc = emptyProject();
    const colors = { ...field("f2", "Colors"), lookup: { display: "combo", rowSourceType: "values", rowSource: '"Red";"Green";"Blue"', multiple: true } } as Field;
    d.tables.push({ id: "t1", name: "Cars", fields: [field("f1", "Model"), colors], rows: [{ _id: "a", f1: "A", f2: "Red, Blue" }, { _id: "b", f1: "B", f2: "Green" }, { _id: "c", f1: "C", f2: null }], nextAutoNumber: 1 });
    const r = await runQuery(d, `SELECT Model, Colors FROM Cars WHERE Colors Like "*Blue*"`);
    expect(r.rows).toEqual([["A", "Red, Blue"]]);
    expect(r.fields[1]?.lookup?.multiple).toBe(true);
  });
});
