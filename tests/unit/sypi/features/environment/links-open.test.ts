import { detectEnvironment } from "@synthryn/sytui";
import { describe, expect, it } from "vitest";
import { linksOpen } from "../../../../../apps/sypi/src/features/environment/host.ts";

const answer = (
  variables: Record<string, string>,
  setting: boolean | "auto" = "auto",
  pixels = false,
) => linksOpen(setting, detectEnvironment({ environment: variables }), pixels, variables);

describe("whether a link opens in the terminal", () => {
  it("says no for a terminal that does not open links", () => {
    expect(answer({ TERM: "xterm-256color", XTERM_VERSION: "XTerm(390)" })).toBe(false);
    expect(answer({ TERM: "xterm-256color", VTE_VERSION: "4800" })).toBe(false);
  });
  it("says yes for one that does, until its text is a picture", () => {
    const kitty = { TERM: "xterm-kitty", KITTY_WINDOW_ID: "1" };
    expect(answer(kitty)).toBe(true);
    expect(answer(kitty, "auto", true)).toBe(false);
    expect(answer(kitty, true, true)).toBe(false);
  });
  it("follows the setting over the terminal", () => {
    expect(answer({ TERM: "xterm-256color" }, true)).toBe(true);
    expect(answer({ TERM: "xterm-kitty", KITTY_WINDOW_ID: "1" }, false)).toBe(false);
  });
  it("says no inside a tmux too old to pass links on", () => {
    const tmux = { TERM: "tmux-256color", TMUX: "/tmp/tmux", TERM_PROGRAM: "tmux" };
    expect(answer({ ...tmux, TERM_PROGRAM_VERSION: "3.3a", KITTY_WINDOW_ID: "1" })).toBe(false);
  });
});
