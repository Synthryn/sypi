import { basename } from "node:path";
import type { ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { Feature } from "../feature.ts";
import { currentFile, findExecutable, launchOf } from "../panes/model.ts";
import { fill } from "../session-commands/model.ts";
import type { Spawn } from "./drivers.ts";
import { createMux, type Mux, type Route } from "./service.ts";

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

const refusal = (reason: string): ActionResult => ({ ok: false, reason });
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Terminal multiplexers (tmux, zellij, herdr, cmux, rex): the session's pane or tab carries the
 * session title and state, a shell or the whole workspace layout (agent, editor, git) opens as
 * native panes. Programs, jobs and agent views route through `multiplexers.*` in their own
 * features. Every part is a setting with auto, on and off.
 */
export function multiplexersFeature(deps: { readonly mux?: Mux } = {}): Feature {
  return {
    id: "multiplexers",
    install({ actions, client, app, config }) {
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

      // The title follows the session and its state; the name it replaced comes back when it stops.
      let restore: (() => Promise<void>) | undefined;
      let shown: string | undefined;
      let chain: Promise<unknown> = Promise.resolve();
      const sync = (): void => {
        const wanted =
          settings().titles === "off" || mux.route(settings().titles).kind !== "native"
            ? undefined
            : titleText(config.get(), client.get());
        if (wanted === shown) return;
        shown = wanted;
        const apply = async (): Promise<void> => {
          if (wanted === undefined) {
            await restore?.();
            restore = undefined;
            return;
          }
          const back = await mux.title(wanted);
          restore ??= back;
        };
        // a title is decoration: a failing call must not reach the agent
        chain = chain.then(apply).catch(() => undefined);
      };
      sync();
      const stops = [client.subscribe(sync), config.subscribe(sync)];
      return () => {
        for (const stop of stops) stop();
        for (const step of undo.toReversed()) step();
        const pending = restore;
        restore = undefined;
        if (pending !== undefined) void pending().catch(() => undefined);
      };
    },
  };
}
