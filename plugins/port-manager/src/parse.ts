/** One listening socket as a listing command printed it. `pid` is null where the command could not name the owner. */
export interface Socket {
  readonly proto: "tcp" | "udp";
  readonly address: string;
  readonly port: number;
  readonly pid: number | null;
  readonly command: string;
}

/** What `ps` says about one process. */
export interface Process {
  readonly user: string;
  /** Milliseconds since the epoch; undefined when ps printed a date this cannot read. */
  readonly started: number | undefined;
  readonly args: string;
}

/** `127.0.0.1:3000`, `*:3000`, `[::1]:3000`, `:::22`, `127.0.0.53%lo:53`: the address and the port. */
export function endpoint(name: string): { address: string; port: number } | undefined {
  const at = name.lastIndexOf(":");
  const text = name.slice(at + 1);
  if (at < 0 || !/^\d{1,5}$/u.test(text)) return undefined;
  const port = Number(text);
  if (port < 1 || port > 65535) return undefined;
  const address = name
    .slice(0, at)
    .replace(/^\[|\]$/gu, "")
    .replace(/%.*$/u, "");
  return { address: address === "" ? "*" : address, port };
}

const pidOf = (text: string): number | null => {
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
};

/**
 * `lsof -nP -F` fields: p(id) c(ommand) then, for each file, f(d) t(ype) P(rotocol) n(ame) T(cp info, `ST=LISTEN`).
 * A TCP socket counts when it listens; a UDP socket when it has a local port and no peer.
 */
export function lsof(text: string): Socket[] {
  const sockets: Socket[] = [];
  let pid: number | null = null;
  let command = "";
  let file: { proto?: string; name?: string; state?: string } | undefined;
  const flush = () => {
    const at = file?.name === undefined ? undefined : endpoint(file.name);
    if (file && at) {
      const tcp = file.proto === "TCP" && file.state === "LISTEN";
      const udp = file.proto === "UDP" && !file.name?.includes("->");
      if (tcp || udp) sockets.push({ proto: tcp ? "tcp" : "udp", ...at, pid, command });
    }
    file = undefined;
  };
  for (const line of text.split("\n")) {
    const value = line.slice(1);
    switch (line[0]) {
      case "p":
        flush();
        pid = pidOf(value);
        command = "";
        break;
      case "c":
        command = value;
        break;
      case "f":
        flush();
        file = {};
        break;
      case "P":
        if (file) file.proto = value;
        break;
      case "n":
        if (file) file.name = value;
        break;
      case "T":
        if (file && value.startsWith("ST=")) file.state = value.slice(3);
        break;
      case undefined: // blank line
        break;
    }
  }
  flush();
  return sockets;
}

/** The working folder of each process from `lsof -a -d cwd -Fn`. */
export function lsofCwd(text: string): Map<number, string> {
  const folders = new Map<number, string>();
  let pid: number | null = null;
  for (const line of text.split("\n")) {
    if (line[0] === "p") pid = pidOf(line.slice(1));
    else if (line[0] === "n" && pid !== null) folders.set(pid, line.slice(1));
  }
  return folders;
}

const USERS = /\("((?:[^"\\]|\\.)*)",pid=(\d+)/gu;

/** `ss -H -lnp`: `tcp LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=4242,fd=23))`. */
export function ss(text: string): Socket[] {
  const sockets: Socket[] = [];
  for (const line of text.split("\n")) {
    const cells = line.trim().split(/\s+/u);
    const [netid = "", state = "", , , local = ""] = cells;
    if (netid !== "tcp" && netid !== "udp") continue;
    if (netid === "tcp" && state !== "LISTEN") continue;
    const at = endpoint(local);
    if (!at) continue;
    const owners = [...line.matchAll(USERS)];
    if (owners.length === 0) sockets.push({ proto: netid, ...at, pid: null, command: "" });
    for (const [, command = "", pid = ""] of owners)
      sockets.push({
        proto: netid,
        ...at,
        pid: pidOf(pid),
        command: command.replace(/\\(.)/gu, "$1"),
      });
  }
  return sockets;
}

/** `netstat -lntup` (Linux net-tools): `tcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN 812/sshd`; a UDP line has no state. */
export function netstat(text: string): Socket[] {
  const sockets: Socket[] = [];
  for (const line of text.split("\n")) {
    const cells = line.trim().split(/\s+/u);
    const proto = /^(tcp|udp)[46]?$/u.exec(cells[0] ?? "")?.[1];
    const at = endpoint(cells[3] ?? "");
    if ((proto !== "tcp" && proto !== "udp") || !at) continue;
    if (proto === "tcp" && cells[5] !== "LISTEN") continue;
    const owner = cells.slice(proto === "tcp" ? 6 : 5).join(" ");
    if (proto === "udp" && /^[A-Z_]+$/u.test(owner)) continue;
    const match = /^(\d+)\/(.*)$/u.exec(owner);
    sockets.push({
      proto,
      ...at,
      pid: match ? pidOf(match[1] ?? "") : null,
      command: match?.[2] ?? "",
    });
  }
  return sockets;
}

/** `ps -o pid=,user=,lstart=,args=`: `4242 jarod Mon Nov 28 10:00:00 2026 node server.js`. */
export function ps(text: string): Map<number, Process> {
  const processes = new Map<number, Process>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s*(.*)$/u.exec(line);
    const pid = match ? pidOf(match[1] ?? "") : null;
    if (!match || pid === null) continue;
    const started = Date.parse(match[3] ?? "");
    processes.set(pid, {
      user: match[2] ?? "",
      started: Number.isNaN(started) ? undefined : started,
      args: (match[4] ?? "").trim(),
    });
  }
  return processes;
}
