import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginHostDialogAsk } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  clearRunEditFormat,
  setRunEditFormat,
} from "../../../../packages/runtime/src/tools/edit-formats/index.ts";
import {
  createEnvFileGate,
  type EnvFileGate,
  isEnvFile,
  openEnvFileStore,
  type EnvFileAnswer,
  type EnvFileStore,
  type EnvFilesMode,
} from "../../../../packages/runtime/src/tools/env-files.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A person who gives the queued replies in order and records every card shown. */
function person(...replies: string[]) {
  const cards: PluginHostDialogAsk[] = [];
  const ask = async (spec: PluginHostDialogAsk) => {
    cards.push(spec);
    const reply = replies.shift() ?? "unavailable";
    if (reply === "cancelled") return "cancelled" as const;
    if (reply === "unavailable" || reply === "skipped")
      return { outcome: reply, selected: [], text: null } as const;
    return { outcome: "answered", selected: [reply], text: null } as const;
  };
  return { cards, ask };
}

const memoryStore = (initial: EnvFileAnswer | null = null): EnvFileStore => {
  let answer = initial;
  return { read: () => answer, write: (next) => void (answer = next) };
};

const gateFor = (
  replies: string[],
  options: { mode?: EnvFilesMode; store?: EnvFileStore; asking?: boolean } = {},
) => {
  const asked = person(...replies);
  const store = options.store ?? memoryStore();
  const gate = createEnvFileGate({
    ...(options.asking === false ? {} : { ask: asked.ask }),
    mode: () => options.mode ?? "ask",
    store: () => store,
  });
  return { gate, store, cards: asked.cards };
};

describe("isEnvFile", () => {
  it("names dotenv files but not templates", () => {
    for (const name of [".env", ".env.local", ".env.production", "prod.env", "a/b/.ENV"])
      expect(isEnvFile(`/w/${name}`), name).toBe(true);
    for (const name of [
      ".env.example",
      ".env.sample",
      ".env.template",
      ".env.dist",
      "prod.env.example",
      "env.txt",
      "environment",
      "id_rsa.pub",
      "config.json",
      "docker/config.json",
      "keys.ts",
      "dotenv.md",
    ])
      expect(isEnvFile(`/w/${name}`), name).toBe(false);
  });

  it("names credential and key files", () => {
    for (const name of [
      ".envrc",
      ".netrc",
      ".npmrc",
      ".pypirc",
      ".docker/config.json",
      ".kube/config",
      "kubeconfig",
      "id_ed25519",
      "tls/server.key",
      "cert.PEM",
    ])
      expect(isEnvFile(`/w/${name}`), name).toBe(true);
  });
});

describe("the gate", () => {
  it("lets a Yes through once and asks again next time", async () => {
    const { gate, cards } = gateFor(["Yes", "Yes"]);
    expect(await gate.check("/w/.env")).toBeUndefined();
    expect(await gate.check("/w/.env")).toBeUndefined();
    expect(cards).toHaveLength(2);
  });

  it.each([
    ["inside the workspace, from there", "/w/deploy/prod/.env", "deploy/prod/.env"],
    ["outside it, whole", "/w-other/.env", "/w-other/.env"],
    ["with a hidden character, written out", "/w/a\u202Eb/.env", "a\u27E8U+202E\u27E9b/.env"],
  ])("names the file %s", async (_, path, shown) => {
    const asked = person("Yes");
    const gate = createEnvFileGate({ ...asked, workspace: "/w", mode: () => "ask" });
    await gate.check(path);
    expect(asked.cards[0]?.message).toBe(
      `The agent wants to open ${shown}, which may hold secrets.`,
    );
  });

  it("shows all of a path too long for one card before it can be opened", async () => {
    const path = `/other/${"long-folder-name/".repeat(120)}.env`;
    const cards: PluginHostDialogAsk[] = [];
    const gate = createEnvFileGate({
      workspace: "/w",
      mode: () => "ask",
      ask: async (spec) => {
        cards.push(spec);
        const more = spec.dialog === "confirm";
        const selected = [more ? "Show the rest" : "Yes"];
        return { outcome: "answered", selected, text: null, confirmed: more };
      },
    });
    expect(await gate.check(path)).toBeUndefined();
    const text = cards.map((card) => card.title.replace(/\n\(part .*\)$/u, "")).join("");
    expect(text).toContain(path);
    expect(cards.filter((card) => card.dialog === "select")).toEqual(cards.slice(-1));
  });

  it("offers exactly Yes, No, Always and Never", async () => {
    const { gate, cards } = gateFor(["Yes"]);
    await gate.check("/w/.env");
    expect(cards[0]?.dialog).toBe("select");
    expect(cards[0]?.options?.map((option) => option.label)).toEqual([
      "Yes",
      "No",
      "Always",
      "Never",
    ]);
  });

  it("refuses a No for that call only", async () => {
    const { gate, cards } = gateFor(["No", "Yes"]);
    expect(await gate.check("/w/.env")).toContain("refused");
    expect(await gate.check("/w/.env")).toBeUndefined();
    expect(cards).toHaveLength(2);
  });

  it("asks again after the first part of a long question was refused or dismissed", async () => {
    const { gate, cards } = gateFor(["No", "skipped", "No"]);
    const path = `/other/${"long-folder-name/".repeat(120)}.env`;
    expect(await gate.check(path)).toContain("the user refused this secret file");
    expect(await gate.check(path)).toContain("which was not given");
    expect(await gate.check("/w/.env")).toContain("the user refused this secret file");
    expect(cards).toHaveLength(3);
  });

  it("remembers Always, for a fresh gate too, and stops asking", async () => {
    const { gate, store, cards } = gateFor(["Always"]);
    expect(await gate.check("/w/.env")).toBeUndefined();
    expect(await gate.check("/w/.env.local")).toBeUndefined();
    expect(cards).toHaveLength(1);
    const fresh = gateFor([], { store });
    expect(await fresh.gate.check("/w/.env")).toBeUndefined();
    expect(fresh.cards).toHaveLength(0);
  });

  it("remembers Never, refuses with the way back, and stops asking", async () => {
    const { gate, store, cards } = gateFor(["Never"]);
    expect(await gate.check("/w/.env")).toContain("permissions.envFiles");
    expect(await gate.check("/w/.env")).toContain("Never");
    expect(cards).toHaveLength(1);
    const fresh = gateFor(["Yes"], { store });
    expect(await fresh.gate.check("/w/.env")).toContain("Never");
    expect(fresh.cards).toHaveLength(0);
  });

  it("skips the question for allow and deny, which win over a remembered answer", async () => {
    const allow = gateFor([], { mode: "allow", store: memoryStore("never") });
    expect(await allow.gate.check("/w/.env")).toBeUndefined();
    const deny = gateFor([], { mode: "deny", store: memoryStore("always") });
    expect(await deny.gate.check("/w/.env")).toContain("deny");
    expect(allow.cards.length + deny.cards.length).toBe(0);
  });

  it("does not ask about templates or ordinary files", async () => {
    const { gate, cards } = gateFor([]);
    expect(await gate.check("/w/.env.example")).toBeUndefined();
    expect(await gate.check("/w/readme.md")).toBeUndefined();
    expect(cards).toHaveLength(0);
  });

  it("refuses, naming the setting, when nobody can answer", async () => {
    for (const reply of ["unavailable", "skipped", "cancelled"] as const) {
      const { gate, store } = gateFor([reply]);
      const reason = await gate.check("/w/.env");
      expect(reason, reply).toContain("needs the user's approval");
      expect(reason, reply).toContain("permissions.envFiles");
      expect(store.read(), reply).toBeNull();
    }
    const noClient = gateFor([], { asking: false });
    expect(await noClient.gate.check("/w/.env")).toContain("permissions.envFiles");
  });

  it("refuses an answer it does not know", async () => {
    const { gate } = gateFor(["Maybe"]);
    expect(await gate.check("/w/.env")).toContain("needs the user's approval");
  });

  it("shows one card at a time and spares the rest once Always is answered", async () => {
    const { gate, cards } = gateFor(["Always"]);
    const results = await Promise.all([
      gate.check("/w/.env"),
      gate.check("/w/.env.local"),
      gate.check("/w/a.env"),
    ]);
    expect(results).toEqual([undefined, undefined, undefined]);
    expect(cards).toHaveLength(1);
  });
});

describe("the remembered answer on disk", () => {
  it("survives a restart and rejects anything but an answer", () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-env-store-"));
    cleanups.push(() => rmSync(temporary, { recursive: true, force: true }));
    const state = join(temporary, "state");
    const workspace = join(temporary, "workspace");
    mkdirSync(state, { mode: 0o700 });
    mkdirSync(workspace);
    chmodSync(state, 0o700);
    const first = openEnvFileStore(state, workspace);
    expect(first.read()).toBeNull();
    first.write("never");
    expect(openEnvFileStore(state, workspace).read()).toBe("never");
    first.write("always");
    expect(openEnvFileStore(state, workspace).read()).toBe("always");
  });
});

const revisionOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

async function fixture(gate: EnvFileGate) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-env-tools-"));
  const root = join(temporary, "workspace");
  mkdirSync(root);
  writeFileSync(join(root, ".env"), "TOKEN=abc\n");
  writeFileSync(join(root, ".env.example"), "TOKEN=\n");
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "submission",
  };
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  await journal.admit({ scope, payload: { message: "go" } });
  const execution = { profileId: "p", runId: "env-run", generation: "g", configRevision: "c" };
  const tools = await createManagedFileTools({
    root,
    scope,
    journal,
    execution,
    envFiles: gate,
    policy: { grants: [{ id: "g", directory: ".", operations: ["read", "edit", "write"] }] },
    originalStore: createOriginalStore({ directory: join(temporary, "originals"), scope, journal }),
    owner: {
      requestEdit: async () => undefined,
      requestWrite: async () => undefined,
      isRevokedNow: () => false,
      isRevoked: () => false,
    },
  });
  cleanups.push(async () => {
    clearRunEditFormat(execution.runId);
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  });
  let n = 0;
  return { tools, id: () => `call-${(n += 1)}` };
}

const everywhere = { query: "TOKEN", excludes: [], maxResults: 10, maxFiles: 10, maxBytes: 4096 };

describe("the file tools", () => {
  it("read a dotenv file only after a Yes, and a template without asking", async () => {
    const { gate, cards } = gateFor(["Yes", "No"]);
    const { tools, id } = await fixture(gate);
    expect(await tools.read({ callId: id(), path: ".env" })).toMatchObject({
      status: "completed",
    });
    expect(await tools.read({ callId: id(), path: ".env" })).toMatchObject({
      status: "rejected",
    });
    expect(await tools.read({ callId: id(), path: ".env.example" })).toMatchObject({
      status: "completed",
    });
    expect(cards).toHaveLength(2);
  });

  it("refuse a dotenv write and edit the same way, before touching the file", async () => {
    const { gate, cards } = gateFor(["No", "No"]);
    const { tools, id } = await fixture(gate);
    expect(
      await tools.write?.({
        callId: id(),
        path: ".env.local",
        mode: "create",
        expectedRevision: null,
        content: "A=1\n",
      }),
    ).toMatchObject({ status: "rejected" });
    expect(
      await tools.edit({
        callId: id(),
        path: ".env",
        expectedRevision: revisionOf("TOKEN=abc\n"),
        replacement: "TOKEN=x\n",
      }),
    ).toMatchObject({ status: "rejected" });
    expect(cards).toHaveLength(2);
  });

  it("refuse without asking once Never is remembered", async () => {
    const { gate, cards } = gateFor([], { store: memoryStore("never") });
    const { tools, id } = await fixture(gate);
    expect(await tools.read({ callId: id(), path: ".env" })).toMatchObject({
      status: "rejected",
    });
    expect(cards).toHaveLength(0);
  });

  it("pass over a refused secret file and search the rest", async () => {
    const { gate } = gateFor(["No"]);
    const { tools, id } = await fixture(gate);
    // ".env" sorts before ".env.example", which needs no question.
    expect(await tools.workspaceSearch?.({ callId: id(), ...everywhere })).toMatchObject({
      status: "completed",
      truncated: false,
      matches: [{ path: ".env.example" }],
    });
  });

  it("leave the time a person takes to answer out of the search's deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    cleanups.push(() => void vi.useRealTimers());
    const { tools, id } = await fixture({
      check: async () => {
        await vi.advanceTimersByTimeAsync(60_000);
        return undefined;
      },
    });
    expect(await tools.workspaceSearch?.({ callId: id(), ...everywhere })).toMatchObject({
      status: "completed",
      matches: [{ path: ".env" }, { path: ".env.example" }],
    });
  });

  it("ask about a dotenv file named inside a patch set", async () => {
    const { gate, cards } = gateFor(["No"]);
    const { tools, id } = await fixture(gate);
    setRunEditFormat("env-run", "patchset");
    const result = await tools.edit({
      callId: id(),
      path: ".env.example",
      expectedRevision: revisionOf("TOKEN=\n"),
      replacement: ["*** Begin Patch", "*** Add File: prod.env", "+A=1", "*** End Patch"].join(
        "\n",
      ),
    });
    expect(result).toMatchObject({ status: "rejected" });
    expect(cards).toHaveLength(1);
  });
});

it("opens no further secret-file card once one was withdrawn", async () => {
  const ask = vi.fn<() => Promise<"cancelled">>(() => Promise.resolve("cancelled"));
  const gate = createEnvFileGate({ mode: () => "ask", ask });
  expect(await gate.check(".env")).toBeDefined();
  expect(await gate.check(".env.local")).toBeDefined();
  expect(ask).toHaveBeenCalledTimes(1);
});
