import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReactElement } from "react";
import { ThemeProvider } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";
import { afterEach } from "vitest";
import { shippedActionRegistry } from "../../../../helpers/shipped-actions.ts";
import type {
  ApprovalChoice,
  Certainty,
  ContextView,
  ControlResult,
  RuntimeControl,
  SideOutcome,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { DirectoryResult } from "../../../../../apps/sypi/src/runtime/directory-result.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../../apps/sypi/src/theme/css.ts";
import { applyOverrides, buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { sessionCommandsFeature } from "../../../../../apps/sypi/src/features/session-commands/index.ts";

export const SESSION = "s1";
const catalog = buildCatalog(builtinThemes());
type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

/** A runtime control whose answers the test decides, recording what it was asked. */
export class FakeControl implements RuntimeControl {
  readonly compactions: { instructions?: string; cancel?: boolean }[] = [];
  readonly asked: string[] = [];
  readonly cancelledSides: string[] = [];
  readonly moves: string[] = [];
  readonly consent: string[] = [];
  clears = 0;
  clearResult: ControlResult = { ok: true };
  readback: ContextView | undefined;
  moveResult: DirectoryResult = {
    ok: true,
    workspace: "/placeholder",
    profile: "Moved profile",
    sessionId: "s2",
  };
  compactResult: ControlResult = { ok: true };
  sideAnswer: Promise<SideOutcome> | undefined;
  private listeners = new Set<() => void>();
  send = (): Promise<ControlResult> => Promise.resolve({ ok: true });
  stop = (): Promise<ControlResult> => Promise.resolve({ ok: true });
  shell = (): Promise<ControlResult> => Promise.resolve({ ok: true });
  approve = (_id: string, _choice: ApprovalChoice): Promise<ControlResult> =>
    Promise.resolve({ ok: true });
  clearContext = (): Promise<ControlResult> => {
    this.clears++;
    return Promise.resolve(this.clearResult);
  };
  context = (): Promise<ContextView | undefined> => Promise.resolve(this.readback);
  onContextChanged = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  compact = (request: { instructions?: string; cancel?: boolean }): Promise<ControlResult> => {
    this.compactions.push(request);
    return Promise.resolve(this.compactResult);
  };
  decideCompaction = (choice: "once" | "decline"): Promise<ControlResult> => {
    this.consent.push(choice);
    return Promise.resolve({ ok: true });
  };
  side = {
    ask: (_id: string, question: string): Promise<SideOutcome> => {
      this.asked.push(question);
      return this.sideAnswer ?? Promise.resolve({ status: "answered", text: "42" });
    },
    cancel: (id: string): Promise<ControlResult> => {
      this.cancelledSides.push(id);
      return Promise.resolve({ ok: true });
    },
  };
  changeDirectory = (directory: string): Promise<DirectoryResult> => {
    this.moves.push(directory);
    return Promise.resolve(
      this.moveResult.ok ? { ...this.moveResult, workspace: directory } : this.moveResult,
    );
  };
  /** Report a new readback the way the runtime's change notice does. */
  report(view: ContextView): void {
    this.readback = view;
    for (const listener of this.listeners) listener();
  }
}

export const ready = (
  requestId: string,
  ratio: number | null,
  certainty: Certainty = "known",
): ContextView => ({
  phase: "ready",
  ratio,
  reason: "",
  requestId,
  summary: undefined,
  replaced: undefined,
  input: { value: ratio === null ? null : 1000, certainty, source: "test" },
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
export function workspaces(): { from: string; to: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-cd-")));
  roots.push(root);
  mkdirSync(join(root, "from"));
  mkdirSync(join(root, "to"));
  return { from: join(root, "from"), to: join(root, "to") };
}

export async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  workspace = "/work",
) {
  const config = createStore(testConfig(settings));
  const client = createClientStore({ schedule: () => () => undefined });
  const control = new FakeControl();
  const slots = createSlotRegistry();
  const actions = shippedActionRegistry();
  const app = createAppStore({ themeId: "synthryn", runtime: { profile: "Work", workspace } });
  const undo = sessionCommandsFeature({ client, control }).install({
    slots,
    client,
    app,
    config,
    actions,
  });
  const base = catalog.get(config.get().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const theme = applyOverrides(base, {});
  function Harness(): ReactElement {
    const current = useStore(config, (value) => value);
    return (
      <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
        <SlotsProvider value={slots}>
          <EnvironmentProvider value={{ theme, config: current, actions, graphics: false }}>
            <div className="flex flex-col h-full w-full bg-canvas text-ink">
              <Slot id="session.dock" />
            </div>
          </EnvironmentProvider>
        </SlotsProvider>
      </ThemeProvider>
    );
  }
  const view = await render(<Harness />, {
    columns: 90,
    rows: 24,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  let seq = 0;
  const push = async (event: Draft<UiEvent>) => {
    client.push({ ...event, sessionId: SESSION, seq: ++seq });
    client.flush();
    await view.rerender(<Harness />);
  };
  await push({ type: "session.opened", title: "Work" });
  client.switchSession(SESSION);
  /** Let the feature's async work finish, then draw. */
  const settle = async () => {
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    client.flush();
    await view.rerender(<Harness />);
  };
  const run = async (id: string, argument?: string) => {
    const result = await actions.run(id, argument);
    await settle();
    return result;
  };
  const message = (text: string) =>
    push({ type: "message.started", messageId: text, role: "user" });
  const messages = () => {
    const state = client.get();
    return (state.entities.sessions[SESSION]?.messageIds ?? []).map((id) => ({
      id,
      role: state.entities.messages[id]?.role,
      text: (state.entities.messages[id]?.blockIds ?? [])
        .map((block) => state.entities.blocks[block]?.text ?? "")
        .join("\n"),
    }));
  };
  const close = async () => {
    undo();
    await view.unmount();
  };
  return {
    view,
    config,
    control,
    actions,
    app,
    client,
    slots,
    push,
    settle,
    run,
    message,
    messages,
    close,
  };
}
