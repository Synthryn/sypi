import { basename } from "node:path";
import { createElement } from "react";
import type { SytuiTerminalTitle } from "sytui";
import type { ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { Feature } from "../feature.ts";
import { currentFile, findExecutable, launchOf } from "../panes/model.ts";
import type { Spawn } from "./drivers.ts";
import { createMux, type Mux, type Route } from "./service.ts";
import { fill } from "../../text/template.ts";
import { TitleBridge } from "./title-bridge.tsx";

export const MUX_LAYOUT = "multiplexers.layout";
export const MUX_SHELL = "multiplexers.shell";

type Status = "running" | "waiting" | "idle";

/** What the active session is doing, as the title reports it. */
export function statusOf(state: ClientState): Status {
  const id = state.activeSessionId;
  const { approvals, runs } = state.entities;
  if (Object.values(approvals).some((a) => a.sessionId === id && a.status === "pending")) {
    return "waiting";
  }
  return Object.values(runs).some((run) => run.sessionId === id && run.status === "running")
    ? "running"
    : "idle";
}

/** The pane or tab title for the current state, from the settings' format and status words. */
export function titleText(config: SypiConfig, state: ClientState): string {
  const { titleFormat, statusRunning, statusWaiting, statusIdle } = config.environment.multiplexers;
  const status = statusOf(state);
  const words = { running: statusRunning, waiting: statusWaiting, idle: statusIdle }[status];
  const title = state.entities.sessions[state.activeSessionId ?? ""]?.title ?? "";
  return title === "" ? words : fill(titleFormat, { title, status: words }).trim();
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const SPIN_MS = 250;

const refusal = (reason: string): ActionResult => ({ ok: false, reason });
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Terminal multiplexers (tmux, zellij, herdr, cmux, rex): the session's pane or tab carries the
 * session title and state, a shell or the whole workspace layout (agent, editor, git) opens as
 * native panes. Programs, jobs and agent views route through `multiplexers.*` in their own
 * features. Every part is a setting with auto, on and off.
 */
export function multiplexersFeature(
  deps: { readonly mux?: Mux; readonly terminalTitle?: SytuiTerminalTitle } = {},
): Feature {
  return {
    id: "multiplexers",
    install({ actions, client, app, config, slots }) {
      const mux = deps.mux ?? createMux({ config });
      const settings = () => config.get().environment.multiplexers;
      const workspace = () => app.get().runtime?.workspace ?? process.cwd();
      // An explicit command still honours `off`, but `auto` is enough to run it.
      const native = (mode: "auto" | "on" | "off") => mux.route(mode === "off" ? "off" : "on");
      const spawnsFor = () => {
        const { layoutEditor, layoutGit } = settings();
        const { panes } = config.get();
        const kinds = [
          ...(layoutEditor ? (["nvim"] as const) : []),
          ...(layoutGit ? (["lazygit"] as const) : []),
        ];
        const wanted = kinds.map((kind) =>
          launchOf(panes, workspace(), kind, kind === "nvim" ? currentFile(client) : undefined),
        );
        return wanted.filter((spawn) => findExecutable(spawn.command, spawn.cwd));
      };
      const run = async (route: Route, open: () => Promise<void>) => {
        if (route.kind === "refused") return refusal(route.reason);
        if (route.kind === "embedded")
          return refusal(settings().unavailable.replace("{reason}", "native panes are off"));
        try {
          await open();
          return { ok: true } as const;
        } catch (error) {
          return refusal(message(error));
        }
      };
      const undo = [
        actions.provide({
          id: MUX_LAYOUT,
          title: "Workspace layout (agent, editor, git)",
          slash: ["workspace-layout"],
          run: () => {
            const spawns = spawnsFor();
            if (spawns.length === 0) return refusal("Neither the editor nor lazygit is installed.");
            return run(native(settings().panes), () => mux.stack(spawns));
          },
        }),
        actions.provide({
          id: MUX_SHELL,
          title: "Open a shell pane",
          slash: ["shell-pane"],
          run: () => {
            const command = settings().shellCommand || process.env["SHELL"] || "/bin/sh";
            const spawn: Spawn = { title: basename(command), command, args: [], cwd: workspace() };
            return run(native(settings().panes), async () => void (await mux.open(spawn)));
          },
        }),
      ];

      // The title follows the session and its state: on the multiplexer's pane when one takes it,
      // else on the terminal window when that is on. The name it replaced comes back when it stops.
      let terminal = deps.terminalTitle;
      let restore: (() => Promise<void>) | undefined;
      let shown: string | undefined;
      let frame = 0;
      let spin: ReturnType<typeof setInterval> | undefined;
      let chain: Promise<unknown> = Promise.resolve();
      const sync = (): void => {
        const cfg = config.get();
        const { titles, terminalTitle, titleSpinner } = cfg.environment.multiplexers;
        const state = client.get();
        const onMux = titles !== "off" && mux.route(titles).kind === "native";
        const set = onMux ? undefined : terminalTitle ? terminal : undefined;
        const spinning = set !== undefined && titleSpinner && statusOf(state) === "running";
        const animate = spinning && !cfg.progress.reduceMotion;
        if (animate && spin === undefined) {
          spin = setInterval(() => {
            frame = (frame + 1) % SPINNER.length;
            sync();
          }, SPIN_MS);
          spin.unref?.();
        } else if (!animate && spin !== undefined) {
          clearInterval(spin);
          spin = undefined;
        }
        const text =
          !onMux && set === undefined
            ? undefined
            : `${spinning ? `${SPINNER[animate ? frame : 0]} ` : ""}${titleText(cfg, state)}`;
        const key = text === undefined ? undefined : `${onMux ? "mux" : "terminal"}:${text}`;
        if (key === shown) return;
        const moved = shown?.split(":", 1)[0] !== key?.split(":", 1)[0];
        shown = key;
        const apply = async (): Promise<void> => {
          if (moved) {
            await restore?.();
            restore = undefined;
          }
          if (text === undefined) return;
          if (set === undefined) {
            const back = await mux.title(text);
            restore ??= back;
            return;
          }
          const receipt = await set(text);
          if (receipt.set) restore ??= async () => void (await set(null));
        };
        // a title is decoration: a failing call must not reach the agent
        chain = chain.then(apply).catch(() => undefined);
      };
      sync();
      const onTitle = (title: SytuiTerminalTitle | undefined): void => {
        terminal = deps.terminalTitle ?? title;
        sync();
      };
      const bridge = slots.register({
        slot: "stop",
        owner: "multiplexers",
        op: { kind: "add", placement: "before" },
        render: () => createElement(TitleBridge, { onTitle }),
      });
      const stops = [client.subscribe(sync), config.subscribe(sync)];
      return () => {
        for (const stop of stops) stop();
        if (spin !== undefined) clearInterval(spin);
        if (bridge.ok) bridge.registration.dispose();
        for (const step of undo.toReversed()) step();
        const pending = restore;
        restore = undefined;
        if (pending !== undefined) void pending().catch(() => undefined);
      };
    },
  };
}
