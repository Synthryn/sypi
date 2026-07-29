/**
 * sypi-onboarding/flow — the four first-run screens, in the decided order:
 * the wordmark reveal, the freedom question beside the why-copy, the profile
 * choice with the optional-extras shelf nested inside it, and the telemetry
 * ask deliberately last. Escape anywhere skips the rest; skipping still
 * writes the first-run marker so the flow never nags.
 */
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem, SelectListLayoutOptions, SelectListTheme } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import type { Fg } from "../../core/card.ts";
import {
  activeProfile,
  listProfiles,
  motionSetting,
  readProfile,
  resolveProfile,
  setActiveProfile,
} from "../../core/profile.ts";
import { type MouseAwareComponent, mountBoard, selectListHitTest } from "../../core/tui/board.ts";
import { type TuiComponent, tuiComponent } from "../../core/tui/component.ts";
import { Intro } from "../../core/tui/intro.ts";
import { type MotionLevel, motionLevel } from "../../core/tui/motion.ts";
import { span } from "../../core/tui/span.ts";
import { wrapStyled } from "../../core/tui/wrap.ts";
import {
  appendInstalls,
  markOnboarded,
  recordPosture,
  recordTelemetryAnswer,
  shelfEntries,
} from "./state.ts";

const PICKER_MAX_VISIBLE = 8;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

/** The product wordmark the reveal assembles (core states no product name). */
const WORDMARK = "sypi";

export const INTRO_LEGEND = "any key continue · q/esc skip setup";
const PICK_LEGEND = "↑↓ move · enter choose · q/esc skip setup";
const SHELF_LEGEND = "↑↓ move · enter toggle · q/esc back";
const TELEMETRY_LEGEND = "↑↓ move · enter choose · q/esc decide later";

export interface IntroScreenSpec {
  readonly level: MotionLevel;
  readonly fg: Fg;
  readonly done: (result: "continue" | "skip") => void;
  readonly requestRender: () => void;
  readonly now?: () => number;
}

/**
 * Screen 1: the signature reveal. A key during the animation settles it, the
 * next key continues; esc skips the whole setup. The repaint timer stops the
 * moment the reveal lands, and always on dispose.
 */
export function introScreen(spec: IntroScreenSpec): TuiComponent {
  const intro = new Intro(
    { wordmark: WORDMARK, fg: spec.fg, level: spec.level },
    spec.now ?? Date.now,
  );
  intro.start();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = (): void => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const period = intro.periodMs;
  if (period > 0 && !intro.done) {
    timer = setInterval(() => {
      spec.requestRender();
      if (intro.done) stop();
    }, period);
  }
  return tuiComponent({
    build: intro.builder(),
    stateHash: () => intro.stateHash(),
    handleInput: (data) => {
      if (data === "\x1b" || data === "q") {
        stop();
        spec.done("skip");
        return;
      }
      if (!intro.done) {
        intro.skip();
        spec.requestRender();
        return;
      }
      stop();
      spec.done("continue");
    },
    dispose: stop,
  });
}

/**
 * A copy block over a picker — the shape of every question screen. The list
 * owns keys; the pointer reaches the same rows through `mouseTarget`, with
 * the copy block's rendered height subtracted from every hit-test.
 */
export function copyPick(
  copy: readonly string[],
  items: readonly SelectItem[],
  listTheme: SelectListTheme,
  fg: Fg,
  done: (value: string | undefined) => void,
  activeIndex = 0,
): MouseAwareComponent {
  const list = new SelectList([...items], PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => done(item.value);
  list.onCancel = (): void => done(undefined);
  let index = Math.max(0, activeIndex);
  list.onSelectionChange = (item): void => {
    const found = items.findIndex((candidate) => candidate.value === item.value);
    if (found >= 0) index = found;
  };
  let listTop = 0;
  return {
    render(width: number): string[] {
      const prose = copy.flatMap((line) =>
        line === "" ? [""] : wrapStyled(span("dim", line), width, fg),
      );
      const head = prose.length > 0 ? [...prose, ""] : [];
      listTop = head.length;
      return [...head, ...list.render(width)];
    },
    invalidate: (): void => list.invalidate(),
    handleInput: (data: string): void => list.handleInput(data),
    mouseTarget: {
      hitTest: (row): number | undefined =>
        row < listTop
          ? undefined
          : selectListHitTest(row - listTop, index, items.length, PICKER_MAX_VISIBLE),
      scrollBy: (delta): void => {
        index = Math.max(0, Math.min(index + delta, items.length - 1));
        list.setSelectedIndex(index);
      },
      hover: (at): void => {
        index = at;
        list.setSelectedIndex(at);
      },
      activate: (at): void => {
        const item = items[at];
        if (item !== undefined) done(item.value);
      },
    },
  };
}

// Placeholder copy — the owner writes the real product voice before release.
const WHY_COPY: readonly string[] = [
  "lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod " +
    "tempor incididunt ut labore et dolore magna aliqua",
  "",
  "how much freedom should the agent have? every answer here can change later",
];

const PROFILE_COPY: readonly string[] = [
  "profiles bundle the defaults - switch or edit anytime with /profile",
];

const SHELF_COPY: readonly string[] = [
  "everything here is optional and off by default - /ext installs more later",
];

const TELEMETRY_COPY: readonly string[] = [
  "never your code, paths, prompts or credentials - counts of commands and " +
    "tools, crash reports, and a random install id so one install's reports " +
    "group together",
];

export type FreedomChoice = "suggest" | "copilot" | "autopilot";

export function isFreedomChoice(value: string): value is FreedomChoice {
  return value === "suggest" || value === "copilot" || value === "autopilot";
}

/** Screen 2's rows: the three authority postures, most cautious first. */
export function postureItems(): SelectItem[] {
  return [
    { value: "suggest", label: "suggest", description: "approve each action before it runs" },
    { value: "copilot", label: "copilot", description: "edits in this project run, the rest asks" },
    {
      value: "autopilot",
      label: "autopilot",
      description: "known-safe actions run without asking",
    },
  ];
}

/** The screen-3 row that opens the shelf; no profile can carry this name. */
export const SHELF_ROW = "+extras";

/** How a profile row describes itself: its own stated purpose, or honesty. */
function describeProfile(name: string): string {
  const profile = readProfile(name);
  if (profile === undefined) return "(unreadable)";
  return profile.description !== undefined && profile.description !== ""
    ? profile.description
    : "(no details)";
}

/**
 * Screen 3's rows: every profile on disk plus the nested shelf row. An empty
 * profile list (seeding has not landed yet) still offers the active default,
 * so the screen never opens blank.
 */
export function profileRows(
  names: readonly string[],
  active: string,
  picked: number,
): SelectItem[] {
  const rows: SelectItem[] = names.map((name) => ({
    value: name,
    label: name === active ? `${name} *` : name,
    description: describeProfile(name),
  }));
  if (rows.length === 0) {
    rows.push({ value: active, label: `${active} *`, description: "the default profile" });
  }
  rows.push({
    value: SHELF_ROW,
    label: "optional extras",
    description: picked > 0 ? `${picked} picked to install` : "add optional extensions",
  });
  return rows;
}

/** Screen 4's rows: the one consent question the telemetry work depends on. */
export function telemetryItems(): SelectItem[] {
  return [
    { value: "granted", label: "yes", description: "share anonymous counts and crash reports" },
    { value: "denied", label: "no", description: "send nothing" },
  ];
}

/** The shelf as toggle rows: enter flips one entry, esc keeps the set and returns. */
export function shelfRows(
  entries: readonly { name: string; summary: string; source: string }[],
  picked: ReadonlySet<string>,
): SelectItem[] {
  return entries.map((entry) => ({
    value: entry.source,
    label: `${picked.has(entry.source) ? "install" : "skip"}  ${entry.name}`,
    description: entry.summary,
  }));
}

type Ctx = Pick<ExtensionContext, "ui" | "cwd">;

/** Reopen the shelf until esc; every selection toggles the pick set in place. */
async function runShelf(ctx: Ctx, picked: Set<string>): Promise<void> {
  const entries = shelfEntries();
  if (entries.length === 0) {
    ctx.ui.notify("welcome: no optional extensions listed - install later with /ext", "info");
    return;
  }
  let index = 0;
  for (;;) {
    const items = shelfRows(entries, picked);
    const chosen = await mountBoard<string | undefined>(
      ctx,
      (done, host) => copyPick(SHELF_COPY, items, getSelectListTheme(), host.fg, done, index),
      {
        height: "centered",
        title: "optional extras",
        legend: () => [SHELF_LEGEND],
        tapSelect: true,
      },
    );
    if (chosen === undefined) return;
    index = Math.max(
      0,
      items.findIndex((item) => item.value === chosen),
    );
    if (picked.has(chosen)) picked.delete(chosen);
    else picked.add(chosen);
  }
}

export interface OnboardingSeams {
  readonly now?: () => number;
}

export type OnboardingOutcome = "completed" | "skipped";

/**
 * Drive the whole flow. Skipping commits nothing beyond the first-run marker;
 * finishing applies each answer and closes with the one receipt that teaches
 * the palette. Telemetry's esc records no answer, so that ask stays owed.
 */
export async function runOnboarding(
  ctx: Ctx,
  seams: OnboardingSeams = {},
): Promise<OnboardingOutcome> {
  const now = seams.now ?? ((): number => Date.now());
  const skip = (): OnboardingOutcome => {
    markOnboarded(now());
    ctx.ui.notify("welcome: setup skipped - defaults apply, adjust anytime with /profile", "info");
    return "skipped";
  };

  const level = motionLevel(motionSetting(resolveProfile(ctx.cwd)));
  const opening = await mountBoard<"continue" | "skip" | undefined>(
    ctx,
    (done, host) =>
      introScreen({ level, fg: host.fg, done, requestRender: host.requestRender, now }),
    { height: "centered", title: "", legend: () => [INTRO_LEGEND] },
  );
  if (opening !== "continue") return skip();

  const posture = await mountBoard<string | undefined>(
    ctx,
    (done, host) => copyPick(WHY_COPY, postureItems(), getSelectListTheme(), host.fg, done),
    { height: "centered", title: "why sypi", legend: () => [PICK_LEGEND], tapSelect: true },
  );
  if (posture === undefined || !isFreedomChoice(posture)) return skip();

  const picked = new Set<string>();
  let profile: string | undefined;
  for (;;) {
    const rows = profileRows(listProfiles(), activeProfile(ctx.cwd), picked.size);
    const chosen = await mountBoard<string | undefined>(
      ctx,
      (done, host) => copyPick(PROFILE_COPY, rows, getSelectListTheme(), host.fg, done),
      {
        height: "centered",
        title: "starting profile",
        legend: () => [PICK_LEGEND],
        tapSelect: true,
      },
    );
    if (chosen === undefined) return skip();
    if (chosen === SHELF_ROW) {
      await runShelf(ctx, picked);
      continue;
    }
    profile = chosen;
    break;
  }

  const telemetry = await mountBoard<string | undefined>(
    ctx,
    (done, host) => copyPick(TELEMETRY_COPY, telemetryItems(), getSelectListTheme(), host.fg, done),
    {
      height: "centered",
      title: "share diagnostics",
      legend: () => [TELEMETRY_LEGEND],
      tapSelect: true,
    },
  );

  if (!recordPosture(profile, posture)) {
    ctx.ui.notify("welcome: cannot save the freedom choice - set it later in /profile", "warning");
  }
  if (profile !== activeProfile(ctx.cwd)) {
    try {
      setActiveProfile(profile);
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
    }
  }
  if (picked.size > 0) {
    const outcome = appendInstalls([...picked]);
    if (outcome === "unreadable") {
      ctx.ui.notify(
        "welcome: cannot edit the install list - fix settings.json, then use /ext",
        "warning",
      );
    } else {
      ctx.ui.notify(
        `welcome: added ${picked.size} optional extras - they load on the next start`,
        "info",
      );
    }
  }
  if (telemetry === "granted" || telemetry === "denied") recordTelemetryAnswer(telemetry, now());
  markOnboarded(now());
  ctx.ui.notify("welcome: setup complete - type / to see every command", "info");
  return "completed";
}
