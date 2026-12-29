import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReactElement } from "react";
import { render } from "@synthryn/sytui/testing";
import { afterEach, expect } from "vitest";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../../apps/sypi/src/app.tsx";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../../apps/sypi/src/state/client-store.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { installFeatures } from "../../../../../apps/sypi/src/features/index.ts";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { moduleFeature } from "../../client-extensions/testing.ts";
import { panesModule } from "../../../../../apps/sypi/src/client-modules/panes/index.ts";
import { panesActions } from "../../../../../apps/sypi/src/client-modules/panes/actions.ts";
import { PANES_SURFACES } from "../../../../../apps/sypi/src/client-modules/panes/surfaces.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const catalog = buildCatalog(builtinThemes());

/** A stand-in transcript: a marker and the card of every tool call. */
function Transcript({ client }: { client: ClientStore }): ReactElement {
  const calls = useStore(client, (state) => Object.values(state.entities.toolCalls), shallow);
  return (
    <div className="flex flex-col">
      <span>TRANSCRIPT</span>
      {calls.map((call) => (
        <Slot key={call.id} id={`tool.card.${call.name}`} props={{ toolCallId: call.id }} />
      ))}
    </div>
  );
}
const shallow = <T,>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i]);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A fresh folder; its physical path, so a child's `pwd` matches. */
export function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-panes-")));
  roots.push(root);
  return root;
}

/** An executable shell script in `dir`; returns its path. */
export function script(dir: string, name: string, body: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/bash\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Prints a marker, the folder it runs in, its arguments, its size and a grandchild that ignores HUP. */
export const PROBE = [
  'echo "MARK-$(basename "$0") cwd=$(pwd) args=$*"',
  '(trap "" HUP; exec sleep 300) & echo "GC=$!"',
  // The trap is set before the first size is printed, so no resize after it goes unseen.
  `trap 'echo "SIZE=$(stty size)"' WINCH`,
  'echo "SIZE=$(stty size)"',
  // A resize prints the new size again; `read -t` lets the trap run while waiting for input.
  'while true; do if read -t 1 line; then echo "GOT=$line"; fi; done',
].join("\n");

export async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns: number; rows: number } = { columns: 120, rows: 40 },
  workspace = folder(),
  extra: readonly Feature[] = [],
) {
  const config = testConfig(settings);
  const configStore = createStore<SypiConfig>(config);
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace },
  });
  const client = createClientStore({ schedule: () => () => undefined });
  // The runtime above is already attached, so the session is named too; a later switch is a real one.
  client.switchSession("s1");
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  slots.declare("transcript", (): ReactElement => <Transcript client={client} />);
  const packageFeature = moduleFeature(panesModule, {
    surfaces: PANES_SURFACES,
    id: "panes",
    actions: panesActions,
    zen: true,
  });
  installFeatures({ slots, client, app: store, config: configStore, actions }, [
    composerFeature,
    toolCards,
    packageFeature,
    ...extra,
  ]);
  await packageFeature.ready();
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const app = (
    <App store={store} catalog={catalog} config={configStore} actions={actions} slots={slots} />
  );
  const view = await render(app, { ...size, tailwind: { theme: tailwindThemeCss(first) } });
  const settle = () => view.rerender(app);
  const setPanes = (panes: Partial<SypiConfig["panes"]>) =>
    configStore.set((current) => ({ ...current, panes: { ...current.panes, ...panes } }));
  /** The grandchild's pid the probe printed. */
  const grandchild = async (): Promise<number> => {
    let pid = 0;
    await eventually(() => {
      const found = /GC=(\d+)(?:\s|$)/u.exec(view.frame());
      expect(found).not.toBeNull();
      pid = Number(found?.[1]);
    });
    return pid;
  };
  return {
    view,
    actions,
    client,
    app: store,
    workspace,
    settle,
    setPanes,
    grandchild,
    panes: packageFeature,
  };
}

/** A pane's rows joined back up: a line wider than the pane (a long TMPDIR) wraps, as in a terminal.
 * The pane is the last box of a row; a framed card beside it has borders of its own. */
export const unwrapped = (frame: string): string =>
  frame
    .split("\n")
    .map((row) => /│([^│]*)│\s*$/u.exec(row)?.[1] ?? "")
    .join("");
