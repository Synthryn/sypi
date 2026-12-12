import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { packageArchive } from "./extensions-fixture.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
  vi.unstubAllGlobals();
});

const stateRoot = () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-relaunch-"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"));
  cleanup.push(() => {
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
    return Promise.resolve();
  });
  return root;
};

/** One launch of the real runtime over `root`'s state, as the terminal client attaches to it. */
async function launch(root: string): Promise<RuntimeSession & { quit(): Promise<void> }> {
  const app = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
  });
  const session = await connectRuntime(
    { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
    join(root, "workspace"),
    createClientStore(),
    {
      checkout: undefined,
      policy: () => ({ enableScope: "profile", settleMode: "drain", purgeOnRemove: false }),
    },
  );
  let closed = false;
  const quit = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await session.close();
    await app.waitForActiveDispatches();
    await app.close();
  };
  cleanup.push(quit);
  return Object.assign(session, { quit });
}

/** A package installed through the manager, as the Extensions screen does. */
async function install(session: RuntimeSession, root: string): Promise<void> {
  const reviewed = await session.extensions.review({
    kind: "path",
    path: packageArchive(root, "1.0.0"),
  });
  if (!reviewed.ok) throw new Error(reviewed.reason);
  const done = await session.extensions.install(reviewed.review.token);
  if (!done.ok) throw new Error(done.reason);
}

// The stubbed listing below is what Groq offers; two models so each account saves a different one.
const GROQ_MODELS = [
  { id: chatProvider("groq")?.defaultModel ?? "" },
  { id: "openai/gpt-oss-20b" },
];

it.each([
  [false, 0],
  [false, 1],
  [true, 0],
  [true, 1],
])(
  "the model saved as the profile default is named after the relaunch (package installed first: %s, account %i)",
  async (installed, which) => {
    // Groq is asked whether each key works before it is stored; this one says yes.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ data: GROQ_MODELS.map(({ id }) => ({ id })) }))),
    );
    const root = stateRoot();
    const first = await launch(root);
    const providers = await first.models.providers();
    if (!providers.ok) throw new Error(providers.reason);
    const groq = providers.providers.find((p) => p.id === "groq" && p.flow === "api-key");
    if (groq === undefined || GROQ_MODELS.length < 2) throw new Error("no groq");
    for (const [at, accountId] of ["groq-a", "groq-b"].entries())
      expect(
        await first.models.apiKey(
          groq,
          { accountId, model: GROQ_MODELS[at]?.id ?? "", optionsJson: "" },
          `sk-${accountId}-0123456789`,
        ),
      ).toMatchObject({ ok: true });
    const after = await first.models.providers();
    if (!after.ok) throw new Error(after.reason);
    const accounts = after.providers.find((p) => p.id === "groq" && p.flow === "api-key")?.accounts;
    const target = accounts?.at(which);
    if (target === undefined) throw new Error("no account");
    const chosen = { credentialId: target.credentialId, model: target.model };
    expect(await first.models.select(chosen as never, undefined, true)).toEqual({ ok: true });
    expect(await first.models.current()).toBe(chosen.model);
    if (installed) await install(first, root);
    expect(await first.models.current()).toBe(chosen.model);
    await first.quit();

    const second = await launch(root);
    expect(await second.models.current()).toBe(chosen.model);
  },
  60_000,
);
