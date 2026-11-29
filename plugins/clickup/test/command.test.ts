import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";

describe("/clickup words", () => {
  it("reads a view, a task id, a list and a row number", () => {
    expect(words("")).toEqual({ show: undefined, id: "", list: false, number: 0 });
    expect(words("workspaces")).toMatchObject({ show: "browse" });
    expect(words("mine refresh")).toMatchObject({ show: "mine" });
    expect(words("86a1b2c3d")).toMatchObject({ id: "86a1b2c3d", list: false });
    expect(words("list 901100000001")).toMatchObject({ id: "901100000001", list: true });
    expect(words("#2")).toMatchObject({ number: 2 });
  });

  it("refuses anything else, and a list without a numeric id", () => {
    expect(() => words("every thing!")).toThrow(USAGE);
    expect(() => words("list")).toThrow(USAGE);
    expect(() => words("list abc")).toThrow(USAGE);
    expect(() => words("../x")).toThrow(USAGE);
  });
});
