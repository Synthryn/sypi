import { realpathSync } from "node:fs";
import type { Configuration } from "./config.ts";
import { lsof, lsofCwd, netstat, ps, ss, type Process, type Socket } from "./parse.ts";
import type { System } from "./system.ts";

/** A refusal before anything ran; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

/** A port somebody listens on, with what is known about the process that holds it. */
export interface Listener {
  /** `proto:port:pid`: names the row between a render and a press. */
  readonly key: string;
  readonly proto: "tcp" | "udp";
  readonly port: number;
  readonly addresses: readonly string[];
  readonly pid: number | null;
  readonly name: string;
  readonly user: string;
  readonly started: number | undefined;
  readonly args: string;
  readonly cwd: string;
  /** Started from the workspace: running in it, or (setting) its command line names a path in it. */
  readonly workspace: boolean;
}

export interface Snapshot {
  readonly source: Source;
  readonly listeners: readonly Listener[];
}

const PARSERS = { lsof, ss, netstat } as const;
export type Source = keyof typeof PARSERS;

const commandsOf = (name: Source, program: string, udp: boolean): string[][] => {
  switch (name) {
    case "lsof":
      return [
        [program, "-nP", "-iTCP", "-sTCP:LISTEN", "-FpcuPtnT"],
        ...(udp ? [[program, "-nP", "-iUDP", "-FpcuPtnT"]] : []),
      ];
    case "ss":
      return [[program, udp ? "-Hlnptu" : "-Hlnpt"]];
    case "netstat":
      return [[program, udp ? "-lntup" : "-lntp"]];
  }
};

/** Wildcard addresses read as `*`, so a socket on IPv4 and IPv6 is one row. */
const WILDCARD = ["*", "0.0.0.0", "::"];

const under = (path: string, roots: readonly string[]) =>
  roots.some((root) => path === root || path.startsWith(`${root}/`));

/** Lists listening ports of the machine, described and tied to the workspace. */
export class Ports {
  private readonly roots: readonly string[];

  constructor(
    readonly sys: System,
    workspace: string,
  ) {
    let real = workspace;
    try {
      real = realpathSync(workspace);
    } catch {
      // A workspace that is gone has nothing running in it.
    }
    this.roots = [...new Set([workspace, real])];
  }

  private pick(config: Configuration): { name: Source; program: string } {
    const names: Source[] =
      config.tool === "auto"
        ? this.sys.platform === "linux"
          ? ["ss", "netstat", "lsof"]
          : ["lsof"]
        : [config.tool];
    for (const name of names) {
      const program = this.sys.find(name, config.path);
      if (program) return { name, program };
    }
    throw new Refusal(
      `${names.join(", ")} was not found. Install it, or set \`path\` in the plugin settings to its folder.`,
    );
  }

  private async sockets(config: Configuration): Promise<{ name: Source; sockets: Socket[] }> {
    const { name, program } = this.pick(config);
    const ran = await Promise.all(
      commandsOf(name, program, config.showUdp).map((argv) =>
        this.sys.run(argv, config.timeoutSeconds * 1000),
      ),
    );
    const sockets = ran.flatMap(({ code, stdout }) => {
      // lsof exits 1 when nothing matches.
      if (code === null) throw new Refusal(`${name} could not be run.`);
      if (code !== 0 && !(name === "lsof" && code === 1 && stdout === ""))
        throw new Refusal(`${name} failed (exit ${code}).`);
      return PARSERS[name](stdout);
    });
    return { name, sockets };
  }

  private async describe(
    pids: readonly number[],
    config: Configuration,
  ): Promise<{ info: Map<number, Process>; cwd: Map<number, string> }> {
    const list = pids.join(",");
    const psProgram = this.sys.find("ps", config.path);
    const lsofProgram =
      this.sys.platform === "linux" ? undefined : this.sys.find("lsof", config.path);
    const timeout = config.timeoutSeconds * 1000;
    const [described, folders] = await Promise.all([
      psProgram && pids.length > 0
        ? this.sys.run([psProgram, "-o", "pid=,user=,lstart=,args=", "-p", list], timeout)
        : undefined,
      lsofProgram && pids.length > 0
        ? this.sys.run([lsofProgram, "-a", "-d", "cwd", "-Fn", "-p", list], timeout)
        : undefined,
    ]);
    const cwd = folders ? lsofCwd(folders.stdout) : new Map<number, string>();
    for (const pid of pids) {
      const proc = this.sys.procCwd(pid);
      if (proc) cwd.set(pid, proc);
    }
    return { info: described ? ps(described.stdout) : new Map(), cwd };
  }

  async scan(config: Configuration): Promise<Snapshot> {
    const { name, sockets } = await this.sockets(config);
    const merged = new Map<string, { socket: Socket; addresses: string[] }>();
    for (const socket of sockets) {
      const key = `${socket.proto}:${socket.port}:${socket.pid ?? 0}`;
      const address = WILDCARD.includes(socket.address) ? "*" : socket.address;
      const known = merged.get(key);
      if (!known) merged.set(key, { socket, addresses: [address] });
      else if (!known.addresses.includes(address)) known.addresses.push(address);
    }
    const pids = [
      ...new Set([...merged.values()].flatMap(({ socket }) => (socket.pid ? [socket.pid] : []))),
    ];
    const { info, cwd } = await this.describe(pids, config);
    const listeners = [...merged].map(([key, { socket, addresses }]): Listener => {
      const proc = socket.pid === null ? undefined : info.get(socket.pid);
      const folder = socket.pid === null ? "" : (cwd.get(socket.pid) ?? "");
      const args = proc?.args ?? "";
      const named = args
        .split(/\s+/u)
        .some((word) => under(word.slice(word.indexOf("=") + 1), this.roots));
      return {
        key,
        proto: socket.proto,
        port: socket.port,
        addresses,
        pid: socket.pid,
        name: socket.command,
        user: proc?.user ?? "",
        started: proc?.started,
        args,
        cwd: folder,
        workspace: under(folder, this.roots) || (config.matchCommand && named),
      };
    });
    return { source: name, listeners };
  }
}

/** Every word of `text` appears in the row's port, protocol, address, pid, process, user or command line. */
export function matches(listener: Listener, text: string): boolean {
  const terms = text
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean)
    .map((term) => term.replace(/^:/u, ""));
  const haystack = [
    listener.port,
    listener.proto,
    listener.addresses.join(" "),
    listener.pid ?? "",
    listener.name,
    listener.user,
    listener.args,
  ]
    .join("\n")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/** The rows to show: filtered, then the workspace's first (setting), then by port. */
export function selection(
  snapshot: Snapshot,
  config: Configuration,
  filter: string,
  onlyWorkspace: boolean,
): Listener[] {
  return snapshot.listeners
    .filter((l) => (!onlyWorkspace || l.workspace) && matches(l, filter))
    .toSorted(
      (a, b) =>
        (config.workspaceFirst ? Number(b.workspace) - Number(a.workspace) : 0) ||
        a.port - b.port ||
        a.proto.localeCompare(b.proto) ||
        (a.pid ?? 0) - (b.pid ?? 0),
    );
}

const two = (value: number) => String(value).padStart(2, "0");

/** When the process started: the local date and time, or how long ago. */
export function startedText(
  started: number | undefined,
  now: number,
  style: Configuration["started"],
): string {
  if (started === undefined) return "";
  if (style === "time") {
    const d = new Date(started);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  }
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  const [minutes, hours, days] = [
    Math.floor(seconds / 60),
    Math.floor(seconds / 3600),
    Math.floor(seconds / 86400),
  ];
  if (seconds < 60) return `${seconds}s`;
  if (hours < 1) return `${minutes}m`;
  if (days < 1) return `${hours}h ${minutes % 60}m`;
  return `${days}d ${hours % 24}h`;
}

/** The address a browser reaches the port at (TCP only). */
export const urlOf = (listener: Listener, config: Configuration): string | undefined =>
  listener.proto === "tcp" ? `${config.urlScheme}://${config.urlHost}:${listener.port}` : undefined;
