import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";
import type { FolderOwners } from "../../../../packages/runtime/src/service/application/folder-owners.ts";
import {
  hostedIn,
  releaseIdleFolders,
} from "../../../../packages/runtime/src/service/application/folder-hosts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const folder = () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-hosts-")));
  temporaryRoots.push(root);
  return root;
};
const a = folder();
const b = folder();
type McpRuntime = RuntimeContext["folderMcp"] extends Map<string, infer T> ? T : never;
const folderAt = (identity: string) => ({
  identity,
  directory: identity,
  identityIsCurrent: () => true,
});

/** A runtime launched in A with B opened once; `releasing` runs while B's hosts stop. */
function runtime(releasing?: (ctx: RuntimeContext) => void) {
  const released: string[] = [];
  const closed: string[] = [];
  const ctx = {
    launchWorkspace: folderAt(a),
    workspaceDirectory: a,
    startupProfileId: "start",
    seed: { profile: { id: "seed" } } as Partial<RuntimeContext["seed"]> as RuntimeContext["seed"],
    workspaces: new Map([
      [a, folderAt(a)],
      [b, folderAt(b)],
    ]),
    windows: new Map(),
    submitting: [],
    queue: new Map(),
    childFamilies: new Map(),
    folderMcp: new Map([[b, { close: async () => void closed.push(b) } as McpRuntime]]),
    folderOwners: new Map([[b, new Promise<FolderOwners>(() => undefined)]]),
    managedPlugins: {
      releaseFolder: async (identity: string) => {
        released.push(identity);
        releasing?.(ctx);
      },
    } as Pick<
      NonNullable<RuntimeContext["managedPlugins"]>,
      "releaseFolder"
    > as RuntimeContext["managedPlugins"],
  } as Partial<RuntimeContext> as RuntimeContext;
  return { ctx, released, closed };
}

const showing = (ctx: RuntimeContext, workspace: string, profileId: string) =>
  ctx.windows.set(`window-${ctx.windows.size}`, {
    session: { profile: { id: profileId } },
    generation: ctx.windows.size,
    workspace: { identity: workspace, directory: workspace },
  } as Partial<ReturnType<RuntimeContext["windowOf"]>> as ReturnType<RuntimeContext["windowOf"]>);

/** A queue entry for profile `p` admitted in B, recorded at `root`. */
const entry = (ctx: RuntimeContext, state: string, root = b) =>
  ctx.queue.set("entry", {
    receipt: {
      state,
      enqueue: {
        profileId: "p",
        frozenSelection: { execution: { workspaceIdentity: b, workspaceRoot: root } },
      },
    },
  } as unknown as ReturnType<RuntimeContext["queue"]["get"]> & object);

const users: [string, (ctx: RuntimeContext) => void][] = [
  ["a window", (ctx) => showing(ctx, b, "p")],
  ["a submission", (ctx) => ctx.submitting.push({ profileId: "p", workspaceIdentity: b })],
  ["a queued entry", (ctx) => entry(ctx, "queued")],
  ["a running entry", (ctx) => entry(ctx, "running")],
  [
    "a run that may still start children",
    (ctx) =>
      ctx.childFamilies.set("run", {
        scope: { profileId: "p", workspaceIdentity: b },
      } as Partial<ReturnType<RuntimeContext["childFamilies"]["get"]> & object> as ReturnType<
        RuntimeContext["childFamilies"]["get"]
      > &
        object),
  ],
];

it.each(users)("keeps a folder %s uses, and hosts that profile there", async (_, use) => {
  const { ctx, released } = runtime();
  use(ctx);
  await releaseIdleFolders(ctx);
  expect(released).toEqual([]);
  expect([...ctx.workspaces.keys()]).toEqual([a, b]);
  expect(hostedIn(ctx, b, "p")).toBe(true);
  expect(hostedIn(ctx, b, "other")).toBe(false);
  expect(hostedIn(ctx, a, "p")).toBe(false);
});

it("releases a folder nothing uses, after closing its MCP connections, and never the launch folder", async () => {
  const { ctx, released, closed } = runtime();
  showing(ctx, a, "p");
  entry(ctx, "removed");
  await releaseIdleFolders(ctx);
  expect(closed).toEqual([b]);
  expect(released).toEqual([b]);
  expect([...ctx.workspaces.keys()]).toEqual([a]);
  expect(ctx.folderOwners.has(b)).toBe(false);
  expect(ctx.folderMcp.has(b)).toBe(false);
});

it("a queued run whose folder was moved away holds no host there", async () => {
  const { ctx, released } = runtime();
  entry(ctx, "queued", a);
  expect(hostedIn(ctx, b, "p")).toBe(false);
  await releaseIdleFolders(ctx);
  expect(released).toEqual([b]);
});

it("a window that opens the folder while its hosts stop keeps the folder for the next pass", async () => {
  const { ctx, released } = runtime((current) => showing(current, b, "p"));
  await releaseIdleFolders(ctx);
  expect(released).toEqual([b]);
  expect([...ctx.workspaces.keys()]).toEqual([a, b]);
  expect(ctx.folderOwners.has(b)).toBe(true);
});

it("the launch folder hosts the shown seed's profile, and only the startup profile before the seed exists", () => {
  const { ctx } = runtime();
  expect(hostedIn(ctx, a, "seed")).toBe(true);
  expect(hostedIn(ctx, b, "seed")).toBe(false);
  expect(hostedIn(ctx, a, "start")).toBe(false);
  const { ctx: starting } = runtime();
  Reflect.deleteProperty(starting, "seed");
  expect(hostedIn(starting, a, "start")).toBe(true);
  expect(hostedIn(starting, a, "seed")).toBe(false);
});
