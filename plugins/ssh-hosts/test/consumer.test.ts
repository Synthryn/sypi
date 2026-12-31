import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { SshConsumer, type Request } from "../src/consumer.ts";
import { plan, Refusal } from "../src/tools.ts";
import { fakeSsh, scratch, settings } from "./helpers.ts";

const root = scratch("consumer");
const fake = fakeSsh(join(root, "bin"));
const configFile = join(root, "config");
writeFileSync(configFile, "Host web\n  HostName web.example.com\n  User deploy\nHost down\n");
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const scope = {
  runtimeId: "r",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId: "run",
  operationId: "op",
  generation: "g",
  configRevision: "c",
};

function memoryHost() {
  let revision: string | null = null;
  let value: unknown = null;
  let version = 0;
  let unreadable = false;
  const panels: { root: { children: unknown[] }; fallback: { text: string } }[] = [];
  let last: { kind: string; [key: string]: unknown } | undefined;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      last = params["effect"] as typeof last;
      return { actionId: "a", actionRevision: "r", remainingMs: 5000 };
    }
    const effect = last;
    if (effect?.kind === "state.read" && unreadable)
      return { status: "refused", reason: "unavailable", effects: "none" };
    if (effect?.kind === "state.read")
      return { status: "completed", value: { revision, value, mutation: null } };
    if (effect?.kind === "state.compare-exchange") {
      if (effect["expectedRevision"] !== revision)
        return { status: "refused", reason: "revision-conflict", effects: "none" };
      value = effect["value"];
      revision = `rev-${++version}`;
      return { status: "completed", value: { revision, mutation: {} } };
    }
    const delivery = effect?.["delivery"] as { view: (typeof panels)[number] };
    panels.push(delivery.view);
    return { status: "completed", value: { revision: `view-${panels.length}` } };
  }) as unknown as Request;
  return {
    request,
    panels,
    state: () => value as Record<string, never>,
    breakReads: () => {
      unreadable = true;
    },
  };
}

const instance = {
  instanceId: "i",
  profileId: "p",
  generation: "g",
  package: { id: "ssh-hosts" },
} as never;
const view = { registrationId: "reg", revision: "view-0" };

function setup(offeredAgent = "") {
  const host = memoryHost();
  const consumer = new SshConsumer(
    instance,
    host.request,
    view,
    () => 1_000_000,
    offeredAgent,
    "",
    [root],
  );
  const press = (nodeId: string, value: object = { kind: "press" }) =>
    consumer.action({ occurrenceId: "o", scope, nodeId, value } as never);
  const call = (tool: string, input: object) =>
    consumer.invoke("o", scope, tool, input as never, 10000);
  const panelText = () => JSON.stringify(host.panels.at(-1)?.root);
  /** The button that approves what the panel says, if it has one. */
  const approving = () =>
    (host.panels.at(-1)?.root.children as { nodeId: string; approves?: true }[] | undefined)?.find(
      (node) => node.approves === true,
    )?.nodeId;
  /** Opens what an approval of `alias` covers and presses the button under it. */
  const approve = async (alias: string) => {
    await press(`review:${alias}`);
    return press(approving() ?? "nothing asks for approval");
  };
  return { host, consumer, press, call, panelText, approving, approve };
}

async function configured() {
  const t = setup();
  await t.press("set", { kind: "input", text: `sshPath ${fake.path}` });
  await t.press("set", { kind: "input", text: `configPath ${configFile}` });
  return t;
}

describe("approval gate", () => {
  it("refuses every remote tool until the user approves the host, then runs", async () => {
    const t = await configured();
    const before = fake.calls().length;
    for (const [tool, input] of [
      ["ssh.exec", { host: "web", command: "echo hi" }],
      ["ssh.read", { host: "web", path: "/etc/hosts" }],
      ["ssh.ls", { host: "web" }],
    ] as const)
      expect(await t.call(tool, input)).toMatchObject({
        refused: true,
        exitCode: null,
        stderr: expect.stringMatching(/not approved.*Approve web/u),
      });
    expect(fake.calls()).toHaveLength(before);
    expect(t.panelText()).toContain("web wants to run: ls .");

    await t.approve("web");
    expect(t.panelText()).toContain("Revoke web");
    const result = (await t.call("ssh.exec", {
      host: "web",
      command: "echo hi; exit 3",
    })) as Record<string, unknown>;
    expect(result).toMatchObject({
      host: "web",
      command: "echo hi; exit 3",
      exitCode: 3,
      refused: false,
      stdout: "hi\n",
      timedOut: false,
      truncated: false,
    });
    expect(fake.calls().at(-1)?.slice(-2)).toEqual(["web", "echo hi; exit 3"]);

    await t.press("revoke:web");
    expect(await t.call("ssh.exec", { host: "web", command: "true" })).toMatchObject({
      refused: true,
    });
  });

  it("approves only what was shown: every resolved setting whole, and not once it changed", async () => {
    const t = await configured();
    // The system's ssh: the approval follows what it resolves, not what the config seems to say.
    const path = join(root, "changing");
    const proxy = `ProxyCommand /bin/relay ${"--hop ".repeat(60)}%h`;
    const config = `Host box\n  HostName one.example.com\n  User deploy\n  ${proxy}\n`;
    writeFileSync(path, config);
    await t.press("set", { kind: "input", text: "sshPath /usr/bin/ssh" });
    await t.press("set", { kind: "input", text: `configPath ${path}` });
    expect(t.approving()).toBeUndefined();
    await t.press("review:box");
    for (const line of [
      "hostname: one.example.com",
      "user: deploy",
      "port: 22",
      `proxycommand: /bin/relay ${"--hop ".repeat(60)}%h`,
    ])
      expect(t.panelText()).toContain(line);
    const shown = t.approving() ?? "";
    expect(t.host.state()["approved"]).toEqual({});

    writeFileSync(path, config.replace("one.example.com", "two.example.com"));
    await t.press(shown);
    expect(t.host.state()["approved"]).toEqual({});
    expect(t.panelText()).toContain("changed since it was shown");
    expect(t.panelText()).toContain("hostname: two.example.com");
    await t.press(t.approving() ?? "");
    expect(t.panelText()).toContain("Revoke box");

    await t.press("revoke:box");
    await t.press("review:box");
    await t.press("back");
    expect(t.approving()).toBeUndefined();
    expect(t.host.state()["approved"]).toEqual({});
  });

  it("rejects unknown hosts and malformed input before running anything", async () => {
    const t = await configured();
    await t.approve("web");
    const before = fake.calls().length;
    for (const [tool, input, message] of [
      ["ssh.exec", { host: "nowhere", command: "true" }, "Unknown host"],
      ["ssh.exec", { host: "web" }, "exactly one"],
      ["ssh.exec", { host: "web", command: "a", argv: ["a"] }, "exactly one"],
      ["ssh.exec", { host: "web", argv: [1] }, "array of strings"],
      ["ssh.read", { host: "web", path: "" }, "Invalid path"],
      ["ssh.read", { host: "web", path: "/x", startLine: 0 }, "startLine"],
      ["ssh.ls", { host: "web", maxEntries: 5000 }, "maxEntries"],
    ] as const)
      expect(await t.call(tool, input)).toMatchObject({
        refused: true,
        stderr: expect.stringContaining(message),
      });
    expect(fake.calls()).toHaveLength(before);
  });
});

describe("tools", () => {
  it("lists hosts with approval and last use, contacting nothing", async () => {
    const t = await configured();
    await t.press("add", { kind: "input", text: "nas root@192.168.1.5:2222" });
    await t.approve("nas");
    const before = fake.calls().length;
    await t.call("ssh.exec", { host: "nas", command: "true" });
    const listed = (await t.call("ssh.hosts", {})) as { hosts: Record<string, unknown>[] };
    expect(listed.hosts).toEqual([
      {
        alias: "web",
        target: "deploy@web.example.com",
        source: "config",
        approved: false,
        lastUsed: null,
      },
      { alias: "down", target: "down", source: "config", approved: false, lastUsed: null },
      {
        alias: "nas",
        target: "root@192.168.1.5:2222",
        source: "added",
        approved: true,
        lastUsed: 1_000_000,
      },
    ]);
    expect(fake.calls()).toHaveLength(before + 1);
    expect(fake.calls().at(-1)).toContain("2222");
  });

  it("reads files and lists directories through the approved host", async () => {
    const t = await configured();
    await t.approve("web");
    const file = join(root, "sample.txt");
    writeFileSync(file, "alpha\nbeta\ngamma\n");
    expect(
      await t.call("ssh.read", { host: "web", path: file, startLine: 2, lineCount: 1 }),
    ).toMatchObject({
      content: "beta\n",
      exitCode: 0,
      truncated: false,
    });
    expect(await t.call("ssh.read", { host: "web", path: file, maxBytes: 3 })).toMatchObject({
      content: "alp",
      truncated: true,
    });
    const listing = (await t.call("ssh.ls", { host: "web", path: root, maxEntries: 2 })) as {
      entries: unknown[];
      truncated: boolean;
    };
    expect(listing.entries).toHaveLength(2);
    expect(listing.truncated).toBe(true);
  });

  it("keeps results inside one host frame even for escape-heavy output", async () => {
    const t = await configured();
    await t.approve("web");
    await t.press("set", { kind: "input", text: "maxOutput 20000" });
    const out = (await t.call("ssh.exec", {
      host: "web",
      command: "head -c 20000 /dev/zero",
    })) as { stdout: string; truncated: boolean };
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(65536);
    expect(out.truncated).toBe(true);
  });

  it("caps the command timeout by the setting and the host deadline", async () => {
    const t = await configured();
    await t.approve("web");
    await t.press("set", { kind: "input", text: "maxTimeout 1" });
    // The command outlasts the test: only the capped timeout can end it in time.
    const result = await t.call("ssh.exec", {
      host: "web",
      command: "sleep 20",
      timeoutSeconds: 600,
    });
    expect(result).toMatchObject({ timedOut: true, exitCode: null });
  });

  it("lets a long command run for its requested time once the host grants a long deadline", () => {
    const long = settings({ maxTimeout: 600 });
    const args = { host: "web", command: "make deploy", timeoutSeconds: 600 };
    // The host keeps two seconds of its deadline to answer.
    expect(plan("ssh.exec", args, long, 10_000).timeoutSeconds).toBe(8);
    expect(plan("ssh.exec", args, long, 60_000).timeoutSeconds).toBe(58);
    expect(plan("ssh.exec", args, long, 630_000).timeoutSeconds).toBe(600);
    expect(plan("ssh.exec", args, settings({ maxTimeout: 120 }), 630_000).timeoutSeconds).toBe(120);
  });
});

describe("/ssh panel", () => {
  it("shows hosts, checks reachability, and records what ran as cards", async () => {
    const t = await configured();
    await t.consumer.command("o", scope, "");
    expect(t.panelText()).toMatch(/Hosts \(2\)[\s\S]*web[\s\S]*not checked/u);
    vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
    await t.press("check:down");
    expect(t.panelText()).toMatch(
      /down is unreachable: ssh: connect to host down port 22.*held by the sandbox/u,
    );
    expect(t.panelText()).toMatch(/unreachable: ssh: connect/u);
    await t.press("check:web");
    expect(t.panelText()).toContain("web is reachable");
    await t.approve("web");
    await t.call("ssh.exec", { host: "web", command: "echo card" });
    // The open panel follows the call without /ssh being run again.
    expect(t.panelText()).toMatch(/web {2}·  ssh\.exec {2}·  echo card {2}·  \d+ ms {2}·  exit 0/u);
    expect(t.panelText()).toContain("used just now");
  });

  it("keeps the filter the person typed when a call refreshes the panel", async () => {
    const t = await configured();
    await t.approve("web");
    await t.consumer.command("o", scope, "web");
    expect(t.panelText()).toContain("Hosts (1 of 2)");
    await t.call("ssh.exec", { host: "web", command: "true" });
    expect(t.panelText()).toContain("Hosts (1 of 2)");
    expect(t.panelText()).not.toContain("host:down");
    await t.consumer.command("o", scope, "");
    expect(t.panelText()).toContain("Hosts (2)");
  });

  it("publishes no panel for a call when the person never opened /ssh", async () => {
    const t = await configured();
    await t.approve("web");
    const shown = t.host.panels.length;
    await t.call("ssh.exec", { host: "web", command: "true" });
    expect(t.host.panels).toHaveLength(shown);
  });

  it("filters, adds, removes hosts and rejects bad input without changing anything", async () => {
    const t = await configured();
    await t.consumer.command("o", scope, "dep");
    expect(t.panelText()).toContain("deploy@web.example.com");
    expect(t.panelText()).not.toContain("host:down");
    await t.press("add", { kind: "input", text: "-oProxyCommand=evil" });
    expect(t.panelText()).toContain("Not changed: Use: [alias] [user@]host[:port]");
    await t.press("add", { kind: "input", text: "web 1.2.3.4" });
    expect(t.panelText()).toContain("Not changed: web already exists");
    await t.press("add", { kind: "input", text: "pi pi@pi.local" });
    await t.approve("pi");
    await t.press("remove:pi");
    expect(await t.call("ssh.exec", { host: "pi", command: "true" })).toMatchObject({
      refused: true,
      stderr: expect.stringContaining("Unknown host"),
    });
    await t.press("remove:web");
    expect(t.panelText()).toContain("Not changed:");
    await t.press("set", { kind: "input", text: "connectTimeout 999" });
    expect(t.panelText()).toContain(
      "Not changed: connectTimeout must be a whole number from 1 to 120",
    );
  });

  it("applies the connect timeout setting to the ssh command line", async () => {
    const t = await configured();
    await t.approve("web");
    await t.press("set", { kind: "input", text: "connectTimeout 3" });
    await t.call("ssh.exec", { host: "web", command: "true" });
    expect(fake.calls().at(-1)).toContain("ConnectTimeout=3");
  });

  it("fences a different profile", async () => {
    const t = setup();
    await expect(
      t.consumer.action({
        occurrenceId: "o",
        scope: { ...scope, profileId: "other" },
        nodeId: "check:x",
        value: { kind: "press" },
      } as never),
    ).rejects.toThrow("Profile mismatch");
  });
});

describe("calls that fail before anything ran", () => {
  it("report a refusal, not an unknown outcome, when ssh cannot be started", async () => {
    const t = await configured();
    await t.approve("web");
    await t.press("set", { kind: "input", text: `sshPath ${join(root, "missing-ssh")}` });
    expect(await t.call("ssh.exec", { host: "web", command: "true" })).toMatchObject({
      refused: true,
      stderr: expect.stringContaining("Cannot run"),
    });
  });

  it("report a refusal when the stored settings cannot be read, for every tool", async () => {
    const t = await configured();
    await t.approve("web");
    t.host.breakReads();
    expect(await t.call("ssh.exec", { host: "web", command: "true" })).toMatchObject({
      refused: true,
      stderr: expect.stringContaining("Cannot read the SSH host settings"),
    });
    // The host list has no refusal shape: it fails, and the failure says nothing ran.
    await expect(t.call("ssh.hosts", {})).rejects.toBeInstanceOf(Refusal);
  });
});

describe("the SSH agent", () => {
  const socketOf = async (t: ReturnType<typeof setup>) => {
    await t.call("ssh.exec", { host: "web", command: "true" });
    return fake.sockets().at(-1);
  };
  const withAgent = async (offered: string) => {
    const t = setup(offered);
    await t.press("set", { kind: "input", text: `sshPath ${fake.path}` });
    await t.press("set", { kind: "input", text: `configPath ${configFile}` });
    await t.approve("web");
    return t;
  };

  it("is not given to ssh until the user turns it on, and not after they turn it off", async () => {
    const t = await withAgent("/run/agent.sock");
    await t.consumer.command("o", scope, "");
    expect(t.panelText()).toContain("Use my SSH agent");
    expect(await socketOf(t)).toBe("");

    await t.press("agent:on");
    expect(t.panelText()).toContain("Stop using my SSH agent");
    expect(await socketOf(t)).toBe("/run/agent.sock");

    await t.press("agent:off");
    expect(t.panelText()).toContain("Use my SSH agent");
    expect(await socketOf(t)).toBe("");
  });

  it("cannot be turned on when the host offered no socket, and says why", async () => {
    const t = await withAgent("");
    await t.consumer.command("o", scope, "");
    expect(t.panelText()).toContain("SSH_AUTH_SOCK unset");
    expect(t.panelText()).not.toContain("Use my SSH agent");
    await t.press("agent:on");
    expect(t.panelText()).toContain("Not changed: SyPi was not given an SSH agent socket");
    expect(await socketOf(t)).toBe("");
  });

  it("yields to a socket the user typed themselves", async () => {
    const t = await withAgent("/run/agent.sock");
    await t.press("agent:on");
    await t.press("set", { kind: "input", text: "agentSocket /home/me/own.sock" });
    expect(await socketOf(t)).toBe("/home/me/own.sock");
  });
});

const address = async (t: ReturnType<typeof setup>, path: string, query = "") =>
  ((await t.call("address", { path, query })) as { text: string }).text;

describe("@ssh-hosts address", () => {
  it("reads a file of an approved host as text, and says when it is cut", async () => {
    const t = await configured();
    await t.approve("web");
    const file = join(root, "address.txt");
    writeFileSync(file, "alpha\nbeta\n");
    expect(await address(t, `web${file}`)).toBe("alpha\nbeta\n");
    await t.press("set", { kind: "input", text: "maxOutput 1000" });
    writeFileSync(file, "x".repeat(1500));
    expect(await address(t, `web${file}`)).toBe(`${"x".repeat(1000)}\n[cut at the output cap]`);
  });

  it("pages a remote file larger than one host string, and refuses an offset past its end", async () => {
    const t = await configured();
    await t.approve("web");
    await t.press("set", { kind: "input", text: "maxOutput 20000" });
    const file = join(root, "paged.txt");
    const body = Array.from({ length: 1500 }, (_, i) => `row ${i} é`).join("\n");
    writeFileSync(file, body);
    let rebuilt = "";
    let query = "";
    let pages = 0;
    for (; ; pages++) {
      const text = await address(t, `web${file}`, query);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16_384);
      const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(text);
      rebuilt += cut ? text.slice(0, cut.index) : text;
      if (!cut) break;
      query = `offset=${cut[1]}`;
    }
    expect(pages).toBeGreaterThan(0);
    expect(rebuilt).toBe(body);
    await expect(address(t, `web${file}`, "offset=999999")).rejects.toThrow(/past the end/u);
  });

  it("lists only approved hosts for completion and container search", async () => {
    const t = await configured();
    const names = async () =>
      (
        (await t.call("address-list", { path: "", query: "" })) as { entries: { path: string }[] }
      ).entries.map((entry) => entry.path);
    expect(await names()).not.toContain("web");
    await t.approve("web");
    expect(await names()).toContain("web");
  });

  it("runs nothing until the host is approved, and names a missing file", async () => {
    const t = await configured();
    const before = fake.calls().length;
    expect(await address(t, "web/etc/hosts")).toMatch(/^Not read: .*not approved/u);
    expect(fake.calls()).toHaveLength(before);
    await t.approve("web");
    expect(await address(t, "web/no/such/file")).toMatch(/^Not read: cannot read regular file/u);
  });

  it("lists the hosts with their approval, and a folder one level", async () => {
    const t = await configured();
    await t.approve("web");
    expect(await address(t, "")).toMatch(/^web\/ .*approved\ndown\/ .*not approved$/u);
    const folder = join(root, "folder");
    mkdirSync(join(folder, "sub"), { recursive: true });
    writeFileSync(join(folder, "a.txt"), "a");
    const names = `a.txt\nsub/`;
    expect(await address(t, `web${folder}/`)).toBe(names);
    expect(await address(t, `web${folder}`)).toBe(names);
    expect(await address(t, "web/no/such/folder/")).toMatch(/^Not read:/u);
  });
});

const write = (t: ReturnType<typeof setup>, path: string, content: string) =>
  t.call("address-write", { path, query: "", content }) as Promise<{ text: string }>;

describe("@ssh-hosts address write", () => {
  it("creates and replaces a file on an approved host, keeping the text exactly", async () => {
    const t = await configured();
    await t.approve("web");
    const file = join(root, "written.txt");
    const text = "line one\n'quoted' $HOME `x`\n\nend";
    expect((await write(t, `web${file}`, text)).text).toBe(
      `wrote ${Buffer.byteLength(text)} bytes to web:${file}`,
    );
    expect(readFileSync(file, "utf8")).toBe(text);
    await write(t, `web${file}`, "second");
    expect(readFileSync(file, "utf8")).toBe("second");
  });

  it("refuses an unapproved host without running anything, and a folder or missing parent", async () => {
    const t = await configured();
    const file = join(root, "refused.txt");
    const before = fake.calls().length;
    await expect(write(t, `web${file}`, "x")).rejects.toThrow(/not approved/u);
    expect(fake.calls()).toHaveLength(before);
    await t.approve("web");
    await expect(write(t, `web${root}`, "x")).rejects.toThrow(/not a regular file/u);
    await expect(write(t, `web${root}/missing/dir/f.txt`, "x")).rejects.toThrow(/no such folder/u);
    await expect(write(t, "web/", "x")).rejects.toThrow(/Name a file/u);
  });
});
