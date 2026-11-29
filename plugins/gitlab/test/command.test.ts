import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";

describe("/gitlab words", () => {
  it("reads kind, state, project and number in any order", () => {
    expect(words("")).toEqual({ what: undefined, filter: "", project: "", iid: 0 });
    expect(words("issues closed acme/team/web")).toEqual({
      what: "issue",
      filter: "closed",
      project: "acme/team/web",
      iid: 0,
    });
    expect(words("acme/web 9001 pipelines")).toMatchObject({ what: "pipeline", iid: 9001 });
    expect(words("  refresh  ")).toMatchObject({ what: undefined, iid: 0 });
  });
  it("lets !12 and #7 name the kind, which a later kind word does not override", () => {
    expect(words("!12")).toMatchObject({ what: "merge_request", iid: 12 });
    expect(words("#7")).toMatchObject({ what: "issue", iid: 7 });
    expect(words("!12 issues")).toMatchObject({ what: "merge_request", iid: 12 });
  });
  it("refuses a word it does not know, naming the usage", () => {
    expect(() => words("frobnicate")).toThrow(USAGE);
    expect(() => words("!x")).toThrow(USAGE);
    expect(() => words("a/b c")).toThrow(USAGE);
  });
});
