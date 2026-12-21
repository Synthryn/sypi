import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { capture, captureEnv, choose, Refusal } from "./capture.ts";
import { MODES, type Configuration, type Mode } from "./config.ts";
import { dimensions, discard, kilobytes, mimeOf, newPath, prune, SHOT, sizeOf } from "./files.ts";
import type { Host } from "./host.ts";
import { panelChildren, type Shot, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { attachable, forModel } from "./shrink.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;
const USAGE = "Use /shot [region|window|screen] [delay seconds]";
export type Taken =
  | { readonly status: "captured"; readonly shot: Shot }
  | { readonly status: "cancelled" };

interface Session extends View {
  notice: string;
  last: Shot | undefined;
  busy: boolean;
}

/** The /shot commands, the capture tool and the panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();
  /** Paths chosen for captures still waiting on the person. */
  private readonly reserved = new Set<string>();

  constructor(
    private readonly host: Host,
    private readonly directory: string,
    private readonly publisher: Publisher,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { notice: "", last: undefined, busy: false };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** One picture: waits the delay, runs the capture tool and measures what it made. */
  private async take(
    config: Configuration,
    mode: Mode,
    delaySeconds: number,
    budget: { remainingMs: number; signal?: AbortSignal | undefined },
  ): Promise<Taken> {
    if (!config.enabled) throw new Refusal("The screenshot plugin is turned off in its settings.");
    const timeoutMs = Math.min(
      config.timeoutSeconds * 1000,
      budget.remainingMs - delaySeconds * 1000 - MARGIN_MS,
    );
    if (timeoutMs < 1000) throw new Refusal("Not enough time left for that capture.");
    const file = newPath(this.directory, config.format, this.reserved);
    try {
      // Fail before waiting when nothing can take this kind of capture.
      choose(config, mode, captureEnv(config));
      if (delaySeconds > 0)
        await sleep(delaySeconds * 1000, undefined, { signal: budget.signal }).catch(() => {
          throw new Refusal("Cancelled.");
        });
      const result = await capture(config, mode, file, { timeoutMs, signal: budget.signal });
      if (result.status === "cancelled") return { status: "cancelled" };
      const size = dimensions(file);
      if (!size) throw new Refusal("The capture tool wrote something that is not a PNG or JPEG.");
      if (config.saveFolder !== "") {
        try {
          mkdirSync(config.saveFolder, { recursive: true, mode: 0o700 });
          copyFileSync(file, join(config.saveFolder, basename(file)));
        } catch (error) {
          throw new Refusal(`Could not copy the capture to ${config.saveFolder}: ${String(error)}`);
        }
      }
      const attach = await attachable(file, size, config, budget.signal);
      prune(this.directory, config.keepLast, file);
      return {
        status: "captured",
        shot: { path: file, mode, ...size, size: kilobytes(sizeOf(file)), attach },
      };
    } catch (error) {
      discard(this.directory, basename(file));
      if (error instanceof Refusal && error.message !== "Cancelled.")
        throw new Refusal(`${error.message} ${config.hostNote}`);
      throw error;
    } finally {
      this.reserved.delete(file);
    }
  }

  /** A capture for a session: one at a time, its result becomes the panel's picture or notice. */
  private async capture(
    session: Session,
    config: Configuration,
    mode: Mode,
    delaySeconds: number,
    budget: { remainingMs: number; signal?: AbortSignal | undefined },
  ): Promise<Taken> {
    if (session.busy) throw new Refusal("A capture is already waiting in this session.");
    session.busy = true;
    try {
      const taken = await this.take(config, mode, delaySeconds, budget);
      session.notice = taken.status === "captured" ? "" : "Cancelled, nothing was saved.";
      if (taken.status === "captured") session.last = taken.shot;
      return taken;
    } finally {
      session.busy = false;
    }
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    await this.publisher.panel(occurrenceId, scope, {
      title: config.title,
      children: panelChildren(session, config, this.publisher.imageDrawn),
      fallback: session.notice || (session.last ? session.last.path : config.idleText),
    });
  }

  /** The model's call: the picture goes to the person's panel; the model gets where it is saved, not the pixels. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const args = (input ?? {}) as { mode?: Mode; delaySeconds?: number };
    const mode = args.mode ?? config.mode;
    const session = this.session(scope);
    let taken: Taken;
    try {
      if (!config.modelTool)
        throw new Refusal(
          "The model may not capture the screen: modelTool is off in the plugin settings.",
        );
      taken = await this.capture(session, config, mode, args.delaySeconds ?? config.delaySeconds, {
        remainingMs,
        signal,
      });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { status: "refused", text: error.message.slice(0, 800), paths: [] };
    }
    await this.show(occurrenceId, scope, config).catch(() => undefined);
    if (taken.status === "cancelled")
      return {
        status: "cancelled",
        text: "The person cancelled the selection; nothing was saved.",
        paths: [],
      };
    const { shot } = taken;
    const shown = shot.attach?.path ?? shot.path;
    if (config.sendToModel === "ask") {
      const copy = await forModel(shot.path, shot, config, signal);
      const bytes = copy && readFileSync(copy.path);
      const mimeType = bytes && mimeOf(bytes);
      if (copy && bytes && mimeType)
        return {
          status: "captured",
          text: `Captured the ${mode} (${shot.width}x${shot.height}), saved to ${shown}; the picture you see is ${copy.width}x${copy.height}.`,
          paths: shot.attach ? [shot.attach.path] : [],
          // The shape an image read returns, so the picture reaches the model the same way.
          operation: "read-image",
          path: basename(copy.path),
          mimeType,
          data: bytes.toString("base64"),
        };
    }
    return {
      status: "captured",
      text: `Captured the ${mode} (${shot.width}x${shot.height}) and saved it to ${shown}. You cannot view it: the person sees it in a panel with an Attach button and it reaches you only when they attach it to a message.${shot.attach ? "" : " It is too large to attach, so the person must shrink it first."}`,
      paths: shot.attach ? [shot.attach.path] : [],
    };
  }

  /** `/shot [region|window|screen] [delay]` and the fixed-mode commands: capture, then the panel offers Attach. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    commandId: string,
    argument: unknown,
    remainingMs: number,
    signal?: AbortSignal,
  ) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 64)
    )
      throw new Error(USAGE);
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    let mode: Mode = MODES.find((m) => `shot-${m}` === commandId) ?? config.mode;
    let delay = config.delaySeconds;
    for (const word of typeof argument === "string"
      ? argument.trim().split(/\s+/u).filter(Boolean)
      : []) {
      const named = MODES.find((m) => m === word);
      if (named && commandId === "shot") mode = named;
      else if (/^\d{1,2}$/u.test(word) && Number(word) <= 30) delay = Number(word);
      else {
        session.notice = `${USAGE}.`;
        await this.show(occurrenceId, scope, config);
        return { status: "refused" };
      }
    }
    let status = "captured";
    // The capture waits for the person's pick: say so at once instead of showing nothing until it ends.
    if (!session.busy) {
      session.notice = "Waiting for the capture: pick on screen, Esc cancels.";
      await this.show(occurrenceId, scope, config);
    }
    try {
      status = (await this.capture(session, config, mode, delay, { remainingMs, signal })).status;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
      status = "refused";
    }
    await this.show(occurrenceId, scope, config);
    return { status };
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    session.notice = "That action is no longer available.";
    try {
      const mode = MODES.find((m) => m === rest);
      if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
      else if (verb === "shot" && mode) {
        session.notice = "";
        await this.capture(session, config, mode, config.delaySeconds, {
          remainingMs: params.remainingMs,
        });
      } else if (verb === "discard" && SHOT.test(rest)) {
        discard(this.directory, rest);
        if (session.last && session.last.path.endsWith(rest)) session.last = undefined;
        session.notice = "Discarded.";
      } else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
