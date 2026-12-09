import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Configuration } from "./config.ts";
import {
  captureArgv,
  inputScript,
  LIST_SCRIPT,
  looksDenied,
  OSASCRIPT,
  parseList,
  parseTree,
  PBCOPY,
  PBPASTE,
  permissionMessage,
  permissionProblem,
  renderList,
  renderTree,
  SIPS,
  treeScript,
  type Action,
  type Target,
} from "./macos.ts";
import type { Outcome, Run } from "./run.ts";

/** A refusal or an explained failure; it reaches the model as a result, not a crash. */
export class Refusal extends Error {}

export interface Answer {
  readonly status: "done" | "refused" | "cancelled" | "failed";
  readonly text: string;
  readonly operation?: "read-image";
  readonly path?: string;
  readonly mimeType?: "image/jpeg";
  readonly data?: string;
}

export interface ReadInput {
  readonly action?: unknown;
  readonly display?: unknown;
  readonly windowId?: unknown;
  readonly x?: unknown;
  readonly y?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly app?: unknown;
}

/** One reply is one host frame of at most 64 KiB, and the picture's base64 shares it. */
const IMAGE_BYTES = 40_000;
const MAX_TEXT = 16_000;
const int = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;

/** Everything the plugin does on the machine, behind an injected `run` so tests never touch the real desktop. */
export class Computer {
  constructor(
    private readonly run: Run,
    private readonly directory: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  private unsupported(): Answer | undefined {
    return this.platform === "darwin"
      ? undefined
      : {
          status: "refused",
          text: `Computer use is only supported on macOS; this machine is ${this.platform}.`,
        };
  }

  private async script(
    source: string,
    config: Configuration,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    const out = await this.run([OSASCRIPT, "-l", "JavaScript", "-e", source], {
      timeoutMs: config.timeoutSeconds * 1000,
      signal,
    });
    const problem = permissionProblem(out.stderr);
    if (!out.aborted && out.code !== 0 && problem) throw new Refusal(permissionMessage(problem));
    return out;
  }

  /** The tool for looking: windows, screenshots, the accessibility tree, the clipboard. */
  async read(input: ReadInput, config: Configuration, signal?: AbortSignal): Promise<Answer> {
    const no = this.unsupported();
    if (no) return no;
    try {
      const action = input.action;
      if (action === "clipboard_read") {
        if (!config.allowClipboardRead)
          throw new Refusal(
            "The clipboard may not be read: allowClipboardRead is off in the plugin settings.",
          );
        return await this.clipboard(config, signal);
      }
      if (!config.allowRead)
        throw new Refusal("Looking at the screen is off: allowRead is off in the plugin settings.");
      if (action === "list") return await this.list(config, signal);
      if (action === "screenshot") return await this.screenshot(input, config, signal);
      if (action === "accessibility_tree") return await this.tree(input, config, signal);
      throw new Refusal("action must be list, screenshot, accessibility_tree or clipboard_read.");
    } catch (error) {
      return this.answerFor(error, signal);
    }
  }

  private answerFor(error: unknown, signal?: AbortSignal): Answer {
    if (signal?.aborted) return { status: "cancelled", text: "Stopped: the person cancelled." };
    if (error instanceof Refusal)
      return { status: "refused", text: error.message.slice(0, MAX_TEXT) };
    return {
      status: "failed",
      text: String(error instanceof Error ? error.message : error).slice(0, 800),
    };
  }

  private async windows(config: Configuration, signal?: AbortSignal) {
    const out = await this.script(LIST_SCRIPT, config, signal);
    if (out.aborted) throw new Refusal("Stopped.");
    if (out.code !== 0)
      throw new Error(`The window list failed: ${out.stderr.trim().slice(0, 300)}`);
    return parseList(out.stdout);
  }

  private async list(config: Configuration, signal?: AbortSignal): Promise<Answer> {
    return {
      status: "done",
      text: renderList(await this.windows(config, signal)).slice(0, MAX_TEXT),
    };
  }

  private async tree(
    input: ReadInput,
    config: Configuration,
    signal?: AbortSignal,
  ): Promise<Answer> {
    const app =
      typeof input.app === "string" && input.app !== "" ? input.app.slice(0, 120) : undefined;
    const out = await this.script(
      treeScript(app, config.treeDepth, config.treeNodes),
      config,
      signal,
    );
    if (out.aborted) return { status: "cancelled", text: "Stopped: the person cancelled." };
    if (out.code !== 0) {
      if (/NO_APP/u.test(out.stderr))
        throw new Refusal(`No running app named "${app ?? "(front)"}".`);
      throw new Error(`The accessibility tree failed: ${out.stderr.trim().slice(0, 300)}`);
    }
    const { text, truncated } = renderTree(parseTree(out.stdout), {
      depth: config.treeDepth,
      nodes: config.treeNodes,
      chars: Math.min(config.treeChars, MAX_TEXT - 200),
    });
    return {
      status: "done",
      text: `${truncated ? "Partial tree. " : ""}Coordinates are screen points.\n${text}`,
    };
  }

  private async clipboard(config: Configuration, signal?: AbortSignal): Promise<Answer> {
    const out = await this.run([PBPASTE], { timeoutMs: config.timeoutSeconds * 1000, signal });
    if (out.aborted) return { status: "cancelled", text: "Stopped: the person cancelled." };
    if (out.code !== 0)
      throw new Error(`Reading the clipboard failed: ${out.stderr.trim().slice(0, 300)}`);
    const cut = out.stdout.length > config.clipboardChars;
    return {
      status: "done",
      text:
        out.stdout === ""
          ? "The clipboard has no text."
          : `${out.stdout.slice(0, config.clipboardChars)}${cut ? `\n[cut at ${config.clipboardChars} characters]` : ""}`,
    };
  }

  private async screenshot(
    input: ReadInput,
    config: Configuration,
    signal?: AbortSignal,
  ): Promise<Answer> {
    const target = this.targetOf(input);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const raw = join(this.directory, `shot-${stamp}.png`);
    const small = join(this.directory, `shot-${stamp}.jpg`);
    try {
      const timeoutMs = config.timeoutSeconds * 1000;
      const taken = await this.run(captureArgv(target, raw, false), { timeoutMs, signal });
      if (taken.aborted) return { status: "cancelled", text: "Stopped: the person cancelled." };
      const problem = permissionProblem(taken.stderr);
      if (taken.code !== 0 || problem)
        throw new Refusal(
          problem
            ? permissionMessage(problem)
            : `screencapture failed: ${(taken.stderr.trim() || `exit ${String(taken.code)}`).slice(0, 300)}`,
        );
      const side = await this.shrink(raw, small, config, signal);
      const bytes = readFileSync(small);
      const note = await this.deniedNote(config, signal);
      return {
        status: "done",
        text: `Screenshot of ${describe(target)}; the picture is ${side.width}x${side.height} pixels. Screen coordinates for input are points; ${targetScale(target, side)}${note}`,
        operation: "read-image",
        path: `shot-${stamp}.jpg`,
        mimeType: "image/jpeg",
        data: bytes.toString("base64"),
      };
    } finally {
      rmSync(raw, { force: true });
      rmSync(small, { force: true });
    }
  }

  /** A permission hint from the window list; the capture itself cannot tell. Best effort: no list, no note. */
  private async deniedNote(config: Configuration, signal?: AbortSignal): Promise<string> {
    try {
      const { windows } = await this.windows(config, signal);
      return looksDenied(windows)
        ? `\nWarning: the picture may show only the wallpaper. ${permissionMessage("screen")}`
        : "";
    } catch {
      return "";
    }
  }

  private targetOf(input: ReadInput): Target {
    const [x, y, width, height] = [input.x, input.y, input.width, input.height].map(int);
    if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
      if (width < 1 || height < 1 || width > 20_000 || height > 20_000)
        throw new Refusal("The region must be 1 to 20000 points wide and high.");
      return { kind: "region", x, y, width, height };
    }
    const windowId = int(input.windowId);
    if (windowId !== undefined) return { kind: "window", windowId };
    const display = int(input.display) ?? 1;
    if (display < 1 || display > 16)
      throw new Refusal("display is 1 for the main display, up to 16.");
    return { kind: "display", display };
  }

  /** Makes the JPEG at `to` under the reply limit, trying smaller sizes with the machine's sips. */
  private async shrink(from: string, to: string, config: Configuration, signal?: AbortSignal) {
    let side = config.imageMaxPixels;
    for (let quality = 70; ; quality -= 15, side = Math.round(side * 0.75)) {
      const made = await this.run(
        [
          SIPS,
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          String(Math.max(quality, 25)),
          "-Z",
          String(side),
          from,
          "--out",
          to,
        ],
        { timeoutMs: config.timeoutSeconds * 1000, signal },
      );
      if (made.aborted) throw new Refusal("Stopped.");
      if (made.code !== 0) throw new Error(`sips failed: ${made.stderr.trim().slice(0, 200)}`);
      if (statSync(to).size <= IMAGE_BYTES) return pixelsOf(to);
      if (side < 120) throw new Error("The picture could not be made small enough to return.");
    }
  }

  // ---- control ---------------------------------------------------------------------------------

  /**
   * The tool for acting: a queue of actions run one after another. `status` is called before each action
   * with its description (the visible indicator); the abort signal is the hard stop: it kills the running
   * program and drops what is left in the queue.
   */
  async control(
    input: { readonly actions?: unknown },
    config: Configuration,
    signal?: AbortSignal,
    status: (text: string | undefined) => Promise<void> = async () => undefined,
  ): Promise<Answer> {
    const no = this.unsupported();
    if (no) return no;
    // The grant: input and clipboard writes need it, and a refused call changes nothing.
    if (!config.allowControl)
      return {
        status: "refused",
        text: "Controlling the computer is off: allowControl is off in the plugin settings, and the tool call needs approval (computer.control in tools.approval).",
      };
    let actions: Action[];
    try {
      actions = this.validate(input.actions, config);
    } catch (error) {
      return this.answerFor(error);
    }
    const lines: string[] = [];
    try {
      for (const [at, action] of actions.entries()) {
        if (signal?.aborted)
          return {
            status: "cancelled",
            text: `Stopped by the person: ${at} of ${actions.length} done, ${actions.length - at} dropped.\n${lines.join("\n")}`,
          };
        await status(`${describeAction(action)} (${at + 1}/${actions.length})`).catch(
          () => undefined,
        );
        await this.perform(action, config, signal);
        if (signal?.aborted)
          return {
            status: "cancelled",
            text: `Stopped by the person during action ${at + 1} of ${actions.length}; the rest was dropped.\n${lines.join("\n")}`,
          };
        lines.push(`${at + 1}. ${describeAction(action)}: done`);
        if (config.pauseMs > 0 && at < actions.length - 1)
          await sleep(config.pauseMs, undefined, { signal }).catch(() => undefined);
      }
      return { status: "done", text: lines.join("\n") };
    } catch (error) {
      const answer = this.answerFor(error, signal);
      return { ...answer, text: `${answer.text}\n${lines.join("\n")}`.trim().slice(0, MAX_TEXT) };
    } finally {
      await status(undefined).catch(() => undefined);
    }
  }

  private validate(value: unknown, config: Configuration): Action[] {
    if (!Array.isArray(value) || value.length === 0)
      throw new Refusal("actions must be a non-empty list.");
    if (value.length > config.maxActions)
      throw new Refusal(`At most ${config.maxActions} actions per call (maxActions).`);
    return value.map((raw: unknown, at) => {
      const a = (raw ?? {}) as Record<string, unknown>;
      const bad = (why: string) => new Refusal(`Action ${at + 1}: ${why}`);
      const point = (x: unknown, y: unknown) => {
        const px = int(x);
        const py = int(y);
        if (
          px === undefined ||
          py === undefined ||
          px < -20_000 ||
          py < -20_000 ||
          px > 20_000 ||
          py > 20_000
        )
          throw bad("x and y must be whole screen points.");
        return [px, py] as const;
      };
      switch (a["type"]) {
        case "click":
        case "double_click":
        case "right_click": {
          const [x, y] = point(a["x"], a["y"]);
          return { type: a["type"], x, y };
        }
        case "drag": {
          const [x, y] = point(a["x"], a["y"]);
          const [toX, toY] = point(a["toX"], a["toY"]);
          return { type: "drag", x, y, toX, toY };
        }
        case "scroll": {
          const deltaX = int(a["deltaX"]) ?? 0;
          const deltaY = int(a["deltaY"]) ?? 0;
          if (Math.abs(deltaX) > 100 || Math.abs(deltaY) > 100 || (deltaX === 0 && deltaY === 0))
            throw bad("scroll needs deltaX or deltaY in lines, up to 100 either way.");
          if (a["x"] === undefined && a["y"] === undefined)
            return { type: "scroll", deltaX, deltaY };
          const [x, y] = point(a["x"], a["y"]);
          return { type: "scroll", x, y, deltaX, deltaY };
        }
        case "type":
        case "clipboard_write": {
          const text = a["text"];
          if (typeof text !== "string" || text === "" || text.length > config.maxTextChars)
            throw bad(`text must be 1 to ${config.maxTextChars} characters (maxTextChars).`);
          return { type: a["type"], text };
        }
        case "key": {
          const keys = a["keys"];
          if (typeof keys !== "string" || keys.length > 60)
            throw bad("keys must be a combo such as cmd+c or return.");
          try {
            inputScript({ type: "key", keys });
          } catch (error) {
            throw bad((error as Error).message);
          }
          return { type: "key", keys };
        }
        case "wait": {
          const ms = int(a["ms"]);
          if (ms === undefined || ms < 0 || ms > 5000) throw bad("ms must be 0 to 5000.");
          return { type: "wait", ms };
        }
        default:
          throw bad(
            "type must be click, double_click, right_click, drag, scroll, type, key, clipboard_write or wait.",
          );
      }
    });
  }

  private async perform(
    action: Action,
    config: Configuration,
    signal?: AbortSignal,
  ): Promise<void> {
    if (action.type === "wait") {
      await sleep(action.ms, undefined, { signal }).catch(() => undefined);
      return;
    }
    const timeoutMs = config.timeoutSeconds * 1000;
    if (action.type === "clipboard_write") {
      const out = await this.run([PBCOPY], { timeoutMs, signal, input: action.text });
      if (!out.aborted && out.code !== 0)
        throw new Error(`Writing the clipboard failed: ${out.stderr.trim().slice(0, 300)}`);
      return;
    }
    const source = inputScript(action);
    if (source === undefined) return;
    const out = await this.script(source, config, signal);
    if (!out.aborted && out.code !== 0)
      throw new Error(`${describeAction(action)} failed: ${out.stderr.trim().slice(0, 300)}`);
  }
}

export function describeAction(action: Action): string {
  switch (action.type) {
    case "click":
    case "double_click":
    case "right_click":
      return `${action.type.replace("_", "-")} at ${action.x},${action.y}`;
    case "drag":
      return `drag ${action.x},${action.y} to ${action.toX},${action.toY}`;
    case "scroll":
      return `scroll ${action.deltaX},${action.deltaY}`;
    case "type":
      return `type ${action.text.length} characters`;
    case "key":
      return `press ${action.keys}`;
    case "clipboard_write":
      return `write ${action.text.length} characters to the clipboard`;
    case "wait":
      return `wait ${action.ms} ms`;
  }
}

function describe(target: Target): string {
  return target.kind === "display"
    ? `display ${target.display}`
    : target.kind === "window"
      ? `window ${target.windowId}`
      : `region ${target.width}x${target.height} at ${target.x},${target.y}`;
}

function targetScale(target: Target, side: { width: number; height: number }): string {
  return target.kind === "region"
    ? `the picture covers ${target.width}x${target.height} points starting at ${target.x},${target.y}; scale offsets by ${(target.width / side.width).toFixed(2)} points per pixel.`
    : "the list action gives each display's and window's size in points; scale picture pixels by points divided by picture size.";
}

function pixelsOf(path: string): { width: number; height: number } {
  const b = readFileSync(path);
  for (let at = 2; at + 9 < b.length; at += 2 + b.readUInt16BE(at + 2)) {
    const marker = b[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) };
  }
  throw new Error("The resized picture is not a JPEG.");
}
