import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";
import * as f from "./fixtures.ts";

describe("/airtable words", () => {
  it("reads the bases, ids by their kind, a search and a row number", () => {
    expect(words("")).toEqual({
      show: undefined,
      base: "",
      table: "",
      record: "",
      search: "",
      number: 0,
    });
    expect(words("bases")).toMatchObject({ show: "bases" });
    expect(words(f.ACME.id)).toMatchObject({ base: f.ACME.id, table: "" });
    expect(words(`${f.ACME.id} ${f.CONTACTS.id} refresh`)).toMatchObject({
      base: f.ACME.id,
      table: f.CONTACTS.id,
    });
    expect(words(`${f.ACME.id} ${f.CONTACTS.id} ${f.ANA.id}`)).toMatchObject({ record: f.ANA.id });
    expect(words(`${f.ACME.id} ${f.CONTACTS.id} search Ana  Lindqvist`)).toMatchObject({
      search: "Ana Lindqvist",
    });
    expect(words("#2")).toMatchObject({ number: 2 });
  });

  it("refuses anything else, a table without its base and a search without words", () => {
    expect(() => words("everything")).toThrow(USAGE);
    expect(() => words(f.CONTACTS.id)).toThrow(USAGE);
    expect(() => words(`${f.ACME.id} ${f.ANA.id}`)).toThrow(USAGE);
    expect(() => words("search")).toThrow(USAGE);
    expect(() => words("../x")).toThrow(USAGE);
  });
});
