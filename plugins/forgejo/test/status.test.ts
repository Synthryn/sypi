import { afterEach, describe, expect, it } from "vitest";
import { SHA } from "./fixtures.ts";
import { createHarness, type Harness, type Options } from "./harness.ts";
import { API, CHECKOUT, forgeRoutes } from "./routes.ts";
import { json } from "./server.ts";

const all: Harness[] = [];
afterEach(async () => {
  await Promise.all(all.splice(0).map((h) => h.cleanup()));
});
const start = async (options: Options = {}) => {
  const h = await createHarness({ routes: forgeRoutes(), git: CHECKOUT, ...options });
  all.push(h);
  return h;
};
const statusRequests = (h: Harness) =>
  h.server.seen.filter((entry) => entry.path === `${API}/commits/${SHA}/status`).length;

describe("the status line segment", () => {
  it("shows the checks of HEAD as a toned chip when a run settles", async () => {
    const h = await start();
    await h.settled();
    expect(h.status()).toEqual({
      kind: "badges",
      nodeId: "status",
      items: [{ label: "ci failing", tone: "danger" }],
    });
  });

  it("reads only on events: a settle, a command or the status word, never on a timer", async () => {
    const h = await start();
    expect(statusRequests(h)).toBe(0);
    await h.settled();
    expect(statusRequests(h)).toBe(1);
    await h.command("pulls");
    expect(statusRequests(h)).toBe(2);
    await h.command("status");
    expect(statusRequests(h)).toBe(3);
    expect(h.texts()).toContain("ci failing");
  });

  it("publishes again only when the chip changes", async () => {
    const h = await start();
    await h.settled();
    const published = h.published.length;
    await h.settled();
    expect(h.published.length).toBe(published);
    h.server.routes[`GET ${API}/commits/${SHA}/status`] = json({
      state: "success",
      statuses: [{ id: 1, status: "success", context: "ci / build", description: "" }],
    });
    await h.settled();
    expect(h.status()).toMatchObject({ items: [{ label: "ci passing", tone: "success" }] });
  });

  it("counts every state when the status mode asks for it", async () => {
    const h = await start();
    h.configure({ status: "counts" });
    await h.settled();
    expect(h.status()).toMatchObject({
      items: [{ label: "ci 1 passing · 1 failing · 1 running" }],
    });
  });

  it("takes its label, words and tones from the settings", async () => {
    const h = await start();
    h.configure({
      statusLabel: "forge",
      statusWords: { failure: "red" },
      statusTones: { failure: "warning" },
    });
    await h.settled();
    expect(h.status()).toMatchObject({ items: [{ label: "forge red", tone: "warning" }] });
  });

  it("is plain text when the client draws no badges, and for the neutral tone", async () => {
    const plain = await start({ drawn: { badges: false } });
    await plain.settled();
    expect(plain.status()).toEqual({ kind: "text", nodeId: "status", text: "ci failing" });
    const neutral = await start();
    neutral.configure({ statusTones: { failure: "neutral" } });
    await neutral.settled();
    expect(neutral.status()).toEqual({ kind: "text", nodeId: "status", text: "ci failing" });
  });

  it("stays hidden when the status is off or a settle is not allowed to read", async () => {
    const off = await start();
    off.configure({ status: "off" });
    await off.settled();
    expect(off.status()).toBeUndefined();
    expect(statusRequests(off)).toBe(0);
    const quiet = await start();
    quiet.configure({ statusOnSettle: false });
    await quiet.settled();
    expect(statusRequests(quiet)).toBe(0);
    await quiet.command("status");
    expect(statusRequests(quiet)).toBe(1);
  });

  it("hides when there is nothing to report: no checks, no HEAD, another host, an error", async () => {
    const none = await start();
    await none.settled();
    none.server.routes[`GET ${API}/commits/${SHA}/status`] = json({ state: "", statuses: [] });
    await none.settled();
    expect(none.status()).toMatchObject({ kind: "text", text: "" });
    const detached = await start({ git: { ...CHECKOUT, refs: {} } });
    await detached.settled();
    expect(detached.status()).toBeUndefined();
    const elsewhere = await start({
      git: { ...CHECKOUT, config: '[remote "origin"]\n\turl = git@other.example:acme/app.git\n' },
    });
    await elsewhere.settled();
    expect(elsewhere.status()).toBeUndefined();
    const failing = await start();
    await failing.settled();
    failing.server.routes[`GET ${API}/commits/${SHA}/status`] = json(
      { message: "token expired" },
      401,
    );
    await failing.settled();
    expect(failing.status()).toMatchObject({ kind: "text", text: "" });
  });

  it("finds HEAD in packed refs and in a detached HEAD", async () => {
    const packed = await start({
      git: { ...CHECKOUT, refs: {}, packed: `# pack-refs\n${SHA} refs/heads/feature/x\n` },
    });
    await packed.settled();
    expect(packed.status()).toMatchObject({ items: [{ label: "ci failing" }] });
    const detached = await start({ git: { ...CHECKOUT, head: `${SHA}\n`, refs: {} } });
    await detached.settled();
    expect(detached.status()).toMatchObject({ items: [{ label: "ci failing" }] });
  });

  it("does not read for a package that is not configured", async () => {
    const h = await start({ settings: () => null });
    await h.settled();
    expect(h.server.seen).toEqual([]);
    expect(h.status()).toBeUndefined();
  });
});
