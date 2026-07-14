import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { BGE_SMALL_DIM, hashEmbedder } from "./embed.ts";
import { GLOBAL_NAMESPACE, InMemoryStore, SqliteVecStore } from "./store.ts";
import extension, {
  formatInjection,
  lastUserText,
  LIST_LIMIT,
  MEMORY_MARKER,
  type MemoryDeps,
  namespacesFor,
  opAdd,
  opForget,
  opList,
  opSearch,
  registerMemory,
  RETRIEVE_K,
  retrieve,
} from "./index.ts";

const FACTS = [
  "Deploy to production with the command make ship",
  "The database backup runs nightly via a cron job",
  "The frontend uses Tailwind for all component styling",
];

function memDeps(): MemoryDeps {
  return { store: new InMemoryStore(), embedder: hashEmbedder() };
}

async function seed(deps: MemoryDeps, cwd: string, scope?: "global"): Promise<string[]> {
  const ids: string[] = [];
  for (const fact of FACTS) ids.push((await opAdd(deps, cwd, fact, scope)).id);
  return ids;
}

describe("jardopi-memory embed", () => {
  it("is deterministic and 384-dim", async () => {
    const e = hashEmbedder();
    expect(e.dim).toBe(BGE_SMALL_DIM);
    const [a] = await e.embedDocuments(["hello world"]);
    const b = await e.embedQuery("hello world");
    expect(a).toEqual(b);
  });
});

describe("jardopi-memory InMemoryStore", () => {
  it("adds, searches by keyword, forgets, and isolates namespaces", async () => {
    const deps = memDeps();
    const ids = await seed(deps, "/repo/app");
    const hits = await opSearch(deps, "/repo/app", "how do I deploy to production", 3);
    expect(hits[0]?.text).toContain("Deploy to production");

    const first = ids[0];
    expect(first).toBeDefined();
    if (first !== undefined) {
      expect(opForget(deps, first)).toBe(true);
      const after = await opSearch(deps, "/repo/app", "how do I deploy to production", 3);
      expect(after.some((h) => h.text.includes("Deploy to production"))).toBe(false);
    }

    // A different project sees none of app's project-scoped notes.
    const other = await opSearch(deps, "/repo/other", "database backup", 3);
    expect(other).toHaveLength(0);
  });

  it("counts only the requested namespaces", async () => {
    const store = new InMemoryStore();
    const embedder = hashEmbedder();
    const deps = { store, embedder };
    await opAdd(deps, "/repo/app", "project note", undefined);
    await opAdd(deps, "/repo/app", "shared note", "global");
    expect(store.count(namespacesFor("/repo/app"))).toBe(2);
    expect(store.count([GLOBAL_NAMESPACE])).toBe(1);
  });
});

describe("jardopi-memory SqliteVecStore", () => {
  let dir: string;
  let store: SqliteVecStore;

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("does native cosine KNN with namespace isolation", async () => {
    dir = mkdtempSync(join(tmpdir(), "jardopi-mem-"));
    store = SqliteVecStore.open(join(dir, "memory.db"), BGE_SMALL_DIM);
    const embedder = hashEmbedder();
    const deps: MemoryDeps = { store, embedder };

    await seed(deps, "/repo/app");
    await opAdd(deps, "/repo/app", "Global fact: the org uses UTC everywhere", "global");

    const hits = await opSearch(deps, "/repo/app", "how do I deploy to production", 3);
    expect(hits[0]?.text).toContain("Deploy to production");
    expect(hits[0]?.score).toBeGreaterThan(0);

    // Second project shares only the global namespace.
    const other = store.search(namespacesFor("/repo/other"), await embedder.embedQuery("UTC"), 5);
    expect(other.every((h) => h.namespace === GLOBAL_NAMESPACE)).toBe(true);
    expect(other.some((h) => h.text.includes("UTC"))).toBe(true);

    expect(store.list(GLOBAL_NAMESPACE)).toHaveLength(1);
  });
});

describe("jardopi-memory context injection", () => {
  it("prepends only the top-k notes, marked", async () => {
    const deps = memDeps();
    // Five distinct facts, retrieval bounded to RETRIEVE_K.
    for (const fact of [...FACTS, "Logs ship to Datadog", "Secrets live in 1Password"]) {
      await opAdd(deps, "/repo/app", fact, undefined);
    }
    const hits = await retrieve(
      deps,
      "/repo/app",
      "deploy database frontend logs secrets",
      RETRIEVE_K,
    );
    expect(hits.length).toBeLessThanOrEqual(RETRIEVE_K);
    const body = formatInjection(hits);
    expect(body.startsWith(MEMORY_MARKER)).toBe(true);
    expect(body.split("\n- ")).toHaveLength(hits.length + 1);
  });

  it("returns nothing when the store is empty", async () => {
    const deps = memDeps();
    expect(await retrieve(deps, "/repo/app", "anything", RETRIEVE_K)).toHaveLength(0);
  });

  it("extracts the last user text from string and part content", () => {
    const messages: Array<{ role: string; content: unknown }> = [
      { role: "user", content: "first" },
      { role: "assistant", content: "reply" },
      { role: "user", content: [{ type: "text", text: "second" }] },
    ];
    expect(lastUserText(messages)).toBe("second");
  });
});

describe("jardopi-memory tool + hook wiring", () => {
  afterEach(() => {
    // no shared state
  });

  it("dispatches add/search/forget and injects via the context hook", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);

    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const savedId = (add.details as { id: string }).id;
    expect(savedId).toBeTruthy();
    await h.callTool("memory", { op: "add", text: FACTS[1] });

    const search = await h.callTool("memory", {
      op: "search",
      query: "how do I deploy to production",
    });
    expect(search.content[0]?.text).toContain("Deploy to production");

    // Context hook injects the relevant note ahead of the conversation.
    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "remind me how to deploy to production" }],
    })) as Array<{ messages: Array<{ content: string }> } | undefined>;
    expect(result?.messages[0]?.content.startsWith(MEMORY_MARKER)).toBe(true);
    expect(result?.messages).toHaveLength(2);

    const forget = await h.callTool("memory", { op: "forget", id: savedId });
    expect(forget.content[0]?.text).toContain("forgot");
  });

  it("errors on missing required args", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    const bad = await h.callTool("memory", { op: "add" });
    expect(bad.isError).toBe(true);
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});

describe("jardopi-memory opList", () => {
  it("merges project + global namespaces, newest first, capped at the limit", async () => {
    const deps = memDeps();
    const [proj, glob] = namespacesFor("/repo/app");
    expect(proj).toBeDefined();
    expect(glob).toBeDefined();
    if (proj === undefined || glob === undefined) return;
    const [vec] = await deps.embedder.embedDocuments(["seed"]);
    expect(vec).toBeDefined();
    if (vec === undefined) return;
    deps.store.add({ id: "a", namespace: proj, text: "oldest", createdAt: 1 }, vec);
    deps.store.add({ id: "b", namespace: glob, text: "middle", createdAt: 2 }, vec);
    deps.store.add({ id: "c", namespace: proj, text: "newest", createdAt: 3 }, vec);
    expect(opList(deps, "/repo/app", 2).map((n) => n.id)).toEqual(["c", "b"]);
    // A different project sees only the shared global note.
    expect(opList(deps, "/repo/other", 10).map((n) => n.id)).toEqual(["b"]);
  });
});

describe("jardopi-memory /memory command", () => {
  it("bare /memory lists a note saved via the memory tool (one shared store)", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const id = (add.details as { id: string }).id;
    await h.runCommand("memory");
    const shown = h.notifications.at(-1)?.message ?? "";
    expect(shown).toContain(id);
    expect(shown).toContain("Deploy to production");
  });

  it("bare /memory caps the recent list at LIST_LIMIT", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    for (let i = 0; i < LIST_LIMIT + 3; i += 1) {
      await h.callTool("memory", { op: "add", text: `note number ${i}` });
    }
    await h.runCommand("memory");
    const shown = h.notifications.at(-1)?.message ?? "";
    expect(shown.split("\n")).toHaveLength(LIST_LIMIT);
  });

  it("bare /memory on an empty store reports no memories", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    await h.runCommand("memory");
    expect(h.notifications.at(-1)?.message).toBe("no memories");
  });

  it("/memory <query> semantically searches the shared store", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    for (const fact of FACTS) await h.callTool("memory", { op: "add", text: fact });
    await h.runCommand("memory", "how do I deploy to production");
    expect(h.notifications.at(-1)?.message).toContain("Deploy to production");
  });

  it("/memory forget <id> deletes from the store the tool shares", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const id = (add.details as { id: string }).id;
    await h.runCommand("memory", `forget ${id}`);
    expect(h.notifications.at(-1)?.message).toBe(`forgot ${id}`);
    // The tool shares the same store — the note is gone from its search too.
    const search = await h.callTool("memory", { op: "search", query: "deploy to production" });
    expect(search.content[0]?.text).not.toContain("Deploy to production");
  });

  it("/memory forget with no id reports usage as an error", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    await h.runCommand("memory", "forget");
    expect(h.notifications.at(-1)?.level).toBe("error");
    expect(h.notifications.at(-1)?.message).toContain("usage");
  });

  it("/memory forget <unknown> reports no matching note", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    await h.runCommand("memory", "forget nope");
    expect(h.notifications.at(-1)?.message).toBe("no note with id nope");
  });
});
