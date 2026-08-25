import { dirname, join } from "node:path";
import { setKeybindings } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import {
  STAR_INVITE_ASK_PROBABILITY,
  STAR_INVITE_COOLDOWN_MS,
  StarInvite,
  decideStarInvite,
  parseStarInviteState,
  readStarInviteState,
  starInviteStatePath,
  writeStarInviteState,
  type StarInviteDecisionInput,
  type StarInviteNotice,
  type StarInviteState,
} from "../src/core/star-invite.ts";
import { HomeSurfaceComponent } from "../src/modes/interactive/components/home-surface.ts";
import { SESSION_HINTS } from "../src/modes/interactive/components/session-hints.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
const NOW = 1_000_000_000_000;
const STATE_PATH = join("/state", "star-invite.json");
const NOTICE: StarInviteNotice = {
  text: "star sypi on github · https://github.com/Synthryn/sypi · s open · d dismiss",
  url: "https://github.com/Synthryn/sypi",
};

function decide(overrides: Partial<StarInviteDecisionInput> = {}) {
  return decideStarInvite({
    state: { dismissed: false },
    now: NOW,
    random: () => 0,
    ...overrides,
  });
}

describe("decideStarInvite", () => {
  it("asks with a fresh state when the random draw lands inside the probability", () => {
    const decision = decide({ random: () => STAR_INVITE_ASK_PROBABILITY - 0.01 });

    expect(decision.shouldAsk).toBe(true);
    expect(decision.nextState).toEqual({ dismissed: false, lastAskedAt: NOW });
  });

  it("stays silent when the random draw misses", () => {
    const decision = decide({ random: () => STAR_INVITE_ASK_PROBABILITY + 0.01 });

    expect(decision.shouldAsk).toBe(false);
    expect(decision.nextState).toEqual({ dismissed: false });
  });

  it("never asks once dismissed", () => {
    const state: StarInviteState = { dismissed: true };
    const decision = decide({ state, random: () => 0 });

    expect(decision.shouldAsk).toBe(false);
    expect(decision.nextState).toEqual(state);
  });

  it("never asks while offline", () => {
    const decision = decide({ offline: true, random: () => 0 });

    expect(decision.shouldAsk).toBe(false);
  });

  it("never asks when the feature gate is off", () => {
    const decision = decide({ enabled: false, random: () => 0 });

    expect(decision.shouldAsk).toBe(false);
  });

  it("skips an ask inside the cooldown window after the last ask", () => {
    const decision = decide({
      state: { dismissed: false, lastAskedAt: NOW - STAR_INVITE_COOLDOWN_MS + 1 },
      random: () => 0,
    });

    expect(decision.shouldAsk).toBe(false);
  });

  it("asks again once the cooldown window has fully elapsed", () => {
    const decision = decide({
      state: { dismissed: false, lastAskedAt: NOW - STAR_INVITE_COOLDOWN_MS },
      random: () => 0,
    });

    expect(decision.shouldAsk).toBe(true);
    expect(decision.nextState).toEqual({ dismissed: false, lastAskedAt: NOW });
  });

  it("leaves the persisted state unchanged when it does not ask", () => {
    const state: StarInviteState = { dismissed: false, lastAskedAt: NOW - 1 };
    const decision = decide({ state, random: () => 1 });

    expect(decision.nextState).toEqual(state);
  });
});

describe("parseStarInviteState", () => {
  it("accepts a well-formed state", () => {
    expect(parseStarInviteState({ dismissed: true })).toEqual({ dismissed: true });
    expect(parseStarInviteState({ dismissed: false, lastAskedAt: 42 })).toEqual({
      dismissed: false,
      lastAskedAt: 42,
    });
  });

  it("defaults empty and malformed payloads to a fresh state", () => {
    expect(parseStarInviteState(undefined)).toEqual({ dismissed: false });
    expect(parseStarInviteState("junk")).toEqual({ dismissed: false });
    expect(parseStarInviteState({ dismissed: "yes" })).toEqual({ dismissed: false });
    expect(parseStarInviteState({ dismissed: true, lastAskedAt: "yesterday" })).toEqual({
      dismissed: true,
    });
  });
});

describe("star-invite state file IO", () => {
  type ReadFileFn = (path: string) => string;
  type WriteFileFn = (path: string, contents: string) => void;
  type MkdirFn = (dir: string) => void;

  it("derives the state path from the agent dir", () => {
    expect(starInviteStatePath("/agent")).toBe(join("/agent", "star-invite.json"));
  });

  it("reads an empty state when the file is missing or corrupt", () => {
    const missing = new Error("no such file") as NodeJS.ErrnoException;
    missing.code = "ENOENT";
    const readFile = vi.fn<ReadFileFn>(() => {
      throw missing;
    });
    expect(readStarInviteState(STATE_PATH, readFile)).toEqual({ dismissed: false });

    const corrupt = vi.fn<ReadFileFn>(() => "not json {");
    expect(readStarInviteState(STATE_PATH, corrupt)).toEqual({ dismissed: false });
  });

  it("writes the exact state shape after creating the parent dir", () => {
    const writeFile = vi.fn<WriteFileFn>();
    const mkdir = vi.fn<MkdirFn>();

    writeStarInviteState(STATE_PATH, { dismissed: true }, { writeFile, mkdir });

    expect(mkdir).toHaveBeenCalledWith(dirname(STATE_PATH));
    expect(writeFile).toHaveBeenCalledTimes(1);
    const [path, contents] = vi.mocked(writeFile).mock.calls[0];
    expect(path).toBe(STATE_PATH);
    expect(JSON.parse(contents)).toEqual({ dismissed: true });
  });

  it("swallows a failed write", () => {
    const mkdir = vi.fn<MkdirFn>(() => {
      throw new Error("read-only state dir");
    });
    expect(() => writeStarInviteState(STATE_PATH, { dismissed: true }, { mkdir })).not.toThrow();
  });
});

describe("StarInvite", () => {
  function makeInvite(overrides: Partial<ConstructorParameters<typeof StarInvite>[0]> = {}) {
    const readFile = vi.fn<(path: string) => string>(() => "");
    const writeFile = vi.fn<(path: string, contents: string) => void>();
    const mkdir = vi.fn<(dir: string) => void>();
    const invite = new StarInvite({
      cachePath: STATE_PATH,
      notice: NOTICE,
      now: () => NOW,
      random: () => 0,
      readFile,
      writeFile,
      mkdir,
      ...overrides,
    });
    return { invite, writeFile };
  }

  it("asks on an eligible launch and exposes the notice once", () => {
    const { invite, writeFile } = makeInvite();

    expect(invite.value).toEqual(NOTICE);
    expect(invite.value).toEqual(NOTICE);
    expect(writeFile).toHaveBeenCalledTimes(1);
    const contents = vi.mocked(writeFile).mock.calls[0]?.[1];
    expect(JSON.parse(contents)).toEqual({ dismissed: false, lastAskedAt: NOW });
  });

  it("stays silent when the draw misses", () => {
    const { invite, writeFile } = makeInvite({ random: () => 1 });

    expect(invite.value).toBeUndefined();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("stays silent offline without touching the file", () => {
    const { invite, writeFile } = makeInvite({ offline: true });

    expect(invite.value).toBeUndefined();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("honors a live settings gate without reading or writing state while disabled", () => {
    let enabled = false;
    const readFile = vi.fn<(path: string) => string>(() => "");
    const { invite, writeFile } = makeInvite({
      isEnabled: () => enabled,
      readFile,
    });

    expect(invite.value).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();

    enabled = true;
    expect(invite.value).toEqual(NOTICE);
    enabled = false;
    expect(invite.value).toBeUndefined();
  });

  it("persists a dismissal and hides the banner immediately", () => {
    const { invite, writeFile } = makeInvite();
    expect(invite.value).toEqual(NOTICE);

    invite.dismiss();

    expect(invite.value).toBeUndefined();
    const contents = vi.mocked(writeFile).mock.calls[1]?.[1];
    expect(JSON.parse(contents)).toEqual({ dismissed: true });
  });
});

function renderHome(facts: {
  readonly starNotice?: StarInviteNotice;
  readonly updateNotice?: string;
}): string[] {
  return new HomeSurfaceComponent({
    version: "0.4.0",
    profile: "personal",
    model: "choose model",
    skillCount: 0,
    hint: SESSION_HINTS[0],
    ...facts,
  }).render(80);
}

describe("HomeSurfaceComponent star notice row", () => {
  beforeEach(() => {
    initTheme("dark");
    setKeybindings(new KeybindingsManager());
  });

  it("renders the star banner as a dim centered line when the notice is set", () => {
    const lines = renderHome({ starNotice: NOTICE });

    expect(stripAnsi(lines.join("\n"))).toContain(NOTICE.text);
    const textLines = lines.map((line) => stripAnsi(line));
    const banner = textLines.find((line) => line.includes(NOTICE.text));
    expect(banner?.trim()).not.toBe("");
  });

  it("shows no banner without the notice", () => {
    const lines = renderHome({});

    expect(stripAnsi(lines.join("\n"))).not.toContain("star sypi");
  });

  it("keeps the notice block height stable when another notice arrives", () => {
    const starOnly = renderHome({ starNotice: NOTICE });
    const both = renderHome({ starNotice: NOTICE, updateNotice: "update available: v0.5.0" });

    expect(both).toHaveLength(starOnly.length);
    expect(stripAnsi(both.join("\n"))).toContain("update available");
  });

  it("routes dismiss and open keys only while the banner is set", () => {
    const onAction = vi.fn<(action: string) => void>();
    const withBanner = new HomeSurfaceComponent(
      {
        version: "0.4.0",
        profile: "personal",
        model: "choose model",
        skillCount: 0,
        hint: SESSION_HINTS[0],
        starNotice: NOTICE,
      },
      (action) => onAction(action),
    );
    const withoutBanner = new HomeSurfaceComponent({
      version: "0.4.0",
      profile: "personal",
      model: "choose model",
      skillCount: 0,
      hint: SESSION_HINTS[0],
    });

    withBanner.handleInput("d");
    withBanner.handleInput("s");
    withBanner.handleInput("x");
    withoutBanner.handleInput("d");

    expect(onAction).toHaveBeenCalledWith("dismissStar");
    expect(onAction).toHaveBeenCalledWith("openStar");
    expect(onAction).toHaveBeenCalledTimes(2);
  });
});
