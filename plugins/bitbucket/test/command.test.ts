import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";

describe("/bitbucket words", () => {
  it("reads kind, state, repository and number in any order", () => {
    expect(words("")).toEqual({ what: undefined, filter: "", repo: "", id: 0 });
    expect(words("prs declined acme/web")).toEqual({
      what: "pull_request",
      filter: "declined",
      repo: "acme/web",
      id: 0,
    });
    expect(words("acme/web 31 pipelines")).toMatchObject({ what: "pipeline", id: 31 });
    expect(words("repos acme/web")).toMatchObject({ what: "repository", repo: "acme/web" });
    expect(words("  refresh  ")).toMatchObject({ what: undefined, id: 0 });
  });
  it("lets #12 name a pull request, which a later kind word does not override", () => {
    expect(words("#12")).toMatchObject({ what: "pull_request", id: 12 });
    expect(words("#12 pipelines")).toMatchObject({ what: "pull_request", id: 12 });
  });
  it("refuses a word it does not know, naming the usage", () => {
    expect(() => words("frobnicate")).toThrow(USAGE);
    expect(() => words("#x")).toThrow(USAGE);
    expect(() => words("a/b c")).toThrow(USAGE);
    expect(() => words("a/b/c")).toThrow(USAGE);
  });
});
