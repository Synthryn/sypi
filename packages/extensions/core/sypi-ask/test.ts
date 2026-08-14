import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheapQueryResult, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import {
  createHarness,
  type Harness,
  type ToolResultLike,
} from "../../../../packages/coding-agent/test/harness.ts";
import extension, {
  answersFrom,
  createState,
  handleKey,
  keyOf,
  renderAsk,
  validateAsk,
  type AskDetails,
  type AskQuestion,
  type AskStyle,
} from "./index.ts";
import { createBtwBoard, normalizeQuestion, registerBtw, unavailableMessage } from "./btw.ts";

const BTW_RECEIPT = {
  prefix: { algorithm: "sha256", digest: "0".repeat(64) },
  sideRequestId: "test-side-request",
  state: "uncached",
  cacheRead: 0,
  cacheWrite: 0,
  uncachedInput: 0,
} as const;

function btwAnswer(text: string): CheapQueryResult {
  return { status: "ok", text, receipt: BTW_RECEIPT };
}

// ── raw key sequences (legacy + kitty), spelled as escapes on purpose ────────

const ESC = "\u001b";
const DEL = "\u007f";
const UP = `${ESC}[A`;
const DOWN = `${ESC}[B`;
const LEFT = `${ESC}[D`;
const RIGHT = `${ESC}[C`;
// SS3 / application-cursor-key form (DECCKM).
const SS3_UP = `${ESC}OA`;
const SS3_DOWN = `${ESC}OB`;
const SS3_LEFT = `${ESC}OD`;
const SS3_RIGHT = `${ESC}OC`;
// Kitty "report event types" press form (flag 2): the `:1` event field the
// plain CSI form omits. This is what Pi actually delivers for an arrow press.
const KITTY_UP = `${ESC}[1;1:1A`;
const KITTY_DOWN = `${ESC}[1;1:1B`;
const SHIFT_TAB = `${ESC}[Z`;
const ENTER = "\r";
const SPACE = " ";

// ── fixtures ─────────────────────────────────────────────────────────────────

const AUTH = {
  question: "Which auth method should we use?",
  header: "Auth",
  multiSelect: false,
  options: [
    { label: "OAuth (Recommended)", description: "Standards-based, more setup" },
    { label: "API keys", description: "Simple, less secure" },
  ],
};

const DB = {
  question: "Which database should we use?",
  header: "Database",
  multiSelect: false,
  options: [
    { label: "SQLite", description: "Zero-ops, single file" },
    { label: "Postgres", description: "Full server, more power" },
  ],
};

const MULTI = {
  question: "Which platforms should we target?",
  header: "Platforms",
  multiSelect: true,
  options: [
    { label: "Alpha", description: "first" },
    { label: "Beta", description: "second" },
    { label: "Gamma", description: "third" },
  ],
};

const PREVIEW = {
  question: "Which config format should we use?",
  header: "Config",
  multiSelect: false,
  options: [
    { label: "JSON", description: "Strict syntax", preview: '{\n  "a": 1\n}' },
    { label: "TOML", description: "Supports comments", preview: "a = 1" },
  ],
};

const authSpec: AskQuestion = { ...AUTH, multiSelect: false };
const dbSpec: AskQuestion = { ...DB, multiSelect: false };
const multiSpec: AskQuestion = { ...MULTI, multiSelect: true };
const previewSpec: AskQuestion = { ...PREVIEW, multiSelect: false };

/** Plain style: identity color functions so assertions see raw text. */
const style: AskStyle = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

function pointerContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      pointerContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

// ── Local scripted `ctx.ui.custom`; the shared harness intentionally stubs it.

interface OverlayComponentLike {
  readonly pointerPolicy?: "full" | "none";
  render(width: number, context?: RenderContext): string[];
  handleInput?(data: string): void;
  invalidate(): void;
  dispose?(): void;
}

type OverlayFactory = (
  tui: { requestRender: () => void },
  theme: AskStyle,
  keybindings: undefined,
  done: (result: unknown) => void,
) => OverlayComponentLike | Promise<OverlayComponentLike>;

type ToolCardRenderer = {
  renderShell?: "self";
  renderCall?: (
    args: unknown,
    theme: unknown,
    context: { args: unknown; executionStarted: boolean; isPartial: boolean; state: unknown },
  ) => { render(width: number): string[] };
  renderResult?: (
    result: ToolResultLike,
    options: { expanded: boolean; isPartial: boolean },
    theme: unknown,
    context: { args: unknown; isError: boolean; state: unknown },
  ) => { render(width: number): string[] };
};

function askToolCard(h: Harness): Required<ToolCardRenderer> {
  const tool = h.tools.get("ask_user");
  if (tool === undefined) throw new Error("ask_user not registered");
  const renderer = tool as unknown as ToolCardRenderer;
  if (renderer.renderShell !== "self") throw new Error("ask_user does not self-render");
  if (renderer.renderCall === undefined || renderer.renderResult === undefined) {
    throw new Error("ask_user has incomplete tool-card renderers");
  }
  return renderer as Required<ToolCardRenderer>;
}

/** Build a tui-mode ctx whose `ui.custom` renders frames and feeds a key script. */
function overlayCtx(
  h: Harness,
  keys: readonly string[],
  frames: string[][],
  width: number,
  mountOptions: unknown[],
  drivePointer?: (component: OverlayComponentLike) => void,
): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  const baseUi = base["ui"] as Record<string, unknown>;
  const custom = async (factory: OverlayFactory, options?: unknown): Promise<unknown> => {
    mountOptions.push(options);
    return await new Promise((resolve, reject) => {
      let settled = false;
      void (async (): Promise<void> => {
        try {
          const component = await factory(
            { requestRender: () => {} },
            style,
            undefined,
            (result) => {
              settled = true;
              resolve(result);
            },
          );
          frames.push(component.render(width));
          if (drivePointer !== undefined) {
            drivePointer(component);
            frames.push(component.render(width));
            if (settled) {
              component.dispose?.();
              return;
            }
          }
          for (const key of keys) {
            component.handleInput?.(key);
            frames.push(component.render(width));
            if (settled) {
              component.dispose?.();
              return;
            }
          }
          component.dispose?.();
          if (!settled) reject(new Error("overlay never finished — key script incomplete"));
        } catch (error: unknown) {
          reject(error);
        }
      })();
    });
  };
  // Partial fake over the harness ctx: same single-cast seam the harness uses.
  // `ui.theme` is the live theme the centered mount reads for the prompt body
  // (the identity `style`, so assertions still see raw text).
  return {
    ...base,
    mode: "tui",
    hasUI: true,
    ui: { ...baseUi, custom, theme: style },
  } as unknown as ExtensionContext;
}

async function callAsk(
  h: Harness,
  params: unknown,
  keys: readonly string[],
  width = 90,
  drivePointer?: (component: OverlayComponentLike) => void,
): Promise<{ result: ToolResultLike; frames: string[][]; mountOptions: unknown[] }> {
  const tool = h.tools.get("ask_user");
  if (tool === undefined) throw new Error("ask_user not registered");
  const frames: string[][] = [];
  const mountOptions: unknown[] = [];
  const ctx = overlayCtx(h, keys, frames, width, mountOptions, drivePointer);
  const result = await tool.execute("t1", params, undefined, undefined, ctx);
  return { result, frames, mountOptions };
}

function details(result: ToolResultLike): AskDetails {
  return result.details as AskDetails;
}

// ── tests ────────────────────────────────────────────────────────────────────

describe("sypi-ask", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("registers exactly one tool: ask_user", () => {
    expect([...h.tools.keys()]).toEqual(["ask_user"]);
  });

  it("keeps package tabs and tool-card renderer parity", () => {
    const renderer = askToolCard(h);
    const state = {};
    const running = renderer
      .renderCall({}, style, {
        args: {},
        executionStarted: true,
        isPartial: true,
        state,
      })
      .render(80);
    expect(running.join("\n")).toContain("working");

    const result: ToolResultLike = { content: [{ type: "text", text: "saved answer" }] };
    const collapsed = renderer
      .renderResult(result, { expanded: false, isPartial: false }, style, {
        args: {},
        isError: false,
        state,
      })
      .render(80);
    expect(collapsed).toEqual([]);

    const expanded = renderer
      .renderResult(result, { expanded: true, isPartial: false }, style, {
        args: {},
        isError: false,
        state,
      })
      .render(80);
    expect(expanded.join("\n")).toContain("saved answer");
  });

  describe("keyOf", () => {
    it("parses legacy escape sequences", () => {
      expect(keyOf("\r")).toEqual({ kind: "enter" });
      expect(keyOf("\t")).toEqual({ kind: "tab" });
      expect(keyOf(SHIFT_TAB)).toEqual({ kind: "shiftTab" });
      expect(keyOf(UP)).toEqual({ kind: "up" });
      expect(keyOf(DOWN)).toEqual({ kind: "down" });
      expect(keyOf(SPACE)).toEqual({ kind: "space" });
      expect(keyOf(DEL)).toEqual({ kind: "backspace" });
      expect(keyOf(ESC)).toEqual({ kind: "escape" });
    });

    it("parses kitty CSI-u sequences", () => {
      expect(keyOf(`${ESC}[13u`)).toEqual({ kind: "enter" });
      expect(keyOf(`${ESC}[9u`)).toEqual({ kind: "tab" });
      expect(keyOf(`${ESC}[9;2u`)).toEqual({ kind: "shiftTab" });
      expect(keyOf(`${ESC}[27u`)).toEqual({ kind: "escape" });
      expect(keyOf(`${ESC}[32u`)).toEqual({ kind: "space" });
      expect(keyOf(`${ESC}[127u`)).toEqual({ kind: "backspace" });
      expect(keyOf(`${ESC}[120u`)).toEqual({ kind: "text", text: "x" });
      expect(keyOf(`${ESC}[1;2A`)).toEqual({ kind: "up" });
      expect(keyOf(`${ESC}[1;5B`)).toEqual({ kind: "down" });
    });

    it("parses left/right arrows the alphabet previously lacked", () => {
      expect(keyOf(LEFT)).toEqual({ kind: "left" });
      expect(keyOf(RIGHT)).toEqual({ kind: "right" });
      expect(keyOf(`${ESC}[1;3D`)).toEqual({ kind: "left" }); // with a modifier
      expect(keyOf(`${ESC}[1;3C`)).toEqual({ kind: "right" });
    });

    it("parses the kitty event-type arrow press form (the dead-arrow repro)", () => {
      // Pi runs the Kitty protocol with report-event-types on, so an unmodified
      // press carries a `:1` event field that the old `1;<mod>([AB])` regex dropped.
      expect(keyOf(KITTY_UP)).toEqual({ kind: "up" });
      expect(keyOf(KITTY_DOWN)).toEqual({ kind: "down" });
      expect(keyOf(`${ESC}[1;1:1C`)).toEqual({ kind: "right" });
      expect(keyOf(`${ESC}[1;1:1D`)).toEqual({ kind: "left" });
    });

    it("parses SS3 / application-cursor-key arrows", () => {
      expect(keyOf(SS3_UP)).toEqual({ kind: "up" });
      expect(keyOf(SS3_DOWN)).toEqual({ kind: "down" });
      expect(keyOf(SS3_LEFT)).toEqual({ kind: "left" });
      expect(keyOf(SS3_RIGHT)).toEqual({ kind: "right" });
    });

    it("treats printable input (including paste) as text and drops the rest", () => {
      expect(keyOf("x")).toEqual({ kind: "text", text: "x" });
      expect(keyOf("pasted words")).toEqual({ kind: "text", text: "pasted words" });
      expect(keyOf("😀")).toEqual({ kind: "text", text: "😀" });
      expect(keyOf(`${ESC}[5~`)).toBeUndefined();
      expect(keyOf("\u0001")).toBeUndefined();
      expect(keyOf(`text${DEL}tail`)).toBeUndefined();
      expect(keyOf("")).toBeUndefined();
    });
  });

  describe("validateAsk", () => {
    it("accepts a well-formed prompt", () => {
      expect(validateAsk([authSpec, multiSpec])).toBeUndefined();
    });

    it("rejects duplicate question texts", () => {
      expect(validateAsk([authSpec, authSpec])).toContain("duplicate question");
    });

    it("rejects duplicate option labels within a question", () => {
      const q: AskQuestion = {
        ...authSpec,
        options: [
          { label: "Same", description: "a" },
          { label: "Same", description: "b" },
        ],
      };
      expect(validateAsk([q])).toContain("duplicate option label");
    });

    it("rejects headers over 12 characters", () => {
      expect(validateAsk([{ ...authSpec, header: "ThirteenChars" }])).toContain(
        "over 12 characters",
      );
    });

    it("rejects an explicit Other option", () => {
      const q: AskQuestion = {
        ...authSpec,
        options: [
          { label: "OAuth", description: "a" },
          { label: "Other", description: "b" },
        ],
      };
      expect(validateAsk([q])).toContain("added automatically");
    });

    it("rejects previews on multiSelect questions", () => {
      const q: AskQuestion = { ...multiSpec, options: [...previewSpec.options] };
      expect(validateAsk([q])).toContain("single-select only");
    });

    it("accepts a recommended option in any position", () => {
      const q: AskQuestion = {
        ...authSpec,
        options: [
          { label: "API keys", description: "a" },
          { label: "OAuth", description: "b", recommended: true },
        ],
      };
      expect(validateAsk([q])).toBeUndefined();
    });

    it("rejects more than one recommended option", () => {
      const q: AskQuestion = {
        ...authSpec,
        options: [
          { label: "OAuth", description: "a", recommended: true },
          { label: "API keys", description: "b", recommended: true },
        ],
      };
      expect(validateAsk([q])).toContain("one option can be recommended");
    });

    it("fails the tool call before any UI when validation trips", async () => {
      const result = await h.callTool("ask_user", { questions: [AUTH, AUTH] });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("duplicate question");
    });
  });

  describe("overlay (tui mode)", () => {
    it("defers every option-row activation until pointer release", () => {
      const regions: RenderedRegion[] = [];
      renderAsk([AUTH], createState([AUTH]), 90, style, true, pointerContext(regions));

      const optionRegions = regions.filter((region) => region.id.startsWith("ask-option-"));
      expect(optionRegions).toHaveLength(AUTH.options.length + 1);
      expect(optionRegions.every((region) => region.activateOnRelease === true)).toBe(true);
    });

    it("answers a single-select question with arrows + return", async () => {
      const { result } = await callAsk(h, { questions: [AUTH] }, [DOWN, ENTER]);
      expect(result.isError ?? false).toBe(false);
      expect(details(result).via).toBe("overlay");
      expect(details(result).answers[AUTH.question]).toBe("API keys");
      expect(result.content[0]?.text).toContain("A: API keys");
    });

    it("gives option rows hover, clamped trackpad, and click parity", async () => {
      const { result } = await callAsk(h, { questions: [AUTH] }, [], 90, (component) => {
        const regions: RenderedRegion[] = [];
        component.render(90, pointerContext(regions));
        const first = regions.find((region) => region.id === "ask-option-0-0");
        const second = regions.find((region) => region.id === "ask-option-0-1");
        expect(component.pointerPolicy).toBe("full");
        expect(first).toBeDefined();
        expect(second).toBeDefined();
        expect(first?.row).toBeGreaterThan(1);

        first?.handlePointer({ kind: "hover", column: 0, row: 0 });
        first?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
        first?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
        expect(component.render(90).find((line) => line.includes(" "))).toContain("API keys");
        second?.handlePointer({ kind: "activate", column: 0, row: 0 });
      });
      expect(details(result).answers[AUTH.question]).toBe("API keys");
    });

    it("mounts as a centered floating overlay with a titled frame", async () => {
      const { frames, mountOptions } = await callAsk(h, { questions: [AUTH] }, [ENTER]);
      // A centered floating card over the transcript, not an anchored strip.
      const options = mountOptions[0] as {
        overlay?: boolean;
        overlayOptions?: { anchor?: string } | (() => { anchor?: string });
      };
      expect(options.overlay).toBe(true);
      const overlayOptions =
        typeof options.overlayOptions === "function"
          ? options.overlayOptions()
          : options.overlayOptions;
      expect(overlayOptions?.anchor).toBe("center");
      // The frame draws its own bottom rule (no trailing blank separator row).
      expect(frames[0]?.at(-1)).not.toBe("");
      // The framed card is titled.
      expect(frames[0]?.join("\n")).toContain("questions");
    });

    it("navigates with the kitty event-type arrow Pi actually sends", async () => {
      // The previously dead-on-arrival press form: down then return picks option 2.
      const { result } = await callAsk(h, { questions: [AUTH] }, [KITTY_DOWN, ENTER]);
      expect(result.isError ?? false).toBe(false);
      expect(details(result).answers[AUTH.question]).toBe("API keys");
    });

    it("←→ switch questions in the mounted board", async () => {
      // RIGHT jumps to Q2 (DB), DOWN parks its cursor on Postgres, LEFT returns to
      // Q1 (AUTH), DOWN parks its cursor on API keys. Two returns then commit each
      // question's parked cursor, a result only reachable if ←→ actually moved.
      // A final ENTER submits from the review tab all questions land on once answered.
      const { result } = await callAsk(h, { questions: [AUTH, DB] }, [
        RIGHT,
        DOWN,
        LEFT,
        DOWN,
        ENTER,
        ENTER,
        ENTER,
      ]);
      expect(details(result).answers[AUTH.question]).toBe("API keys");
      expect(details(result).answers[DB.question]).toBe("Postgres");
    });

    it("comma-joins multiSelect answers toggled with space", async () => {
      const { result } = await callAsk(h, { questions: [MULTI] }, [SPACE, DOWN, SPACE, ENTER]);
      expect(details(result).answers[MULTI.question]).toBe("Alpha, Beta");
    });

    it("takes free text through the auto-added Other row", async () => {
      const keys = [DOWN, DOWN, ENTER, "custom auth", ENTER];
      const { result } = await callAsk(h, { questions: [AUTH] }, keys);
      expect(details(result).answers[AUTH.question]).toBe("custom auth");
      expect(details(result).annotations[AUTH.question]?.notes).toBe("custom auth");
    });

    it("advances to the next unanswered question then submits from the review tab", async () => {
      // ENTER answers Q1, DOWN+ENTER answers Q2 (landing on Review), ENTER submits.
      const { result, frames } = await callAsk(h, { questions: [AUTH, DB] }, [
        ENTER,
        DOWN,
        ENTER,
        ENTER,
      ]);
      // After answering Q1 the overlay shows Q2.
      expect(frames[1]?.join("\n")).toContain(DB.question);
      // The legacy "(Recommended)" suffix is stripped from the returned label.
      expect(details(result).answers[AUTH.question]).toBe("OAuth");
      expect(details(result).answers[DB.question]).toBe("Postgres");
    });

    it("tab and shift+tab cycle through questions and the review tab", () => {
      // Two questions → three tabs (Q1, Q2, Review at index 2).
      const questions = [authSpec, dbSpec];
      const state = createState(questions);
      handleKey(questions, state, { kind: "tab" });
      expect(state.active).toBe(1);
      handleKey(questions, state, { kind: "shiftTab" });
      expect(state.active).toBe(0);
      handleKey(questions, state, { kind: "shiftTab" }); // wraps back to the review tab
      expect(state.active).toBe(2);
      expect(state.qs.every((qs) => !qs.answered)).toBe(true);
    });

    it("left/right arrows move between questions and the review tab (wrapping)", () => {
      const questions = [authSpec, dbSpec];
      const state = createState(questions);
      handleKey(questions, state, { kind: "right" });
      expect(state.active).toBe(1);
      handleKey(questions, state, { kind: "left" });
      expect(state.active).toBe(0);
      handleKey(questions, state, { kind: "left" }); // wraps to the review tab
      expect(state.active).toBe(2);
      expect(state.qs.every((qs) => !qs.answered)).toBe(true);
    });

    it("escape cancels and the tool reports an error result", async () => {
      const { result } = await callAsk(h, { questions: [AUTH] }, [ESC]);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("dismissed");
    });

    it("q cancels like escape while browsing, as every legend advertises", async () => {
      const { result } = await callAsk(h, { questions: [AUTH] }, ["q"]);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("dismissed");
    });

    it("q stays a literal character inside the Other editor", () => {
      const questions = [authSpec];
      const state = createState(questions);
      // "down" clamps at the synthetic "Other" row, so overshooting lands there.
      for (let i = 0; i <= authSpec.options.length; i += 1) {
        handleKey(questions, state, { kind: "down" });
      }
      handleKey(questions, state, { kind: "enter" });
      expect(state.editing).toBe(true);
      handleKey(questions, state, { kind: "text", text: "q" });
      expect(state.buffer).toBe("q");
    });

    it("renders header chips, descriptions, and key hints", async () => {
      const { frames } = await callAsk(h, { questions: [AUTH, DB] }, [ENTER, ENTER, ENTER]);
      const first = frames[0]?.join("\n") ?? "";
      // Core Tabs renders the chip strip (validity mark + header, `·`-joined).
      expect(first).toContain("Auth");
      expect(first).toContain("Database");
      expect(first).toContain(AUTH.question);
      expect(first).toContain("Simple, less secure");
      expect(first).toContain("Other…");
      // The key legend is drawn on the centered frame's bottom rule.
      expect(first).toContain("tab question");
    });

    it("renders single-select previews side-by-side and follows the cursor", async () => {
      const { frames } = await callAsk(h, { questions: [PREVIEW] }, [DOWN, ENTER], 100);
      const first = frames[0]?.join("\n") ?? "";
      expect(first).toContain('"a": 1');
      expect(first).toContain("┌─ JSON");
      // side-by-side: an option description row and a preview box row share one line
      expect(
        (frames[0] ?? []).some((line) => line.includes("Strict syntax") && line.includes("│")),
      ).toBe(true);
      const second = frames[1]?.join("\n") ?? "";
      expect(second).toContain("┌─ TOML");
      expect(second).toContain("a = 1");
    });

    it("stacks the preview below the options on narrow widths", () => {
      const state = createState([previewSpec]);
      const lines = renderAsk([previewSpec], state, 40, style);
      expect(lines.join("\n")).toContain('"a": 1');
      expect(lines.some((line) => line.includes("Strict syntax") && line.includes("│"))).toBe(
        false,
      );
    });

    it("multiSelect can combine options with an Other note", () => {
      const questions = [multiSpec];
      const state = createState(questions);
      handleKey(questions, state, { kind: "space" }); // toggle Alpha
      for (let i = 0; i < 3; i += 1) handleKey(questions, state, { kind: "down" });
      handleKey(questions, state, { kind: "enter" }); // open Other editor
      handleKey(questions, state, { kind: "text", text: "extra" });
      handleKey(questions, state, { kind: "enter" }); // commit Other
      const { answers, notes } = answersFrom(questions, state);
      expect(answers[MULTI.question]).toBe("Alpha, extra");
      expect(notes[MULTI.question]).toBe("extra");
    });

    it("renders a Recommended badge and strips the legacy label suffix", async () => {
      const { frames } = await callAsk(h, { questions: [AUTH] }, [ENTER]);
      const first = frames[0]?.join("\n") ?? "";
      // The badge is rendered text; the '(Recommended)' suffix is not label text.
      expect(first).toContain("Recommended");
      expect(first).not.toContain("OAuth (Recommended)");
      expect(first).toContain("OAuth");
    });

    it("honours an explicit recommended flag on any option (badge + headless pick)", async () => {
      const q = {
        question: "Which store should we use?",
        header: "Store",
        options: [
          { label: "Redis", description: "fast, volatile" },
          { label: "Postgres", description: "durable", recommended: true },
        ],
      };
      const { frames } = await callAsk(h, { questions: [q] }, [ENTER]);
      expect((frames[0]?.join("\n") ?? "").includes("Recommended")).toBe(true);
      h.hasUI = false;
      const headless = await h.callTool("ask_user", { questions: [q] });
      expect(details(headless).answers[q.question]).toBe("Postgres");
    });

    it("shows a review tab summarising answers, submitted with a final Return", async () => {
      const { result, frames } = await callAsk(h, { questions: [AUTH, DB] }, [
        ENTER,
        DOWN,
        ENTER,
        ENTER,
      ]);
      const review = frames.map((f) => f.join("\n")).find((f) => f.includes("Auth: OAuth"));
      expect(review).toBeDefined();
      expect(review).toContain("Database: Postgres");
      expect(details(result).answers[DB.question]).toBe("Postgres");
    });

    it("opens an inline Other editor showing the typed note before commit", async () => {
      // DOWN×2 parks on Other, ENTER opens the inline editor, text shows inline;
      // the first ESC closes the editor, the second cancels the prompt.
      const { frames } = await callAsk(h, { questions: [AUTH] }, [
        DOWN,
        DOWN,
        ENTER,
        "hi",
        ESC,
        ESC,
      ]);
      const editing = frames.map((f) => f.join("\n")).find((f) => f.includes("Other: hi"));
      expect(editing).toBeDefined();
    });

    it("echoes input annotations and metadata.source in the details", async () => {
      const params = {
        questions: [AUTH],
        annotations: [{ question: AUTH.question, notes: "model note", preview: "sketch" }],
        metadata: { source: "unit-test" },
      };
      const { result } = await callAsk(h, params, [ENTER]);
      expect(details(result).annotations[AUTH.question]).toEqual({
        notes: "model note",
        preview: "sketch",
      });
      expect(details(result).source).toBe("unit-test");
    });
  });

  describe("dialog fallback (hasUI, non-tui mode)", () => {
    beforeEach(() => {
      h.mode = "rpc";
    });

    it("answers single-select via ui.select", async () => {
      h.queueSelect("API keys — Simple, less secure");
      const result = await h.callTool("ask_user", { questions: [AUTH] });
      expect(details(result).via).toBe("dialogs");
      expect(details(result).answers[AUTH.question]).toBe("API keys");
    });

    it("answers multiSelect via toggle rounds and Done", async () => {
      h.queueSelect("[ ] Alpha — first");
      h.queueSelect("[ ] Beta — second");
      h.queueSelect(" Done");
      const result = await h.callTool("ask_user", { questions: [MULTI] });
      expect(details(result).answers[MULTI.question]).toBe("Alpha, Beta");
    });

    it("routes Other through ui.input", async () => {
      h.queueSelect("Other…");
      h.queueInput("something else");
      const result = await h.callTool("ask_user", { questions: [AUTH] });
      expect(details(result).answers[AUTH.question]).toBe("something else");
      expect(details(result).annotations[AUTH.question]?.notes).toBe("something else");
    });
  });

  describe("headless degrade (no UI)", () => {
    it("auto-selects each question's first option and says so", async () => {
      h.hasUI = false;
      const result = await h.callTool("ask_user", { questions: [AUTH, MULTI] });
      expect(result.isError ?? false).toBe(false);
      expect(details(result).via).toBe("headless-default");
      expect(details(result).answers[AUTH.question]).toBe("OAuth");
      expect(details(result).answers[MULTI.question]).toBe("Alpha");
      expect(result.content[0]?.text).toContain("auto-selected");
    });
  });
});
describe("sypi-ask /btw", () => {
  let btwHarness: Harness;

  beforeEach(() => {
    btwHarness = createHarness();
  });

  afterEach(() => {
    btwHarness.cleanup();
  });

  it("asks through the bounded host seam", async () => {
    const requests: Array<{ readonly prompt: string; readonly system?: string }> = [];
    await btwHarness.load((api) =>
      registerBtw(api, {
        query: async (request) => {
          requests.push(request);
          return btwAnswer("Use the narrowest type that describes the value.");
        },
      }),
    );

    await btwHarness.runCommand("btw", "  what type should this value use?  ");
    expect(requests[0]?.prompt).toBe("what type should this value use?");
    expect(requests[0]?.system).toContain("SyPi");
    expect(btwHarness.notifications[0]?.message).toContain("btw: Use the narrowest type");
    expect(btwHarness.sentMessages).toEqual([]);
    expect(btwHarness.statuses).toEqual(new Map());
  });
  it("opens the shared framed board for a bare command", async () => {
    const requests: string[] = [];
    await btwHarness.load((api) =>
      registerBtw(api, {
        query: async (request) => {
          requests.push(request.prompt);
          return btwAnswer("answer");
        },
      }),
    );
    btwHarness.queueCustom("where is the setting?");
    await btwHarness.runCommand("btw");
    expect(requests).toEqual(["where is the setting?"]);
    expect(btwHarness.boardFrames).toEqual([
      expect.objectContaining({
        title: "btw · anthropic/claude-test",
        legend: [],
      }),
    ]);
    expect(btwHarness.notifications.at(-1)?.message).toBe("btw: answer");
  });
  it("keeps the non-tui dialog fallback for a bare command", async () => {
    const requests: string[] = [];
    btwHarness.mode = "rpc";
    btwHarness.queueInput("where is the setting?");
    await btwHarness.load((api) =>
      registerBtw(api, {
        query: async (request) => {
          requests.push(request.prompt);
          return btwAnswer("answer");
        },
      }),
    );

    await btwHarness.runCommand("btw");

    expect(requests).toEqual(["where is the setting?"]);
    expect(btwHarness.boardFrames).toEqual([]);
    expect(btwHarness.notifications.at(-1)?.message).toBe("btw: answer");
  });
  it("keeps the headless remedy for a bare command", async () => {
    btwHarness.hasUI = false;
    await btwHarness.load((api) => registerBtw(api));

    await btwHarness.runCommand("btw");

    expect(btwHarness.notifications.at(-1)).toEqual({
      message: "btw: provide a question, for example /btw explain this error",
      level: "warning",
    });
  });
  it("keeps the board width-safe and gives pointer submit the same result as Enter", () => {
    const keyboardResults: Array<string | undefined> = [];
    const keyboardBoard = createBtwBoard(style, (question) => keyboardResults.push(question));
    keyboardBoard.handleInput("where is the setting?");
    keyboardBoard.handleInput("\r");
    expect(keyboardResults).toEqual(["where is the setting?"]);

    const pointerResults: Array<string | undefined> = [];
    const pointerBoard = createBtwBoard(style, (question) => pointerResults.push(question));
    pointerBoard.handleInput("where is the setting?");
    const regions: RenderedRegion[] = [];
    const wide = pointerBoard.render(80, pointerContext(regions));
    const narrow = pointerBoard.render(20);
    expect(wide.join("\n")).toContain("ask without changing the main conversation");
    expect(wide.join("\n")).not.toContain("side question");
    expect(wide.join("\n")).toContain("question");
    expect(wide.join("\n")).toContain("[ask]");
    expect(wide).toHaveLength(5);
    expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(regions.map((region) => region.id)).toEqual(["btw-question-input", "btw-submit"]);
    expect(regions[1]?.row).toBeGreaterThan(regions[0]?.row ?? 0);
    expect(pointerBoard.inputLayer.pointerPolicy).toBe("full");
    expect(pointerBoard.cancelClaim.isActive()).toBe(true);

    const submit = regions.find((region) => region.id === "btw-submit");
    submit?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(pointerResults).toEqual(["where is the setting?"]);
  });
  it("keeps focused cancellation idempotent", () => {
    const results: Array<string | undefined> = [];
    const board = createBtwBoard(style, (question) => results.push(question));
    board.handleInput("draft");
    board.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
    board.handleInput("\r");
    board.cancel();
    expect(results).toEqual([undefined]);
    expect(board.cancelClaim.isActive()).toBe(false);
  });
  it("reports unavailable results", async () => {
    await btwHarness.load((api) =>
      registerBtw(api, { query: async () => ({ status: "unavailable", reason: "budget" }) }),
    );
    await btwHarness.runCommand("btw", "question");
    expect(btwHarness.notifications.length).toBe(1);
  });
  it("keeps helper behavior deterministic", () => {
    expect(normalizeQuestion("  a question \n")).toBe("a question");
    expect(unavailableMessage("cancelled").level).toBe("info");
  });
});
