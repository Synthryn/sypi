import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app, calls, cleanup, cluster, manifest, refusal, writes } from "./helpers.ts";

afterEach(cleanup);
const start = (config: Record<string, unknown> = {}, fixtures: Record<string, unknown> = {}) => {
  const { dir, kubectl } = cluster(fixtures);
  return { dir, ...app(dir, kubectl, config) };
};

describe("changes on an ordinary context", () => {
  it("restart, undo, scale and delete reach kubectl with the exact target", async () => {
    const h = start();
    await h.call("k8s.rollout", { action: "restart", name: "web", namespace: "apps" });
    await h.call("k8s.rollout", {
      action: "undo",
      name: "web",
      kind: "statefulset",
      toRevision: 4,
    });
    await h.call("k8s.scale", { name: "web", replicas: 5, namespace: "apps" });
    await h.call("k8s.delete_pod", { name: "web-1", namespace: "apps" });
    expect(writes(h.dir)).toEqual([
      ["rollout", "restart", "deployment/web", "--context=dev", "--namespace=apps"],
      ["rollout", "undo", "statefulset/web", "--context=dev", "--to-revision=4"],
      ["scale", "deployment/web", "--replicas=5", "--context=dev", "--namespace=apps"],
      ["delete", "pod", "web-1", "--context=dev", "--namespace=apps"],
    ]);
  });

  it("rollout status waits as long as the rolloutSeconds setting says", async () => {
    const h = start({ rolloutSeconds: 15 });
    const card = await h.call("k8s.rollout", { action: "status", name: "web" });
    expect(card.text).toBe("rollout ok");
    expect(calls(h.dir).at(-1)).toContain("--timeout=15s");
  });

  it("maxReplicas is a ceiling", async () => {
    const h = start({ maxReplicas: 4 });
    expect(await refusal(h.call("k8s.scale", { name: "web", replicas: 5 }))).toContain(
      "over maxReplicas (4)",
    );
    expect(writes(h.dir)).toEqual([]);
    await h.call("k8s.scale", { name: "web", replicas: 4 });
    expect(writes(h.dir)).toHaveLength(1);
  });

  it("a failed call says whether the cluster may have changed", async () => {
    const h = start(
      {},
      { "fail-scale": 'Error from server (NotFound): deployments.apps "web" not found\n' },
    );
    const failed = await h
      .call("k8s.scale", { name: "web", replicas: 2 })
      .catch((error: unknown) => error);
    expect(failed).toMatchObject({ effects: "none" });
    const lost = start({}, { "fail-delete": "unable to connect\n" });
    expect(
      await lost.call("k8s.delete_pod", { name: "web-1" }).catch((error: unknown) => error),
    ).toMatchObject({ effects: "unknown" });
  });

  it("a cancelled call stops kubectl and is reported as unknown", async () => {
    const h = start({ context: "dev" });
    const stop = new AbortController();
    stop.abort();
    expect(
      await h
        .call("k8s.scale", { name: "web", replicas: 2 }, stop.signal)
        .catch((error: unknown) => error),
    ).toMatchObject({
      effects: "unknown",
      message: expect.stringContaining("cancelled"),
    });
  });
});

describe("the protected-context guard", () => {
  it("refuses every mutation on a protected context before kubectl is asked to change anything", async () => {
    const h = start();
    for (const [tool, input] of [
      ["k8s.rollout", { action: "restart", name: "web" }],
      ["k8s.rollout", { action: "undo", name: "web" }],
      ["k8s.scale", { name: "web", replicas: 1 }],
      ["k8s.delete_pod", { name: "web-1" }],
    ] as const)
      expect(await refusal(h.call(tool, { ...input, context: "prod-eu" }))).toContain(
        "protected context",
      );
    expect(writes(h.dir)).toEqual([]);
  });

  it("a change the user confirms goes through; a flag from the model does not stand in", async () => {
    const h = start();
    const change = { name: "web", replicas: 1, context: "prod-eu" };
    expect(await refusal(h.call("k8s.scale", { ...change, allowProtected: true }))).toBeDefined();
    expect(writes(h.dir)).toEqual([]);
    h.answer.yes = true;
    await h.call("k8s.scale", change);
    expect(h.asks.at(-1)).toContain("prod-eu");
    expect(writes(h.dir)).toEqual([
      ["scale", "deployment/web", "--replicas=1", "--context=prod-eu"],
    ]);
  });

  it("guards the current context when the call names none", async () => {
    const h = start({}, { current: "prod-eu\n" });
    expect(await refusal(h.call("k8s.delete_pod", { name: "web-1" }))).toContain(
      "prod-eu is a protected context",
    );
    expect(writes(h.dir)).toEqual([]);
  });

  it("reads and rollout status are never held back", async () => {
    const h = start({ context: "prod-eu" });
    await h.call("k8s.get", { kind: "pods" });
    await h.call("k8s.logs", { pod: "web-1" });
    await h.call("k8s.rollout", { action: "status", name: "web" });
    expect(calls(h.dir).some((args) => args[1] === "status")).toBe(true);
  });

  it("protectedMutations never refuses without asking; allow turns the guard off", async () => {
    const never = start({ protectedMutations: "never" });
    never.answer.yes = true;
    expect(
      await refusal(never.call("k8s.scale", { name: "web", replicas: 1, context: "prod-eu" })),
    ).toContain('"never"');
    expect(never.asks).toEqual([]);
    expect(writes(never.dir)).toEqual([]);
    const open = start({ protectedMutations: "allow" });
    await open.call("k8s.scale", { name: "web", replicas: 1, context: "prod-eu" });
    expect(writes(open.dir)).toHaveLength(1);
  });

  it("protectedContexts decides which contexts are protected, live", async () => {
    const h = start({ protectedContexts: "^dev$" });
    expect(await refusal(h.call("k8s.delete_pod", { name: "web-1", context: "dev" }))).toContain(
      "protected",
    );
    await h.call("k8s.delete_pod", { name: "web-1", context: "prod-eu" });
    h.nextConfig({ protectedContexts: "" });
    await h.call("k8s.delete_pod", { name: "web-1", context: "dev" });
    expect(writes(h.dir).map((args) => args[3])).toEqual(["--context=prod-eu", "--context=dev"]);
  });
});

describe("pinning", () => {
  it("every call goes to the pinned context and namespace", async () => {
    const h = start({ context: "prod-eu", namespace: "payments" });
    await h.call("k8s.get", { kind: "pods" });
    expect(calls(h.dir)).toEqual([
      ["get", "pods", "--context=prod-eu", "--namespace=payments", "--output=json"],
    ]);
  });

  it("a call naming another context or namespace is refused", async () => {
    const h = start({ context: "dev", namespace: "apps" });
    expect(await refusal(h.call("k8s.get", { kind: "pods", context: "prod-eu" }))).toContain(
      "pinned to dev",
    );
    expect(
      await refusal(h.call("k8s.scale", { name: "web", replicas: 1, namespace: "other" })),
    ).toContain("pinned to apps");
    await h.call("k8s.get", { kind: "pods", context: "dev", namespace: "apps" });
    expect(writes(h.dir)).toEqual([]);
  });

  it("a pinned protected context is guarded too", async () => {
    const h = start({ context: "prod-eu" });
    expect(await refusal(h.call("k8s.scale", { name: "web", replicas: 1 }))).toContain("protected");
  });
});

describe("apply with a diff shown first", () => {
  it("diff is a dry run that tidies kubectl's temp-folder headers and returns a digest", async () => {
    const h = start();
    const file = manifest(h.dir);
    const card = await h.call("k8s.diff", { path: file });
    expect(card.summary).toBe("web.yaml: +1 −1");
    expect(card.text).toContain("--- apps.v1.Deployment.apps.web");
    expect(card.text).not.toContain("/tmp/LIVE");
    expect(card.text).toContain("k8s.apply with this digest");
    expect(card.meta.find((item) => item.key === "digest")?.value).toMatch(/^[0-9a-f]{32}$/u);
    expect(calls(h.dir).at(-1)?.[0]).toBe("diff");
    expect(writes(h.dir)).toEqual([]);
  });

  it("says when the cluster already matches", async () => {
    const h = start({}, { "diff.txt": undefined });
    const card = await h.call("k8s.diff", { path: manifest(h.dir) });
    expect(card.summary).toBe("web.yaml: no changes");
    expect(card.text).toContain("already matches");
  });

  it("apply needs the digest of the diff that was shown", async () => {
    const h = start();
    const file = manifest(h.dir);
    const digest =
      (await h.call("k8s.diff", { path: file })).meta.find((item) => item.key === "digest")
        ?.value ?? "";
    expect(await refusal(h.call("k8s.apply", { path: file, digest: "0".repeat(32) }))).toContain(
      "run k8s.diff again",
    );
    expect(writes(h.dir)).toEqual([]);
    const card = await h.call("k8s.apply", { path: file, digest });
    expect(card.rows).toEqual([
      ["deployment.apps/web", "configured"],
      ["service/web", "unchanged"],
    ]);
    expect(writes(h.dir)).toEqual([
      ["apply", "--filename", join(h.dir, "ws", file), "--context=dev"],
    ]);
  });

  it("a diff older than 15 minutes no longer allows the apply", async () => {
    const h = start();
    const file = manifest(h.dir);
    const digest =
      (await h.call("k8s.diff", { path: file })).meta.find((item) => item.key === "digest")
        ?.value ?? "";
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    expect(await refusal(h.call("k8s.apply", { path: file, digest }))).toContain(
      "run k8s.diff again",
    );
    later.mockRestore();
    expect(writes(h.dir)).toEqual([]);
  });

  it("a manifest edited after the diff is refused, so is another context", async () => {
    const h = start();
    const file = manifest(h.dir);
    const digest =
      (await h.call("k8s.diff", { path: file })).meta.find((item) => item.key === "digest")
        ?.value ?? "";
    writeFileSync(join(h.dir, "ws", file), "kind: Deployment\nspec:\n  replicas: 30\n");
    expect(await refusal(h.call("k8s.apply", { path: file, digest }))).toContain(
      "changed since k8s.diff",
    );
    writeFileSync(join(h.dir, "ws", file), "kind: Deployment\nspec:\n  replicas: 3\n");
    expect(
      await refusal(h.call("k8s.apply", { path: file, digest, namespace: "other" })),
    ).toContain("changed since k8s.diff");
    expect(writes(h.dir)).toEqual([]);
  });

  it("apply on a protected context needs the user even with the right digest", async () => {
    const h = start();
    const file = manifest(h.dir);
    const digest =
      (await h.call("k8s.diff", { path: file, context: "prod-eu" })).meta.find(
        (item) => item.key === "digest",
      )?.value ?? "";
    expect(
      await refusal(h.call("k8s.apply", { path: file, digest, context: "prod-eu" })),
    ).toContain("protected");
    h.answer.yes = true;
    await h.call("k8s.apply", { path: file, digest, context: "prod-eu" });
    expect(writes(h.dir)).toHaveLength(1);
  });

  it("apply takes only a digest k8s.diff returned", async () => {
    const h = start();
    const other = start();
    const file = manifest(h.dir);
    manifest(other.dir);
    const digest = (await other.call("k8s.diff", { path: file })).meta.find(
      (item) => item.key === "digest",
    )?.value;
    expect(await refusal(h.call("k8s.apply", { path: file, digest }))).toContain("k8s.diff");
    expect(writes(h.dir)).toEqual([]);
  });

  it("only workspace manifests are read", async () => {
    const h = start();
    manifest(h.dir, "notes.txt", "hello");
    expect(await refusal(h.call("k8s.diff", { path: "../bin/kubectl" }))).toContain(
      "outside the workspace",
    );
    expect(await refusal(h.call("k8s.diff", { path: "notes.txt" }))).toContain("must be a .yaml");
    expect(await refusal(h.call("k8s.diff", { path: "missing.yaml" }))).toContain("does not exist");
  });
});

describe("the apply approval card", () => {
  it("shows the diff for the digest asked, and says so when the digest is another one", async () => {
    const h = start();
    const path = manifest(h.dir);
    const digest = (await h.call("k8s.diff", { path })).meta.find(
      (item) => item.key === "digest",
    )?.value;
    const shown = await h.preview("k8s.apply", { path, digest });
    expect(shown).toContain("+  replicas: 3");
    expect(shown).not.toContain("the apply will refuse");
    expect(shown).not.toContain("Only the start");
    expect(shown?.split("\n")[0]).toMatch(/context \S+/u);
    expect(await h.preview("k8s.apply", { path, digest: "0".repeat(32) })).toContain(
      "the apply will refuse",
    );
    expect(writes(h.dir)).toEqual([]);
  });

  it("does not stand in for the k8s.diff an apply needs", async () => {
    const { dir, kubectl } = cluster();
    const path = manifest(dir);
    const digest = (await app(dir, kubectl).call("k8s.diff", { path })).meta.find(
      (item) => item.key === "digest",
    )?.value;
    const h = app(dir, kubectl);
    await h.preview("k8s.apply", { path, digest });
    expect(await refusal(h.call("k8s.apply", { path, digest }))).toContain("k8s.diff");
    expect(writes(dir)).toEqual([]);
  });

  it("cancelling it stops the kubectl it started", async () => {
    const h = start({}, { "hang-diff": "yes" });
    const controller = new AbortController();
    const shown = h
      .preview("k8s.apply", { path: manifest(h.dir), digest: "0".repeat(32) }, controller.signal)
      .catch(String);
    const pid = await vi.waitFor(
      () => {
        const found = Number(readFileSync(join(h.dir, "bin", "hanging.pid"), "utf8"));
        expect(found).toBeGreaterThan(0);
        return found;
      },
      { timeout: 10_000 },
    );
    expect(() => process.kill(pid, 0)).not.toThrow();
    controller.abort();
    // Not its own time limit, which would stop it as well, 30 s later.
    expect(await shown).toContain("kubectl was cancelled");
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  });
});
