import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { afterAll, describe, expect, it } from "vitest";
import {
  BUNDLED_RUNTIME_CATALOG,
  installedRuntimeVersions,
  managedRuntimeEnvironment,
  parseRuntimeCatalog,
  planManagedRuntimes,
} from "../../../../packages/runtime/src/provisioning/catalog.ts";
import {
  describePlan,
  parseProvisionPlan,
  planDigest,
  type ProvisionPlan,
} from "../../../../packages/runtime/src/provisioning/plan.ts";
import { RuntimeProvisioner } from "../../../../packages/runtime/src/provisioning/provision.ts";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workdir(): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-provision-"));
  temporaryRoots.push(root);
  return root;
}

/** Build a .tgz from files (path → content; `->target` content makes a symlink). */
function tgz(entries: Record<string, string>, options: { preservePaths?: boolean } = {}): Buffer {
  const dir = workdir();
  const source = join(dir, "src");
  mkdirSync(source);
  for (const [path, content] of Object.entries(entries)) {
    const full = join(source, path);
    mkdirSync(join(full, ".."), { recursive: true });
    if (content.startsWith("->")) symlinkSync(content.slice(2), full);
    else writeFileSync(full, content, { mode: path.startsWith("bin/") ? 0o755 : 0o644 });
  }
  const file = join(dir, "out.tgz");
  createSync({ gzip: true, file, cwd: source, portable: true, ...options }, Object.keys(entries));
  return readFileSync(file);
}

interface Served {
  fetcher: typeof fetch;
  calls: string[];
}
function server(
  files: Record<string, Buffer>,
  hooks: { before?: (url: string) => Promise<void> | void } = {},
): Served {
  const calls: string[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    await hooks.before?.(url);
    init?.signal?.throwIfAborted();
    const bytes = files[url];
    return bytes === undefined
      ? new Response("not found", { status: 404 })
      : new Response(new Uint8Array(bytes));
  };
  return { fetcher, calls };
}

const URL_A = "https://dist.example.test/runtime-a.tgz";
function downloadPlan(bytes: Buffer, url = URL_A, version = "1.2.3"): ProvisionPlan {
  return parseProvisionPlan({
    kind: "tool",
    version,
    entry: "bin/tool",
    steps: [
      {
        adapter: "download",
        artifact: { url, sha256: sha256(bytes), size: bytes.length },
        archive: "tgz",
        stripComponents: 1,
        path: ".",
      },
    ],
  });
}
const approve = (plan: ProvisionPlan) => ({ planDigest: planDigest(plan) });
const RUNTIME_TGZ = {
  "node-like/bin/tool": "#!/bin/sh\necho v1\n",
  "node-like/bin/alias": "->tool",
  "node-like/lib/data.txt": "payload",
};

describe("download adapter", () => {
  it("unpacks a pinned archive, keeps safe links and the executable bit, and records a receipt", async () => {
    const bytes = tgz(RUNTIME_TGZ);
    const plan = downloadPlan(bytes);
    const root = join(workdir(), "runtimes");
    const provisioner = new RuntimeProvisioner({
      root,
      fetcher: server({ [URL_A]: bytes }).fetcher,
    });
    const installed = await provisioner.provision(plan, approve(plan));
    expect(installed.directory).toBe(join(root, "tool", "1.2.3"));
    expect(readFileSync(join(installed.directory, "lib/data.txt"), "utf8")).toBe("payload");
    expect(readlinkSync(join(installed.directory, "bin/alias"))).toBe("tool");
    expect(statSync(installed.entry).mode & 0o111).not.toBe(0);
    expect(provisioner.installed()).toEqual([installed]);
    expect(readdirSync(root).toSorted()).toEqual(["tool"]);
  });

  it("refuses to run without approval of this exact plan, before any network use", async () => {
    const bytes = tgz(RUNTIME_TGZ);
    const plan = downloadPlan(bytes);
    const served = server({ [URL_A]: bytes });
    const provisioner = new RuntimeProvisioner({
      root: join(workdir(), "r"),
      fetcher: served.fetcher,
    });
    await expect(provisioner.provision(plan, undefined)).rejects.toThrow("requires approval");
    const other = downloadPlan(bytes, "https://dist.example.test/other.tgz");
    await expect(provisioner.provision(plan, approve(other))).rejects.toThrow("requires approval");
    expect(served.calls).toEqual([]);
    expect(provisioner.installed()).toEqual([]);
  });

  it("rejects tampered, oversized and truncated downloads and leaves nothing behind", async () => {
    const bytes = tgz(RUNTIME_TGZ);
    const plan = downloadPlan(bytes);
    const root = join(workdir(), "r");
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 9] = (tampered[tampered.length - 9] ?? 0) ^ 0xff;
    const bad = new RuntimeProvisioner({ root, fetcher: server({ [URL_A]: tampered }).fetcher });
    await expect(bad.provision(plan, approve(plan))).rejects.toThrow("pinned digest");
    const bigger = new RuntimeProvisioner({
      root,
      fetcher: server({ [URL_A]: Buffer.concat([bytes, Buffer.from("x")]) }).fetcher,
    });
    await expect(bigger.provision(plan, approve(plan))).rejects.toThrow(
      "larger than the pinned size",
    );
    const smaller = new RuntimeProvisioner({
      root,
      fetcher: server({ [URL_A]: bytes.subarray(0, bytes.length - 1) }).fetcher,
    });
    await expect(smaller.provision(plan, approve(plan))).rejects.toThrow(
      "smaller than the pinned size",
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it("follows https redirects only", async () => {
    const bytes = tgz(RUNTIME_TGZ);
    const plan = downloadPlan(bytes);
    const redirect = (location: string) => async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === URL_A
        ? new Response(null, { status: 302, headers: { location } })
        : new Response(new Uint8Array(bytes));
    };
    const ok = new RuntimeProvisioner({
      root: join(workdir(), "a"),
      fetcher: redirect("https://cdn.example.test/blob"),
    });
    await expect(ok.provision(plan, approve(plan))).resolves.toMatchObject({ version: "1.2.3" });
    const downgrade = new RuntimeProvisioner({
      root: join(workdir(), "b"),
      fetcher: redirect("http://cdn.example.test/blob"),
    });
    await expect(downgrade.provision(plan, approve(plan))).rejects.toThrow("non-https");
  });

  it("refuses archives that traverse or link outside the runtime directory", async () => {
    for (const [label, bytes] of [
      [
        "traversal",
        (() => {
          const dir = workdir();
          mkdirSync(join(dir, "sub"));
          writeFileSync(join(dir, "evil.txt"), "x");
          const file = join(dir, "t.tgz");
          createSync({ gzip: true, file, cwd: join(dir, "sub"), preservePaths: true }, [
            "../evil.txt",
          ]);
          return readFileSync(file);
        })(),
      ],
      ["absolute link", tgz({ "p/bin/tool": "x", "p/escape": "->/etc/passwd" })],
      ["relative link", tgz({ "p/bin/tool": "x", "p/escape": "->../../../outside" })],
      ["chained link", tgz({ "p/loop": "->.", "p/bin/tool": "x", "p/bin/escape": "->../loop/.." })],
    ] as const) {
      const plan = downloadPlan(bytes);
      const root = join(workdir(), "r");
      const provisioner = new RuntimeProvisioner({
        root,
        fetcher: server({ [URL_A]: bytes }).fetcher,
      });
      await expect(provisioner.provision(plan, approve(plan)), label).rejects.toThrow(
        /Unsafe archive path|escapes the runtime directory|outside its directory/u,
      );
      expect(readdirSync(root), label).toEqual([]);
    }
  });
});

describe("atomic replacement and cancellation", () => {
  it("provision cancellation preserves the previous runtime", async () => {
    const first = tgz({ "p/bin/tool": "#!/bin/sh\necho old\n", "p/old.txt": "old" });
    const second = tgz({ "p/bin/tool": "#!/bin/sh\necho new\n", "p/new.txt": "new" });
    const url2 = "https://dist.example.test/runtime-b.tgz";
    const planOld = downloadPlan(first);
    const planNew = downloadPlan(second, url2);
    const root = join(workdir(), "r");
    const controller = new AbortController();
    const provisioner = new RuntimeProvisioner({
      root,
      fetcher: server(
        { [URL_A]: first, [url2]: second },
        {
          before: (url) => {
            if (url === url2) controller.abort();
          },
        },
      ).fetcher,
    });
    const old = await provisioner.provision(planOld, approve(planOld));
    await expect(
      provisioner.provision(planNew, approve(planNew), controller.signal),
    ).rejects.toThrow(/abort/iu);
    expect(provisioner.installed()).toEqual([old]);
    expect(readFileSync(join(old.directory, "old.txt"), "utf8")).toBe("old");
    expect(existsSync(join(old.directory, "new.txt"))).toBe(false);
    expect(readdirSync(root)).toEqual(["tool"]);
  });

  it("replaces an installed runtime atomically on success and is idempotent for the same plan", async () => {
    const first = tgz({ "p/bin/tool": "#!/bin/sh\necho old\n", "p/old.txt": "old" });
    const second = tgz({ "p/bin/tool": "#!/bin/sh\necho new\n", "p/new.txt": "new" });
    const url2 = "https://dist.example.test/runtime-b.tgz";
    const served = server({ [URL_A]: first, [url2]: second });
    const provisioner = new RuntimeProvisioner({
      root: join(workdir(), "r"),
      fetcher: served.fetcher,
    });
    const planOld = downloadPlan(first);
    const planNew = downloadPlan(second, url2);
    await provisioner.provision(planOld, approve(planOld));
    await provisioner.provision(planOld, approve(planOld));
    expect(served.calls).toEqual([URL_A]);
    const replaced = await provisioner.provision(planNew, approve(planNew));
    expect(existsSync(join(replaced.directory, "old.txt"))).toBe(false);
    expect(readFileSync(join(replaced.directory, "new.txt"), "utf8")).toBe("new");
    expect(replaced.planDigest).toBe(planDigest(planNew));
  });

  it("a plan that does not produce its entry is never published", async () => {
    const bytes = tgz({ "p/lib/only.txt": "x" });
    const plan = downloadPlan(bytes);
    const root = join(workdir(), "r");
    const provisioner = new RuntimeProvisioner({
      root,
      fetcher: server({ [URL_A]: bytes }).fetcher,
    });
    await expect(provisioner.provision(plan, approve(plan))).rejects.toThrow("declared entry");
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("npm adapter", () => {
  const registry = "https://registry.example.test";
  const postinstallMarker = join(workdir(), "postinstall-ran");
  const bytes = tgz({
    "package/package.json": JSON.stringify({
      name: "@scope/tool",
      version: "2.0.0",
      scripts: { postinstall: `touch ${postinstallMarker}` },
    }),
    "package/bin/tool": "#!/bin/sh\n",
  });
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const plan = (digest = integrity) =>
    parseProvisionPlan({
      kind: "npmtool",
      version: "2.0.0",
      entry: "node_modules/@scope/tool/bin/tool",
      steps: [
        {
          adapter: "npm",
          registry,
          name: "@scope/tool",
          version: "2.0.0",
          integrity: digest,
          size: bytes.length,
          path: "node_modules/@scope/tool",
        },
      ],
    });

  it("installs the verified tarball only, with no lifecycle script and no dependency resolution", async () => {
    const served = server({ [`${registry}/@scope/tool/-/tool-2.0.0.tgz`]: bytes });
    const provisioner = new RuntimeProvisioner({
      root: join(workdir(), "r"),
      fetcher: served.fetcher,
    });
    const p = plan();
    const installed = await provisioner.provision(p, approve(p));
    expect(
      readFileSync(join(installed.directory, "node_modules/@scope/tool/package.json"), "utf8"),
    ).toContain("postinstall");
    expect(existsSync(postinstallMarker)).toBe(false);
    expect(served.calls).toEqual([`${registry}/@scope/tool/-/tool-2.0.0.tgz`]);
  });

  it("rejects a tarball whose sha512 differs from the pinned integrity", async () => {
    const forged = `sha512-${createHash("sha512").update("other").digest("base64")}`;
    const p = plan(forged);
    const provisioner = new RuntimeProvisioner({
      root: join(workdir(), "r"),
      fetcher: server({ [`${registry}/@scope/tool/-/tool-2.0.0.tgz`]: bytes }).fetcher,
    });
    await expect(provisioner.provision(p, approve(p))).rejects.toThrow("pinned digest");
  });
});

const gitPlan = (commit: string) =>
  parseProvisionPlan({
    kind: "gittool",
    version: "0.1.0",
    entry: "bin/tool",
    steps: [{ adapter: "git", url: "https://git.example.test/tool.git", commit, path: "." }],
  });
const mirror = (dir: string) => [
  `url.file://${dir}.insteadOf=https://git.example.test/tool.git`,
  "protocol.file.allow=always",
];

describe("git adapter", () => {
  function repository() {
    const dir = workdir();
    const run = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"] ?? "",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.test",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.test",
        },
      }).trim();
    run("init", "--quiet", "-b", "main");
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin/tool"), "#!/bin/sh\n", { mode: 0o755 });
    run("add", ".");
    run("commit", "--quiet", "-m", "one");
    return { dir, commit: run("rev-parse", "HEAD") };
  }

  it("checks out exactly the pinned commit without .git metadata", async () => {
    const { dir, commit } = repository();
    const provisioner = new RuntimeProvisioner({
      root: join(workdir(), "r"),
      gitConfig: mirror(dir),
    });
    const p = gitPlan(commit);
    const installed = await provisioner.provision(p, approve(p));
    expect(existsSync(join(installed.directory, ".git"))).toBe(false);
    expect(lstatSync(installed.entry).isFile()).toBe(true);
  });

  it("fails for an unknown commit and refuses non-https transports by default", async () => {
    const { dir } = repository();
    const missing = gitPlan("0123456789abcdef0123456789abcdef01234567");
    const root = join(workdir(), "r");
    const mirrored = new RuntimeProvisioner({ root, gitConfig: mirror(dir) });
    await expect(mirrored.provision(missing, approve(missing))).rejects.toThrow(
      "Provisioning command failed",
    );
    const strict = new RuntimeProvisioner({
      root,
      gitConfig: [`url.file://${dir}.insteadOf=https://git.example.test/tool.git`],
    });
    const p = gitPlan(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim(),
    );
    await expect(strict.provision(p, approve(p))).rejects.toThrow("Provisioning command failed");
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("script adapter", () => {
  const SCRIPT_URL = "https://dist.example.test/install.sh";
  const plan = (script: Buffer, extra: { timeoutMs?: number; args?: string[] } = {}) =>
    parseProvisionPlan({
      kind: "scripted",
      version: "1.0.0",
      entry: "bin/tool",
      steps: [
        {
          adapter: "script",
          script: { url: SCRIPT_URL, sha256: sha256(script), size: script.length },
          interpreter: "sh",
          args: extra.args ?? [],
          timeoutMs: extra.timeoutMs ?? 120_000,
          produces: ["bin/tool"],
        },
      ],
    });

  it("runs only the digest-pinned script, in the runtime directory, with a scrubbed environment", async () => {
    process.env["SYPI_TEST_PARENT_SECRET"] = "parent-secret-value";
    try {
      const script = Buffer.from(
        '#!/bin/sh\nmkdir -p "$SYPI_PROVISION_DEST/bin"\nprintf "#!/bin/sh\\n" > "$SYPI_PROVISION_DEST/bin/tool"\nenv > "$SYPI_PROVISION_DEST/env.txt"\npwd > "$SYPI_PROVISION_DEST/cwd.txt"\n',
      );
      const p = plan(script);
      const provisioner = new RuntimeProvisioner({
        root: join(workdir(), "r"),
        fetcher: server({ [SCRIPT_URL]: script }).fetcher,
      });
      const installed = await provisioner.provision(p, approve(p));
      const env = readFileSync(join(installed.directory, "env.txt"), "utf8");
      expect(env).not.toContain("parent-secret-value");
      expect(env).toContain("PATH=/usr/bin:/bin:/usr/sbin:/sbin");
      expect(readFileSync(join(installed.directory, "cwd.txt"), "utf8").trim()).toMatch(
        /\/\.staging-[^/]+\/runtime$/u,
      );
    } finally {
      delete process.env["SYPI_TEST_PARENT_SECRET"];
    }
  });

  it("never executes a script whose bytes differ from the pin", async () => {
    const pinned = Buffer.from("#!/bin/sh\nexit 0\n");
    const marker = join(workdir(), "ran");
    const swapped = Buffer.from(`#!/bin/sh\ntouch ${marker}\n`);
    const p = plan(pinned);
    const provisioner = new RuntimeProvisioner({
      root: join(workdir(), "r"),
      fetcher: server({ [SCRIPT_URL]: swapped }).fetcher,
    });
    await expect(provisioner.provision(p, approve(p))).rejects.toThrow(/pinned (size|digest)/u);
    expect(existsSync(marker)).toBe(false);
  });

  it("kills a script at its timeout and publishes nothing when it fails or under-delivers", async () => {
    const root = join(workdir(), "r");
    for (const [body, pattern] of [
      ["sleep 30\n", "Provisioning command failed"],
      ["exit 3\n", "exit 3"],
      ["exit 0\n", "did not produce"],
    ] as const) {
      const script = Buffer.from(`#!/bin/sh\n${body}`);
      // Only the script that hangs may run out of time.
      const p = plan(script, body.startsWith("sleep") ? { timeoutMs: 1000 } : {});
      const provisioner = new RuntimeProvisioner({
        root,
        fetcher: server({ [SCRIPT_URL]: script }).fetcher,
      });
      await expect(provisioner.provision(p, approve(p))).rejects.toThrow(pattern);
    }
    expect(readdirSync(root)).toEqual([]);
  }, 30_000);
});

describe("plan validation and disclosure", () => {
  const base = {
    kind: "tool",
    version: "1.0.0",
    entry: "bin/tool",
    steps: [
      {
        adapter: "download",
        artifact: { url: URL_A, sha256: "a".repeat(64), size: 10 },
        archive: "tgz",
        stripComponents: 0,
        path: ".",
      },
    ],
  };
  it("rejects unpinned or unsafe plans", () => {
    const withStep = (patch: Record<string, unknown>) => ({
      ...base,
      steps: [{ ...base.steps[0], ...patch }],
    });
    expect(() =>
      parseProvisionPlan(
        withStep({ artifact: { url: "http://x.test/a", sha256: "a".repeat(64), size: 1 } }),
      ),
    ).toThrow("https");
    expect(() =>
      parseProvisionPlan(withStep({ artifact: { url: URL_A, sha256: "ABC", size: 1 } })),
    ).toThrow("digest");
    expect(() => parseProvisionPlan(withStep({ path: "../out" }))).toThrow("relative path");
    expect(() => parseProvisionPlan({ ...base, entry: "/bin/sh" })).toThrow("relative path");
    expect(() => parseProvisionPlan({ ...base, extra: true })).toThrow("fields");
    expect(() =>
      parseProvisionPlan({
        ...base,
        steps: [{ adapter: "git", url: "https://h.test/r", commit: "abc123", path: "." }],
      }),
    ).toThrow("40-hex");
  });
  it("changes the approval digest when any pin changes and discloses every host and script", () => {
    const plan = parseProvisionPlan(base);
    const changed = parseProvisionPlan({
      ...base,
      steps: [
        { ...base.steps[0], artifact: { ...base.steps[0]?.artifact, sha256: "b".repeat(64) } },
      ],
    });
    expect(planDigest(plan)).not.toBe(planDigest(changed));
    expect(describePlan(plan).join("\n")).toContain(URL_A);
    const scripted = parseProvisionPlan({
      ...base,
      steps: [
        {
          adapter: "script",
          script: { url: "https://s.test/i.sh", sha256: "c".repeat(64), size: 5 },
          interpreter: "sh",
          args: ["--flag"],
          timeoutMs: 5000,
          produces: ["bin/tool"],
        },
      ],
    });
    const text = describePlan(scripted).join("\n");
    expect(text).toContain("RUN a script with your user authority");
    expect(text).toContain("https://s.test/i.sh");
    expect(text).toContain(`"--flag"`);
  });
});

const catalogEntry = (platform: string, version: string) => ({
  platform,
  plan: {
    kind: "rg",
    version,
    entry: "rg",
    steps: [
      {
        adapter: "download",
        artifact: {
          url: `https://n.test/${version}-${platform}.tgz`,
          sha256: "d".repeat(64),
          size: 9,
        },
        archive: "tgz",
        stripComponents: 1,
        path: ".",
      },
    ],
  },
});

describe("managed runtime planning", () => {
  const catalog = parseRuntimeCatalog([
    catalogEntry("darwin-arm64", "22.1.0"),
    catalogEntry("darwin-arm64", "22.10.0"),
    catalogEntry("darwin-arm64", "24.0.0"),
    catalogEntry("linux-x64", "22.10.0"),
  ]);
  it("picks the highest pinned version in range per platform and skips satisfied requirements", () => {
    const need = [{ kind: "rg", range: "22.x", managed: true }];
    expect(
      planManagedRuntimes(need, catalog, "darwin-arm64", []).plans.map((p) => p.version),
    ).toEqual(["22.10.0"]);
    expect(
      planManagedRuntimes(need, catalog, "darwin-arm64", [{ kind: "rg", version: "22.3.0" }]).plans,
    ).toEqual([]);
    const missing = planManagedRuntimes(
      [{ kind: "python", range: "3.x", managed: true }],
      catalog,
      "darwin-arm64",
      [],
    );
    expect(missing.unavailable).toEqual(["python 3.x on darwin-arm64"]);
    expect(planManagedRuntimes(need, catalog, "win32-x64", []).unavailable).toHaveLength(1);
    expect(
      planManagedRuntimes(
        [{ kind: "rg", range: "22.x", managed: false }],
        catalog,
        "win32-x64",
        [],
      ),
    ).toMatchObject({ plans: [], unavailable: [] });
  });
  it("never provisions node, and exposes only satisfied managed entries to the package", () => {
    expect(
      planManagedRuntimes(
        [{ kind: "node", range: "^24.0.0", managed: true }],
        catalog,
        "darwin-arm64",
        [],
      ),
    ).toMatchObject({ plans: [], unavailable: [] });
    const installed = [
      {
        kind: "rg",
        version: "22.3.0",
        directory: "/r/rg/22.3.0",
        entry: "/r/rg/22.3.0/rg",
        planDigest: "sha256:x",
      },
      {
        kind: "rg",
        version: "24.1.0",
        directory: "/r/rg/24.1.0",
        entry: "/r/rg/24.1.0/rg",
        planDigest: "sha256:y",
      },
      {
        kind: "node",
        version: "99.0.0",
        directory: "/r/node",
        entry: "/r/node/bin/node",
        planDigest: "sha256:z",
      },
    ];
    expect(installedRuntimeVersions(installed)).toEqual({ rg: "24.1.0" });
    expect(
      managedRuntimeEnvironment(
        [
          { kind: "rg", range: "22.x", managed: true },
          { kind: "rg", range: "30.x", managed: true },
          { kind: "node", range: "99.x", managed: true },
        ],
        installed,
      ),
    ).toEqual({ SYPI_MANAGED_RUNTIMES: JSON.stringify({ rg: "/r/rg/22.3.0/rg" }) });
    expect(
      managedRuntimeEnvironment([{ kind: "rg", range: "22.x", managed: false }], installed),
    ).toEqual({});
  });
  it("bundles runtime pins for darwin-arm64 and linux-x64", () => {
    expect(BUNDLED_RUNTIME_CATALOG.map((entry) => entry.platform).toSorted()).toEqual([
      "darwin-arm64",
      "linux-x64",
    ]);
  });
  it("rejects duplicate catalog pins", () => {
    expect(() =>
      parseRuntimeCatalog([
        catalogEntry("darwin-arm64", "22.1.0"),
        catalogEntry("darwin-arm64", "22.1.0"),
      ]),
    ).toThrow("Duplicate");
  });
});
