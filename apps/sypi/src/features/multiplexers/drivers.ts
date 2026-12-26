import { join } from "node:path";

export const MUX_IDS = ["tmux", "zellij", "herdr", "cmux", "rex"] as const;
export type MuxId = (typeof MUX_IDS)[number];
export type Env = Readonly<Record<string, string | undefined>>;
/** Runs a command and resolves its stdout; rejects with the command's own message when it fails. */
export type Run = (file: string, args: readonly string[]) => Promise<string>;

/** The program a native pane runs. */
export interface Spawn {
  readonly title: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

export interface Where {
  readonly place: "split" | "tab";
  readonly direction: "right" | "down";
  readonly percent: number;
  readonly focus: boolean;
}

interface Ctx {
  readonly run: Run;
  readonly env: Env;
  readonly bin: string;
}

/** Restores whatever a title call changed. */
export type Restore = () => Promise<void>;

/**
 * One multiplexer's command line. `open` resolves a handle naming the new pane, which a later
 * `open` may split from. Each call is argv only: nothing goes through
 * a shell here, except where the multiplexer itself types a command into a shell (herdr, cmux).
 */
export interface Driver {
  readonly id: MuxId;
  binary(env: Env): string;
  open(ctx: Ctx, spawn: Spawn, where: Where, from?: string): Promise<string>;
  /** The handle of the pane SyPi itself runs in. */
  self(env: Env): string | undefined;
  /**
   * Only where a new split takes the focused pane's space (zellij): every step of an arrangement
   * must then take focus, and this returns it to `handle` afterwards. Elsewhere a split names its
   * anchor, so the new panes never need focus.
   */
  refocus?(ctx: Ctx, handle: string): Promise<void>;
  title(ctx: Ctx, text: string, target: "pane" | "tab"): Promise<Restore>;
  /** Absent where the multiplexer has no notification call. */
  notify?(ctx: Ctx, title: string, body: string): Promise<void>;
}

const sh = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
/** `cd <cwd> && <command> <args>` for the multiplexers that type a command into a shell. */
const typed = (spawn: Spawn): string =>
  `cd ${sh(spawn.cwd)} && ${[spawn.command, ...spawn.args].map(sh).join(" ")}`;
const call = (ctx: Ctx, ...args: string[]): Promise<string> => ctx.run(ctx.bin, args);
/** Walks a parsed reply; a reply without the field is an error naming it. */
function at(reply: unknown, ...path: string[]): string {
  let value = reply;
  for (const key of path) {
    value =
      typeof value === "object" && value !== null && key in value
        ? Reflect.get(value, key)
        : undefined;
  }
  if (typeof value !== "string") throw new Error(`unexpected reply (no ${path.join(".")})`);
  return value;
}
const percentOf = (where: Where): string => `${where.percent}%`;
/** A name or folder for tmux, which runs `#(…)` in it and reads a trailing `;` as the next command. */
const literal = (text: string): string => text.replaceAll("#", "##").replace(/;$/u, "\\;");

const tmux: Driver = {
  id: "tmux",
  binary: () => "tmux",
  self: (env) => env["TMUX_PANE"],
  async open(ctx, spawn, where, from) {
    const target = from ?? ctx.env["TMUX_PANE"];
    const common = [
      "-c",
      literal(spawn.cwd),
      "-P",
      "-F",
      "#{pane_id}",
      ...(where.focus ? [] : ["-d"]),
    ];
    const out =
      where.place === "tab"
        ? await call(
            ctx,
            "new-window",
            "-n",
            literal(spawn.title),
            ...common,
            "--",
            spawn.command,
            ...spawn.args,
          )
        : await call(
            ctx,
            "split-window",
            where.direction === "right" ? "-h" : "-v",
            "-l",
            percentOf(where),
            ...(target === undefined ? [] : ["-t", target]),
            ...common,
            "--",
            spawn.command,
            ...spawn.args,
          );
    const id = out.trim();
    if (where.place === "split")
      await call(ctx, "select-pane", "-t", id, "-T", literal(spawn.title));
    return id;
  },
  async title(ctx, text, target) {
    const pane = ctx.env["TMUX_PANE"];
    const scope = pane === undefined ? [] : ["-t", pane];
    if (target === "tab") {
      const format = "#{automatic-rename} #{window_name}";
      const before = (await call(ctx, "display-message", "-p", ...scope, format)).trimEnd();
      await call(ctx, "rename-window", ...scope, "--", literal(text));
      return async () =>
        void (await (before.startsWith("1 ")
          ? call(ctx, "set-option", "-w", ...scope, "automatic-rename", "on")
          : call(ctx, "rename-window", ...scope, "--", literal(before.slice(2)))));
    }
    const before = (await call(ctx, "display-message", "-p", ...scope, "#{pane_title}")).trim();
    await call(ctx, "select-pane", ...scope, "-T", literal(text));
    return async () => void (await call(ctx, "select-pane", ...scope, "-T", literal(before)));
  },
  // A message also goes through strftime, where `%%` is a plain `%`.
  notify: async (ctx, title, body) =>
    void (await call(
      ctx,
      "display-message",
      "-d",
      "5000",
      literal(`${title}: ${body}`).replaceAll("%", "%%"),
    )),
};

/** The tab holding pane `self`; undefined where Zellij is too old to list its panes as JSON. */
async function zellijTab(
  ctx: Ctx,
  self: string | undefined,
): Promise<{ readonly id: string; readonly name: string } | undefined> {
  let panes: unknown;
  try {
    panes = JSON.parse(await call(ctx, "action", "list-panes", "--tab", "--json"));
  } catch {
    return undefined;
  }
  for (const pane of Array.isArray(panes) ? (panes as unknown[]) : []) {
    if (typeof pane !== "object" || pane === null) continue;
    const { id, is_plugin, tab_id, tab_name } = pane as Readonly<Record<string, unknown>>;
    if (is_plugin === true || `terminal_${String(id)}` !== self) continue;
    if (typeof tab_id === "number" && typeof tab_name === "string")
      return { id: String(tab_id), name: tab_name };
  }
  return undefined;
}

const zellij: Driver = {
  id: "zellij",
  binary: () => "zellij",
  self: (env) =>
    env["ZELLIJ_PANE_ID"] === undefined ? undefined : `terminal_${env["ZELLIJ_PANE_ID"]}`,
  async open(ctx, spawn, where) {
    const rest = ["--", spawn.command, ...spawn.args];
    if (where.place === "tab") {
      const tab = ["action", "new-tab", "-n", spawn.title, "-c", spawn.cwd];
      if (where.focus) return (await call(ctx, ...tab, ...rest)).trim();
      try {
        return (await call(ctx, ...tab, "--no-focus", ...rest)).trim();
      } catch (error) {
        // An older Zellij refuses the option before it opens anything.
        if (!String(error).includes("--no-focus")) throw error;
        return (await call(ctx, ...tab, ...rest)).trim();
      }
    }
    return (
      await call(
        ctx,
        "action",
        "new-pane",
        "-d",
        where.direction,
        "--cwd",
        spawn.cwd,
        "-n",
        spawn.title,
        "--close-on-exit",
        ...(where.focus ? [] : ["--no-focus"]),
        ...rest,
      )
    ).trim();
  },
  refocus: async (ctx, handle) => void (await call(ctx, "action", "focus-pane-id", handle)),
  async title(ctx, text, target) {
    const self = zellij.self(ctx.env);
    if (target === "tab") {
      const own = await zellijTab(ctx, self);
      if (own === undefined) {
        await call(ctx, "action", "rename-tab", text);
        return async () => void (await call(ctx, "action", "undo-rename-tab"));
      }
      const rename = ["action", "rename-tab", "--tab-id", own.id];
      await call(ctx, ...rename, text);
      return async () => void (await call(ctx, ...rename, own.name));
    }
    const pane = self === undefined ? [] : ["-p", self];
    await call(ctx, "action", "rename-pane", ...pane, text);
    return async () => void (await call(ctx, "action", "undo-rename-pane", ...pane));
  },
};

const herdr: Driver = {
  id: "herdr",
  binary: () => "herdr",
  self: (env) => env["HERDR_PANE_ID"],
  async open(ctx, spawn, where, from) {
    const label = spawn.title;
    const focus = where.focus ? "--focus" : "--no-focus";
    let pane: string;
    if (where.place === "tab") {
      const made = JSON.parse(
        await call(ctx, "tab", "create", "--cwd", spawn.cwd, "--label", label, focus),
      );
      pane = at(made, "result", "root_pane", "pane_id");
    } else {
      const made = JSON.parse(
        await call(
          ctx,
          "pane",
          "split",
          ...(from === undefined ? ["--current"] : ["--pane", from]),
          "--direction",
          where.direction,
          "--cwd",
          spawn.cwd,
          ...(where.percent === 50 ? [] : ["--ratio", String(where.percent / 100)]),
          ...(where.focus ? [] : ["--no-focus"]),
        ),
      );
      pane = at(made, "result", "pane", "pane_id");
      await call(ctx, "pane", "rename", pane, label);
    }
    await call(ctx, "pane", "run", pane, typed(spawn));
    return pane;
  },
  async title(ctx, text, target) {
    if (target === "pane") {
      const pane = ctx.env["HERDR_PANE_ID"] ?? "";
      await call(ctx, "pane", "rename", pane, text);
      return async () => void (await call(ctx, "pane", "rename", pane, "--clear"));
    }
    const tab = ctx.env["HERDR_TAB_ID"] ?? "";
    const before = at(JSON.parse(await call(ctx, "tab", "get", tab)), "result", "tab", "label");
    await call(ctx, "tab", "rename", tab, text);
    return async () => void (await call(ctx, "tab", "rename", tab, before));
  },
  notify: async (ctx, title, body) =>
    void (await call(ctx, "notification", "show", title, "--body", body)),
};

const cmux: Driver = {
  id: "cmux",
  binary: () => "cmux",
  self: () => undefined,
  async open(ctx, spawn, where) {
    const command = ["--command", typed(spawn)];
    if (where.place === "tab") await call(ctx, "new-surface", ...command);
    else await call(ctx, "new-split", where.direction, ...command);
    return "";
  },
  async title(ctx, text) {
    await call(ctx, "rename-tab", text);
    return async () => void (await call(ctx, "rename-tab", ""));
  },
  notify: async (ctx, title, body) =>
    void (await call(ctx, "notify", "--title", title, "--body", body)),
};

const rex: Driver = {
  id: "rex",
  binary: (env) => (env["REX_BIN_DIR"] === undefined ? "rex" : join(env["REX_BIN_DIR"], "rex")),
  self: (env) => env["REX_BLOCK"],
  async open(ctx, spawn, where, from) {
    const anchor = from ?? ctx.env["REX_BLOCK"];
    const common = [
      "-c",
      spawn.cwd,
      "--label",
      spawn.title,
      "--json",
      ...(where.focus ? [] : ["--focus=false"]),
    ];
    const rest = ["--", spawn.command, ...spawn.args];
    const out =
      where.place === "tab"
        ? await call(ctx, "run", ...common, ...rest)
        : await call(
            ctx,
            "split",
            "--split",
            where.direction === "right" ? "right" : "below",
            "--ratio",
            String(where.percent),
            ...(anchor === undefined ? [] : ["-b", anchor]),
            ...common,
            ...rest,
          );
    return at(JSON.parse(out), "block_ids", "0");
  },
  async title(ctx, text, target) {
    const block = ctx.env["REX_BLOCK"] ?? "";
    const info = JSON.parse(await call(ctx, "block", "inspect", block, "--json"));
    if (target === "pane") {
      const before = at(info, "block", "label");
      await call(ctx, "block", "rename", block, text);
      return async () => void (await call(ctx, "block", "rename", block, before));
    }
    const window = at(info, "block", "window_id");
    const before = at(
      JSON.parse(await call(ctx, "window", "inspect", window, "--json")),
      "window",
      "label",
    );
    await call(ctx, "window", "rename", window, text);
    return async () => void (await call(ctx, "window", "rename", window, before));
  },
};

export const DRIVERS: Readonly<Record<MuxId, Driver>> = { tmux, zellij, herdr, cmux, rex };
