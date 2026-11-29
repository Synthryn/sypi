import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";

describe("/todoist words", () => {
  it("reads a view, a task id, a project, a label and a row number", () => {
    expect(words("")).toEqual({ show: undefined, id: "", project: "", label: "", number: 0 });
    expect(words("upcoming")).toMatchObject({ show: "upcoming" });
    expect(words("labels refresh")).toMatchObject({ show: "labels" });
    expect(words("6001000001")).toMatchObject({ id: "6001000001" });
    expect(words("task 6Xg4pJ8mQ3vR2wZk")).toMatchObject({ id: "6Xg4pJ8mQ3vR2wZk" });
    expect(words("project Side projects")).toMatchObject({ project: "Side projects" });
    expect(words("label @calls")).toMatchObject({ label: "calls" });
    expect(words("#2")).toMatchObject({ number: 2 });
  });

  it("refuses anything else, and a project or label without a name", () => {
    for (const bad of ["everything", "project", "label", "../x", "inbox"])
      expect(() => words(bad), bad).toThrow(USAGE);
  });
});
