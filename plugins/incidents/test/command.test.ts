import { describe, expect, it } from "vitest";
import { USAGE, words } from "../src/command.ts";

describe("/incidents words", () => {
  it("reads a filter, an id and a number in any order", () => {
    expect(words("")).toEqual({ show: undefined, id: "", number: 0 });
    expect(words("resolved")).toMatchObject({ show: "resolved" });
    expect(words("on-call")).toMatchObject({ show: "oncall" });
    expect(words("  refresh  ")).toMatchObject({ show: undefined, id: "" });
    expect(words("Q2K8F1AB3C4D5")).toMatchObject({ id: "Q2K8F1AB3C4D5" });
    expect(words("#1234 triggered")).toEqual({ show: "triggered", id: "", number: 1234 });
  });
  it("refuses a word it does not know, naming the usage", () => {
    expect(() => words("frobnicate")).toThrow(USAGE);
    expect(() => words("#x")).toThrow(USAGE);
    expect(() => words("q2k8")).toThrow(USAGE);
  });
});
