import { execFile } from "node:child_process";
import { detectEnvironment } from "sytui";
import type { MultiplexerMode, MultiplexersConfig } from "../../config/domains/multiplexers.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { Store } from "../../state/create-store.ts";
import { findExecutable } from "../panes/model.ts";
import {
  DRIVERS,
  MUX_IDS,
  type Driver,
  type Env,
  type MuxId,
  type Restore,
  type Run,
  type Spawn,
  type Where,
} from "./drivers.ts";

const TIMEOUT_MS = 10_000;

/** The default runner: the multiplexer's command with the given environment, stdout back. */
export function runner(env: () => Env): Run {
  // lib target lacks Promise.withResolvers
  return (file, args) =>
    new Promise((resolve, reject) => {
      execFile(
        file,
        [...args],
        { env: { ...env() }, timeout: TIMEOUT_MS, maxBuffer: 1 << 20 },
        (error, stdout, stderr) => {
          if (error === null) resolve(stdout);
          else reject(new Error(stderr.trim() || error.message));
        },
      );
    });
}

/** What a feature does with one request: open natively, use the built-in way, or tell the person why not. */
export type Route =
  | { readonly kind: "native"; readonly id: MuxId }
  | { readonly kind: "embedded" }
  | { readonly kind: "refused"; readonly reason: string };

export interface Mux {
  /** The multiplexer SyPi runs inside whose command is installed. */
  active(): Driver | undefined;
  route(mode: MultiplexerMode): Route;
  /** Opens `spawn` as a pane or tab; resolves the new pane's handle. */
  open(spawn: Spawn, from?: string, place?: Where["place"]): Promise<string>;
  /** Opens several programs as one arrangement: the first beside this pane, each next one below the previous. */
  stack(spawns: readonly Spawn[]): Promise<void>;
  /** Sets the pane or tab title; resolves how to put it back. */
  title(text: string): Promise<Restore>;
  notify(title: string, body: string): Promise<boolean>;
  settings(): MultiplexersConfig;
}

export interface MuxDeps {
  readonly config: Store<SypiConfig>;
  readonly env?: () => Env;
  readonly run?: Run;
  readonly exists?: (command: string, env: Env) => boolean;
}

export function createMux(deps: MuxDeps): Mux {
  const env = deps.env ?? (() => process.env);
  const run = deps.run ?? runner(env);
  const exists =
    deps.exists ?? ((command, vars) => findExecutable(command, process.cwd(), vars["PATH"]));
  const settings = (): MultiplexersConfig => deps.config.get().environment.multiplexers;

  const inside = (): MuxId | undefined => {
    const found = detectEnvironment({ environment: env() }).multiplexer.value;
    return MUX_IDS.find((id) => id === found);
  };
  const missing = (): string => {
    const id = inside();
    if (id === undefined) return "SyPi is not running inside tmux, zellij, herdr, cmux or rex.";
    return `${DRIVERS[id].binary(env())} is not installed or not on PATH.`;
  };
  const active = (): Driver | undefined => {
    const id = inside();
    const driver = id === undefined ? undefined : DRIVERS[id];
    return driver !== undefined && exists(driver.binary(env()), env()) ? driver : undefined;
  };
  const ctxOf = (driver: Driver) => ({ run, env: env(), bin: driver.binary(env()) });
  const need = (): Driver => {
    const driver = active();
    if (driver === undefined) throw new Error(missing());
    return driver;
  };
  const where = (place?: Where["place"]): Where => {
    const s = settings();
    return {
      place: place ?? s.placement,
      direction: s.direction,
      percent: s.splitPercent,
      focus: s.focusNew,
    };
  };

  return {
    active,
    settings,
    route(mode) {
      if (mode === "off") return { kind: "embedded" };
      if (active() !== undefined) return { kind: "native", id: need().id };
      return mode === "auto" ? { kind: "embedded" } : { kind: "refused", reason: missing() };
    },
    open(spawn, from, place) {
      const driver = need();
      return driver.open(ctxOf(driver), spawn, where(place), from);
    },
    async stack(spawns) {
      const driver = need();
      const ctx = ctxOf(driver);
      const first = { ...where("split"), focus: driver.refocus !== undefined };
      const origin = driver.self(env());
      let previous: string | undefined;
      for (const [index, spawn] of spawns.entries()) {
        const handle = await driver.open(
          ctx,
          spawn,
          index === 0 ? first : { ...first, direction: "down" },
          previous,
        );
        previous = handle === "" ? previous : handle;
      }
      // The arrangement is a backdrop for the agent: focus comes back to it.
      if (origin !== undefined) await driver.refocus?.(ctx, origin);
    },
    title(text) {
      const driver = need();
      return driver.title(ctxOf(driver), text, settings().titleTarget);
    },
    async notify(title, body) {
      const driver = active();
      if (driver?.notify === undefined) return false;
      await driver.notify(ctxOf(driver), title, body);
      return true;
    },
  };
}
