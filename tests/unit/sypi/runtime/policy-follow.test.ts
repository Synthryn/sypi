import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type {
  PolicyResult,
  RuntimePolicy,
} from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import { catalogSource, followRuntimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";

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
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.addresses.settingCatalog).toBeDefined();
  replies[1]?.({ ok: true });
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
      open: () =>
        Promise.resolve({
          ok: true,
          draft: {
            packages: [{ origin: "o", packageId: "notes", value: JSON.stringify(saved()) }],
          },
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
  await vi.waitFor(() => expect(text()).toBe("two"));
  expect(heard).toHaveBeenCalledTimes(2);
});
