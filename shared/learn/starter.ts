/**
 * The lessons' database: Paws & Claws Pet Rescue. Each lesson starts from a fresh copy at the
 * stage it needs, so a student who struggled with one lesson still starts the next one cleanly.
 */
import type { ProjectDoc, Row, TableDef } from "../model.js";
import type { StarterStage } from "./types.js";

const ANIMALS: [string, string, string, number, string, string, boolean, string][] = [
  ["Daisy", "Dog", "Beagle", 3, "F", "2026-08-02", false, "Loves squeaky toys"],
  ["Whiskrs", "Cat", "Tabby", 2, "M", "2026-08-11", false, "Shy at first, then a lap cat"],
  ["Pepper", "Dog", "Border Collie", 1, "F", "2026-08-20", false, "Needs lots of exercise"],
  ["Mochi", "Cat", "Siamese", 5, "F", "2026-07-15", true, "Talks a lot"],
  ["Rocket", "Rabbit", "Holland Lop", 1, "M", "2026-09-01", false, "Eats every carrot in sight"],
  ["Duke", "Dog", "Labrador", 7, "M", "2026-06-30", true, "Gentle giant"],
  ["Luna", "Cat", "Black Shorthair", 1, "F", "2026-09-04", false, "Playful kitten"],
  ["Bella", "Dog", "Boxer", 4, "F", "2026-07-22", false, "Great with kids"],
  ["Nibbles", "Guinea Pig", "Abyssinian", 2, "M", "2026-09-10", false, "Squeaks when happy"],
  ["Oliver", "Cat", "Maine Coon", 6, "M", "2026-05-18", true, "Huge and fluffy"],
  ["Bruno", "Dog", "Mixed", 2, "M", "2026-09-12", false, "Still learning to walk on a leash"],
  ["Hazel", "Rabbit", "Lionhead", 3, "F", "2026-08-28", false, "Likes being brushed"],
  ["Ziggy", "Cat", "Calico", 8, "F", "2026-06-05", false, "Senior lady, very calm"],
  ["Zzz Test Record", "Dog", "Delete me", 0, "M", "2026-01-01", false, "Entered by mistake. Please delete!"],
];

const ADOPTERS: [string, string, string, string, string][] = [
  ["Maya", "Okafor", "555-0141", "maya.okafor@example.com", "Riverside"],
  ["Liam", "Chen", "555-0187", "liam.chen@example.com", "Hillcrest"],
  ["Sofia", "Ramirez", "555-0122", "sofia.r@example.com", "Riverside"],
  ["Noah", "Patel", "555-0164", "noah.patel@example.com", "Lakeview"],
  ["Ava", "Johnson", "555-0199", "ava.j@example.com", "Hillcrest"],
  ["Ethan", "Kim", "555-0110", "ethan.kim@example.com", "Oak Park"],
  ["Zoe", "Martin", "555-0175", "zoe.m@example.com", "Lakeview"],
  ["Lucas", "Nguyen", "555-0133", "lucas.n@example.com", "Riverside"],
];

/** [AnimalID, AdopterID, date, fee] — the adopted animals (4 Mochi, 6 Duke, 10 Oliver) plus earlier ones. */
const ADOPTIONS: [number, number, string, number][] = [
  [4, 2, "2026-09-02", 85],
  [6, 1, "2026-08-14", 150],
  [10, 5, "2026-07-01", 85],
  [2, 7, "2026-09-20", 85],
  [3, 4, "2026-09-25", 175],
  [5, 3, "2026-09-28", 45],
];

function animals(): TableDef {
  return {
    id: "t_animals",
    name: "Animals",
    description: "Every animal that has come into the rescue",
    fields: [
      { id: "an_id", name: "AnimalID", type: "AutoNumber", primaryKey: true },
      { id: "an_name", name: "Name", type: "ShortText", size: 50, required: true },
      { id: "an_species", name: "Species", type: "ShortText", size: 30 },
      { id: "an_breed", name: "Breed", type: "ShortText", size: 50 },
      { id: "an_age", name: "Age", type: "Number", numberSize: "Integer", description: "Age in years" },
      { id: "an_sex", name: "Sex", type: "ShortText", size: 1 },
      { id: "an_intake", name: "IntakeDate", type: "DateTime" },
      { id: "an_adopted", name: "Adopted", type: "YesNo", defaultValue: "No" },
      { id: "an_notes", name: "Notes", type: "LongText" },
    ],
    rows: ANIMALS.map((a, i): Row => ({
      _id: `r_an${i + 1}`,
      an_id: i + 1,
      an_name: a[0],
      an_species: a[1],
      an_breed: a[2],
      an_age: a[3],
      an_sex: a[4],
      an_intake: a[5],
      an_adopted: a[6],
      an_notes: a[7],
    })),
    nextAutoNumber: ANIMALS.length + 1,
  };
}

function adopters(): TableDef {
  return {
    id: "t_adopters",
    name: "Adopters",
    description: "People who have adopted (or want to adopt) an animal",
    fields: [
      { id: "ad_id", name: "AdopterID", type: "AutoNumber", primaryKey: true },
      { id: "ad_first", name: "FirstName", type: "ShortText", size: 40, required: true },
      { id: "ad_last", name: "LastName", type: "ShortText", size: 40, required: true },
      { id: "ad_phone", name: "Phone", type: "ShortText", size: 20 },
      { id: "ad_email", name: "Email", type: "ShortText", size: 120 },
      { id: "ad_city", name: "City", type: "ShortText", size: 40 },
    ],
    rows: ADOPTERS.map((a, i): Row => ({ _id: `r_ad${i + 1}`, ad_id: i + 1, ad_first: a[0], ad_last: a[1], ad_phone: a[2], ad_email: a[3], ad_city: a[4] })),
    nextAutoNumber: ADOPTERS.length + 1,
  };
}

/** The Volunteers table as a student would have built it in "Design a Table". */
function volunteers(): TableDef {
  return {
    id: "t_volunteers",
    name: "Volunteers",
    fields: [
      { id: "vo_id", name: "VolunteerID", type: "AutoNumber", primaryKey: true },
      { id: "vo_first", name: "FirstName", type: "ShortText", size: 255 },
      { id: "vo_last", name: "LastName", type: "ShortText", size: 255 },
      { id: "vo_phone", name: "Phone", type: "ShortText", size: 255 },
      { id: "vo_start", name: "StartDate", type: "DateTime" },
      { id: "vo_active", name: "Active", type: "YesNo" },
    ],
    rows: [],
    nextAutoNumber: 1,
  };
}

function adoptions(): TableDef {
  return {
    id: "t_adoptions",
    name: "Adoptions",
    description: "Which adopter took home which animal, and when",
    fields: [
      { id: "ao_id", name: "AdoptionID", type: "AutoNumber", primaryKey: true },
      { id: "ao_animal", name: "AnimalID", type: "Number", numberSize: "Long", required: true },
      { id: "ao_adopter", name: "AdopterID", type: "Number", numberSize: "Long", required: true },
      { id: "ao_date", name: "AdoptionDate", type: "DateTime" },
      { id: "ao_fee", name: "Fee", type: "Currency" },
    ],
    rows: ADOPTIONS.map((a, i): Row => ({ _id: `r_ao${i + 1}`, ao_id: i + 1, ao_animal: a[0], ao_adopter: a[1], ao_date: a[2], ao_fee: a[3] })),
    nextAutoNumber: ADOPTIONS.length + 1,
  };
}

/** A fresh copy of the lesson database at a stage. */
export function buildStarter(stage: StarterStage): ProjectDoc {
  const doc: ProjectDoc = {
    version: 1,
    tables: [animals(), adopters()],
    queries: [
      {
        id: "q_cats",
        name: "Cats",
        mode: "design",
        sql: "SELECT [Animals].[Name], [Animals].[Breed], [Animals].[Age]\nFROM [Animals]\nWHERE [Animals].[Species] = \"Cat\"\nORDER BY [Animals].[Name] ASC;",
        design: {
          tables: ["Animals"],
          columns: [
            { table: "Animals", field: "Name", show: true, sort: "ASC", criteria: "" },
            { table: "Animals", field: "Breed", show: true, sort: "", criteria: "" },
            { table: "Animals", field: "Age", show: true, sort: "", criteria: "" },
            { table: "Animals", field: "Species", show: false, sort: "", criteria: "\"Cat\"" },
          ],
        },
      },
    ],
    forms: [
      {
        id: "fm_animal_card",
        name: "Animal Card",
        title: "Animal Card",
        source: { kind: "table", id: "t_animals" },
        columns: ["AnimalID", "Name", "Species", "Breed", "Age", "Sex", "IntakeDate", "Adopted", "Notes"],
      },
    ],
    reports: [
      {
        id: "rp_animal_list",
        name: "Animal List",
        title: "Animals at Paws & Claws",
        source: { kind: "table", id: "t_animals" },
        columns: ["Name", "Species", "Breed", "Age", "IntakeDate"],
        sortBy: "Name",
      },
    ],
    relationships: [],
  };
  const order: StarterStage[] = ["basics", "volunteers", "adoptions", "related", "queries"];
  const at = order.indexOf(stage);
  // The practice record is only for the datasheet lesson.
  if (at >= 1) {
    const t = doc.tables[0];
    t.rows = t.rows.filter((r) => r.an_name !== "Zzz Test Record").map((r) => (r.an_name === "Whiskrs" ? { ...r, an_name: "Whiskers" } : r));
    doc.tables.push(volunteers());
  }
  if (at >= 2) {
    doc.tables.push(adoptions());
    const adopted = new Set(ADOPTIONS.map((a) => a[0]));
    doc.tables[0].rows = doc.tables[0].rows.map((r) => (adopted.has(r.an_id as number) ? { ...r, an_adopted: true } : r));
  }
  if (at >= 3) {
    doc.relationships.push(
      { id: "rel_animal", fromTable: "t_animals", fromField: "an_id", toTable: "t_adoptions", toField: "ao_animal", enforce: true },
      { id: "rel_adopter", fromTable: "t_adopters", fromField: "ad_id", toTable: "t_adoptions", toField: "ao_adopter", enforce: true },
    );
  }
  if (at >= 4) {
    doc.queries.push({
      id: "q_adoption_details",
      name: "Adoption Details",
      mode: "design",
      sql: "SELECT [Animals].[Name], [Animals].[Species], [Adopters].[FirstName], [Adopters].[LastName], [Adoptions].[AdoptionDate], [Adoptions].[Fee]\nFROM ([Adopters] INNER JOIN [Adoptions] ON [Adopters].[AdopterID] = [Adoptions].[AdopterID]) INNER JOIN [Animals] ON [Animals].[AnimalID] = [Adoptions].[AnimalID];",
      design: {
        tables: ["Adopters", "Adoptions", "Animals"],
        columns: [
          { table: "Animals", field: "Name", show: true, sort: "", criteria: "" },
          { table: "Animals", field: "Species", show: true, sort: "", criteria: "" },
          { table: "Adopters", field: "FirstName", show: true, sort: "", criteria: "" },
          { table: "Adopters", field: "LastName", show: true, sort: "", criteria: "" },
          { table: "Adoptions", field: "AdoptionDate", show: true, sort: "", criteria: "" },
          { table: "Adoptions", field: "Fee", show: true, sort: "", criteria: "" },
        ],
      },
    });
  }
  return doc;
}
