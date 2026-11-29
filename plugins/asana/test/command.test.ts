import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";

describe("/asana words", () => {
  it("reads a list, a task id, a project and a row number", () => {
    expect(words("")).toEqual({ show: undefined, id: "", project: false, number: 0 });
    expect(words("projects")).toMatchObject({ show: "projects" });
    expect(words("tasks refresh")).toMatchObject({ show: "tasks" });
    expect(words("1200000000000001")).toMatchObject({ id: "1200000000000001", project: false });
    expect(words("project 1300000000000001")).toMatchObject({
      id: "1300000000000001",
      project: true,
    });
    expect(words("#2")).toMatchObject({ number: 2 });
  });

  it("refuses anything else, and a project without an id", () => {
    expect(() => words("everything")).toThrow(USAGE);
    expect(() => words("project")).toThrow(USAGE);
    expect(() => words("../x")).toThrow(USAGE);
  });
});
