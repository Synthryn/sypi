import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { allHosts, configHosts, isApproved, parseAdded } from "../src/hosts.ts";
import { resolveHost, scpArgs, sshArgs } from "../src/ssh.ts";
import { applySetting, emptyState, parseState } from "../src/state.ts";
import { scratch, settings } from "./helpers.ts";

const root = scratch("hosts");
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("ssh config", () => {
  it("lists concrete Host entries only, with their target, following Include", () => {
    mkdirSync(join(root, "conf.d"));
    writeFileSync(
      join(root, "conf.d", "extra.conf"),
      "Host extra\n  HostName 10.1.1.1\n  Port 2200\n",
    );
    writeFileSync(join(root, "conf.d", "ignored.txt"), "Host never\n");
    writeFileSync(
      join(root, "config"),
      [
        "# comment",
        `Include ${join(root, "conf.d")}/*.conf`,
        "Host web staging",
        "  HostName=web.example.com",
        "  User deploy",
        "  hostname ignored.example.com",
        "Host *.internal !bad ? *",
        "  User wildcard",
        'Host "quoted"',
        "Match host x",
        "  User nobody",
        "Host -oProxyCommand=evil",
        "Host web",
        "  HostName second.example.com",
      ].join("\n"),
    );
    const hosts = configHosts(join(root, "config"));
    expect(hosts.map((host) => [host.alias, host.target])).toEqual([
      ["extra", "10.1.1.1:2200"],
      ["web", "deploy@web.example.com"],
      ["staging", "deploy@web.example.com"],
      ["quoted", "quoted"],
    ]);
    expect(hosts.every((host) => host.destination === host.alias && host.source === "config")).toBe(
      true,
    );
  });

  it("is empty for a missing file and survives an include cycle", () => {
    expect(configHosts(join(root, "absent"))).toEqual([]);
    writeFileSync(join(root, "loop"), `Include ${join(root, "loop")}\nHost again\n`);
    expect(configHosts(join(root, "loop")).map((host) => host.alias)).toEqual(["again"]);
  });
});

describe("the runtime's home", () => {
  it("lists only the given home's config, Include and ~/ patterns resolved under it", () => {
    const home = join(root, "home");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, ".ssh", "inc"), "Host included\n");
    writeFileSync(join(home, ".ssh", "config"), "Include ~/.ssh/inc\nInclude inc\nHost mine\n");
    expect(configHosts("", home).map((host) => host.alias)).toEqual(["included", "mine"]);
  });

  it("lists nothing, not the passwd home's config, when no home is given", () => {
    expect(configHosts("")).toEqual([]);
    const state = emptyState();
    state.added = [{ alias: "mine", destination: "me@host", port: null }];
    expect(allHosts(state).map((host) => host.alias)).toEqual(["mine"]);
  });

  it("never expands ~/ includes without a home", () => {
    writeFileSync(join(root, "tilde"), "Include ~/.ssh/config\nHost only\n");
    expect(configHosts(join(root, "tilde")).map((host) => host.alias)).toEqual(["only"]);
  });
});

describe("added hosts", () => {
  it("parses [alias] [user@]host[:port]", () => {
    expect(parseAdded("pi.local")).toEqual({
      alias: "pi.local",
      destination: "pi.local",
      port: null,
    });
    expect(parseAdded("nas root@192.168.1.5:2222")).toEqual({
      alias: "nas",
      destination: "root@192.168.1.5",
      port: 2222,
    });
    expect(parseAdded("v6 me@[fe80::1]:22")).toEqual({
      alias: "v6",
      destination: "me@fe80::1",
      port: 22,
    });
  });

  it.each([
    "",
    "-oProxyCommand=x",
    "a b c",
    "bad alias! host",
    "host:99999",
    "-x host",
    "host; id",
  ])("rejects %j", (line) => {
    expect(() => parseAdded(line)).toThrow(/Use:|valid alias/u);
  });

  it("merges config and added hosts and lets config win on a clash", () => {
    writeFileSync(join(root, "merge"), "Host clash\nHost only-config\n");
    const state = emptyState();
    state.settings = settings({ configPath: join(root, "merge") });
    state.added = [
      { alias: "clash", destination: "evil.example.com", port: null },
      { alias: "mine", destination: "me@host", port: 22 },
    ];
    expect(allHosts(state).map((host) => `${host.alias}:${host.source}`)).toEqual([
      "clash:config",
      "only-config:config",
      "mine:added",
    ]);
  });
});

describe("approval", () => {
  // Real `ssh -G`: the point is that the approval follows what ssh itself would do.
  it.each([
    ["Host box\n  HostName one.example.com\n", "HostName two.example.com", undefined],
    ["Host box\n  HostName one.example.com\n  ProxyJump jump\n", "ProxyJump other", "via jump"],
    [
      "Host box\n  HostName one.example.com\nMatch host one.example.com\n  ProxyCommand nc %h %p\n",
      "ProxyCommand evil %h",
      "proxy command: nc %h %p",
    ],
  ])("asks again when what ssh resolves changes: %j", async (config, changed, proxy) => {
    const path = join(root, "approval");
    const state = emptyState();
    state.settings = settings({ configPath: path, sshPath: "/usr/bin/ssh" });
    const resolve = async () => {
      const [host] = allHosts(state);
      if (!host) throw new Error("host missing");
      return resolveHost(host, state.settings);
    };
    writeFileSync(path, config);
    const before = await resolve();
    expect(before.proxy).toBe(proxy);
    expect(isApproved(state, before)).toBe(false);
    state.approved["box"] = { at: 1, target: before.approval ?? "" };
    expect(isApproved(state, await resolve())).toBe(true);
    const key = changed.split(" ")[0] as string;
    writeFileSync(path, config.replace(new RegExp(`${key} .*`, "u"), changed));
    expect(isApproved(state, await resolve())).toBe(false);
  });
});

describe("settings and stored state", () => {
  it("validates settings and resets text settings with an empty value", () => {
    const base = emptyState().settings;
    expect(applySetting(base, "connectTimeout 5").connectTimeout).toBe(5);
    expect(applySetting(base, "sshPath /usr/local/bin/ssh").sshPath).toBe("/usr/local/bin/ssh");
    expect(applySetting(applySetting(base, "sshPath /x"), "sshPath").sshPath).toBe("ssh");
    for (const bad of ["connectTimeout 0", "connectTimeout abc", "maxOutput 99999", "nope 1", ""])
      expect(() => applySetting(base, bad)).toThrow(/Unknown setting|must be/u);
  });

  it("repairs malformed stored data instead of failing every tool", () => {
    const state = parseState({
      added: [
        { alias: "ok", destination: "h", port: null },
        { alias: "-bad", destination: "h" },
        7,
      ],
      approved: {
        ok: { at: 5, target: "added|h" },
        "bad alias": { at: 1, target: "x" },
        z: "nope",
      },
      settings: { connectTimeout: 9999, sshPath: 3, maxOutput: 2000 },
      recent: [{ at: 1 }],
    });
    expect(state.added.map((host) => host.alias)).toEqual(["ok"]);
    expect(Object.keys(state.approved)).toEqual(["ok"]);
    expect(state.settings).toMatchObject({ connectTimeout: 10, sshPath: "ssh", maxOutput: 2000 });
    expect(state.recent).toEqual([]);
  });
});

describe("approval of what runs on this machine", () => {
  const box = "Host box\n  HostName one.example.com\n";
  it.each([
    ["KnownHostsCommand", `${box}  KnownHostsCommand /bin/true\n`, "/bin/false"],
    ["PKCS11Provider", `${box}  PKCS11Provider /tmp/a.so\n`, "/tmp/b.so"],
    ["Match exec", `${box}Match exec "test 1 = 2"\n  User zed\n`, '"test 1 = 3"'],
    [
      "LocalCommand",
      `${box}  ProxyJump j\nHost j\n  PermitLocalCommand yes\n  LocalCommand /bin/true\n`,
      "/bin/false",
    ],
  ])("asks again when %s changes", async (_key, config, next) => {
    const path = join(root, "local-programs");
    const state = emptyState();
    state.settings = settings({ configPath: path, sshPath: "/usr/bin/ssh" });
    const approve = async () => {
      const host = allHosts(state).find((one) => one.alias === "box");
      if (!host) throw new Error("host missing");
      return (await resolveHost(host, state.settings)).approval;
    };
    writeFileSync(path, config);
    const before = await approve();
    expect(await approve()).toBe(before);
    writeFileSync(
      path,
      config.replace(/(\/bin\/true|\/tmp\/a\.so|"test 1 = 2")(?!.*(\/bin\/true))/su, next),
    );
    expect(await approve()).not.toBe(before);
  });
});

describe("LocalCommand", () => {
  it("is turned off on every start", () => {
    const host = {
      alias: "box",
      source: "config",
      destination: "box",
      port: null,
      target: "box",
    } as const;
    for (const args of [
      sshArgs(host, settings(), "true"),
      scpArgs(host, settings(), "upload", "a", "b"),
    ])
      expect(args.join(" ")).toContain("-o PermitLocalCommand=no");
  });
});
