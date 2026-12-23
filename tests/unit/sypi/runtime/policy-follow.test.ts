import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { createRegistry, textSetting } from "../../../../apps/sypi/src/config/registry.ts";
import { MAX_CATALOG_ENTRIES } from "../../../../packages/protocol/src/setting-protection.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type {
  PolicyResult,
  RuntimePolicy,
} from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import { inMemoryProfileEditor } from "../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { catalogSource, followRuntimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { createHelperApprovals } from "../../../../apps/sypi/src/features/composer/helper-models.ts";
import { eventually } from "../../../helpers/eventually.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function open() {
  root = mkdtempSync(join(tmpdir(), "sypi-policy-follow-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home, workspace: root, profile: "work" });
  return { settings, config: createStore(configFrom(settings, home)) };
}

it("does not take a reply from the runtime that was left for the new one's", async () => {
  const replies: ((result: PolicyResult) => void)[] = [];
  const sent: RuntimePolicy[] = [];
  const attached = new Set<() => void>();
  const stop = followRuntimePolicy(
    {
      setPolicy: (policy) => {
        sent.push(policy);
        return new Promise((resolve) => replies.push(resolve));
      },
      onAttach: (listener) => {
        attached.add(listener);
        return () => void attached.delete(listener);
      },
    },
    open().config,
    createClientStore({ schedule: () => () => undefined }),
    {
      read: () => [
        {
          id: "a.b",
          type: "string",
          description: "A.",
          sensitive: false,
          value: "v",
          live: true,
          global: true,
        },
      ],
      subscribe: () => () => undefined,
    },
  );
  attached.forEach((listener) => listener());
  replies[0]?.({ ok: true });
  await eventually(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.addresses.settingCatalog).toBeDefined();
  replies[1]?.({ ok: true });
  stop();
});

const model = (id: string) => ({ key: `c:${id}`, credentialId: "c", model: id }) as never;

it("sends each session's approvals under its own id, once, so another session's never replace them", async () => {
  const sent: RuntimePolicy[] = [];
  const approvals = createHelperApprovals();
  approvals.approve("s1", model("gpt-5-mini"));
  const stop = followRuntimePolicy(
    {
      setPolicy: async (policy) => {
        sent.push(policy);
        return { ok: true };
      },
    },
    open().config,
    createClientStore({ schedule: () => () => undefined }),
    { read: () => [], subscribe: () => () => undefined },
    undefined,
    approvals,
  );
  await stop.settled();
  expect(sent[0]?.helperModels).toEqual({
    s1: [{ credentialReference: "c", modelReference: "gpt-5-mini" }],
  });
  approvals.approve("s2", model("gpt-5"));
  await stop.settled();
  expect(sent).toHaveLength(2);
  expect(sent[1]?.helperModels).toEqual({
    s2: [{ credentialReference: "c", modelReference: "gpt-5" }],
  });
  // Revoking tells the runtime the session now has none; the other session is not resent.
  approvals.revoke("s1", "c:gpt-5-mini");
  await stop.settled();
  expect(sent).toHaveLength(3);
  expect(sent[2]?.helperModels).toEqual({ s1: [] });
  stop();
});

const packages = (saved: () => Record<string, unknown>) => {
  const listeners = new Set<() => void>();
  const sources = {
    extensions: {
      list: () =>
        Promise.resolve({
          ok: true,
          installed: [
            {
              id: "notes",
              name: "notes",
              enabled: true,
              origin: "o",
              settings: [{ id: "text", kind: "text", label: "Text", sensitive: false }],
            },
          ],
        }),
    },
    editor: {
      list: () => Promise.resolve({ ok: true, active: "p", profiles: [] }),
      savedPackages: () =>
        Promise.resolve({
          ok: true,
          packages: [{ origin: "o", packageId: "notes", value: JSON.stringify(saved()) }],
        }),
      onChanged: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  } as unknown as Parameters<typeof catalogSource>[2];
  return { sources, changed: () => listeners.forEach((listener) => listener()) };
};

it("reads package settings again when a profile's package settings change", async () => {
  let saved: Record<string, unknown> = { text: "one" };
  const { sources, changed } = packages(() => saved);
  const catalog = catalogSource(SETTINGS, open().settings, sources);
  const text = () => catalog.read().find((e) => e.id === "plugins.notes.text")?.value;
  const heard = vi.fn<() => void>();
  catalog.subscribe(heard);
  await catalog.refresh();
  expect(text()).toBe("one");
  saved = { text: "two" };
  changed();
  await eventually(() => expect(text()).toBe("two"));
  expect(heard).toHaveBeenCalledTimes(2);
});

it("shows saved package settings, not the draft, and leaves the draft alone", async () => {
  const editor = inMemoryProfileEditor({
    profiles: [
      {
        id: "p",
        name: "P",
        body: { packages: [{ origin: "o", packageId: "notes", value: '{"text":"one"}' }] },
      },
    ],
    active: "p",
  });
  const { sources } = packages(() => ({}));
  const catalog = catalogSource(SETTINGS, open().settings, { ...sources, editor } as Parameters<
    typeof catalogSource
  >[2]);
  const text = () => catalog.read().find((e) => e.id === "plugins.notes.text")?.value;
  await editor.open("p");
  await editor.setPackage("p", "o", "notes", '{"text":"draft"}');
  await catalog.refresh();
  expect(text()).toBe("one");
  const draft = await editor.open("p");
  expect(draft).toMatchObject({ ok: true, draft: { dirty: true } });
  await editor.save("p");
  await catalog.refresh();
  expect(text()).toBe("draft");
});

it("holds the first policy until the screen is drawn, and settled waits for it", async () => {
  const { config } = open();
  const client = createClientStore({ schedule: () => () => undefined });
  const sent: RuntimePolicy[] = [];
  let drawn!: () => void;
  const stop = followRuntimePolicy(
    {
      setPolicy: (policy) => {
        sent.push(policy);
        return Promise.resolve({ ok: true });
      },
    },
    config,
    client,
    { read: () => [], subscribe: () => () => undefined },
    new Promise<void>((resolve) => {
      drawn = resolve;
    }),
  );
  let settled = false;
  const done = stop.settled().then(() => (settled = true));
  await Promise.resolve();
  expect(sent).toHaveLength(0);
  expect(settled).toBe(false);
  drawn();
  await done;
  expect(settled).toBe(true);
  expect(sent).toHaveLength(1);
  stop();
});

it("sends nothing when stopped before the screen is drawn, and settled does not wait", async () => {
  const { config } = open();
  const sent: RuntimePolicy[] = [];
  let drawn!: () => void;
  const stop = followRuntimePolicy(
    {
      setPolicy: (policy) => {
        sent.push(policy);
        return Promise.resolve({ ok: true });
      },
    },
    config,
    createClientStore({ schedule: () => () => undefined }),
    { read: () => [], subscribe: () => () => undefined },
    new Promise<void>((resolve) => {
      drawn = resolve;
    }),
  );
  stop();
  let settled = false;
  const done = stop.settled().then(() => (settled = true));
  await Promise.resolve();
  expect(settled).toBe(true);
  drawn();
  await done;
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent).toHaveLength(0);
});

it("tells the person how many settings the agent's list left out past the entry cap", async () => {
  const { config } = open();
  const registry = createRegistry(
    Array.from({ length: MAX_CATALOG_ENTRIES + 100 }, (_, i) =>
      textSetting({
        id: `t.s${i}`,
        default: "",
        description: "T.",
        ui: { tab: "Interface", group: "Bulk", label: `S${i}` },
      }),
    ),
  );
  const settings = new Settings({ registry, home: join(root, "home") });
  const client = createClientStore({ schedule: () => () => undefined });
  client.switchSession("s1");
  const sent: RuntimePolicy[] = [];
  const stop = followRuntimePolicy(
    {
      setPolicy: async (policy) => {
        sent.push(policy);
        return { ok: true };
      },
    },
    config,
    client,
    catalogSource(registry, settings),
  );
  await stop.settled();
  expect(sent[0]?.addresses.settingCatalog?.entries).toHaveLength(MAX_CATALOG_ENTRIES);
  client.flush();
  const said = Object.values(client.get().entities.blocks).map((block) => block.text);
  expect(said).toEqual([
    "100 settings were left out of the list the agent reads, so it cannot see or change them.",
  ]);
  stop();
});
