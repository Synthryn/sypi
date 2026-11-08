/** @jsxImportSource @sytui/react */

import type { UIActionContext } from "sytui";
import type { ReactNode } from "react";
import { Button, Dialog, Input, List, RichText, Stack, Text } from "@sytui/react";
import { ListController, TextInputController, dispatchControllerAction } from "sytui/ui";
import { createReactView, type TaskControls } from "../presentation/react-bridge.tsx";
import {
  OwnActions,
  OwnedAction,
  boundCommand,
  resolveBound,
  trackGeneration,
} from "../presentation/owned-actions.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import type { RemoteProfilePeerWithProviderBindings } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createProviderLogin } from "./login.tsx";
import {
  modelCapabilities,
  validateModelControls,
  type ModelControls,
} from "../../../../packages/protocol/src/model-controls.ts";
import { subscriptionUsageText } from "../../../../packages/protocol/src/subscription-usage.ts";
import type { ResolvedProfile } from "../../../../packages/runtime/src/profiles/resolve.ts";

export interface ModelBrowserContext {
  readonly profileId: string;
  readonly sessionId: string;
  readonly generation: number;
  readonly open: boolean;
  readonly connected: boolean;
}

export interface ModelDraftState {
  readonly unknownDrafts: Set<string>;
  readonly pendingDrafts: Set<string>;
  readonly onPendingSettled?: () => void;
}

type Binding = Awaited<
  ReturnType<RemoteProfilePeerWithProviderBindings["listProviderBindings"]>
>[number];

// Bound generated List action titles without changing destination identity.
function displayField(value: string): string {
  const points = Array.from(value);
  return points.length <= 20
    ? value
    : `${points.slice(0, 9).join("")}…${points.slice(-9).join("")}`;
}
function bindingLabel(binding: Binding): string {
  return `${displayField(binding.label)} · ${displayField(binding.credentialReference)} / ${displayField(binding.modelReference)}`;
}

function sameModelBrowserContext(a: ModelBrowserContext, b: ModelBrowserContext): boolean {
  return (
    a.profileId === b.profileId &&
    a.sessionId === b.sessionId &&
    a.generation === b.generation &&
    a.open === b.open &&
    a.connected === b.connected
  );
}

function allocateControlIds() {
  return {
    list: allocateNodeId(),
    dialog: allocateNodeId(),
    close: allocateNodeId(),
    refresh: allocateNodeId(),
    recover: allocateNodeId(),
    inspect: allocateNodeId(),
    use: allocateNodeId(),
    useSave: allocateNodeId(),
    previous: allocateNodeId(),
    next: allocateNodeId(),
    details: allocateNodeId(),
    page: allocateNodeId(),
    destinations: allocateNodeId(),
    login: allocateNodeId(),
  };
}

/** Private client view: configured destinations are selectable; reported IDs are not. */
export function createModelBrowser(
  peer: Pick<
    RemoteProfilePeerWithProviderBindings,
    | "listProviderBindings"
    | "selectProviderBinding"
    | "listReportedModels"
    | "loadDraft"
    | "providerAuth"
  > & {
    // When present, "Use and save" publishes the selection; otherwise the draft waits for the editor.
    saveDraft?:
      | ((profileId: string) => Promise<{ status: string }> | { status: string })
      | undefined;
  },
  getContext: () => ModelBrowserContext,
  onClose: () => void,
  invokerId: string,
  draftState: ModelDraftState = { unknownDrafts: new Set(), pendingDrafts: new Set() },
  renderTaskControls?: (columns: number) => TaskControls,
) {
  let identity = { ...getContext() };
  let revision = 0;
  let rowRevision = 0;
  // The context, rows and destination the identity-bound controls act on; a new set changes
  // their command ids, so a handler kept for the previous one is refused. Read at dispatch, so
  // it is never behind the state.
  const liveGeneration = trackGeneration(() => {
    reconcile();
    return [
      revision,
      rowRevision,
      selected,
      identity.profileId,
      identity.sessionId,
      identity.generation,
      identity.open,
      identity.connected,
    ];
  });
  let disposed = false;
  let closed = false;
  let busy = false;
  const { unknownDrafts, pendingDrafts } = draftState;
  const canPublishDraft = (profileId: string) =>
    !unknownDrafts.has(profileId) && !pendingDrafts.has(profileId);
  let bindings: readonly Binding[] = [];
  let selected: Binding | undefined;
  let modelIds: readonly string[] = [];
  let controlsBinding: Binding | undefined;
  let modelControls: ModelControls = {};
  let loadedDraft: ResolvedProfile | undefined;
  const controlNodes = new Map<string, string>();
  const controlNode = (command: string) => {
    let id = controlNodes.get(command);
    if (!id) {
      id = allocateNodeId();
      controlNodes.set(command, id);
    }
    return id;
  };
  const thinkingBudget = new TextInputController({ maxLength: 8 });
  let status = "Refresh configured destinations to begin";
  let section: "destinations" | "details" | "reported" = "destinations";
  let destinationSurfaceVisible = false;
  let detailPage = 0;
  const controlStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
  const search = new TextInputController({ maxLength: 128 });
  const configuredSearch = new TextInputController({ maxLength: 128 });
  let lastConfiguredQuery = configuredSearch.snapshot.value;
  let controlIds = allocateControlIds();
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const actions: Record<string, (action?: UIActionContext) => void | Promise<void>> = {};
  const authRequest = peer.providerAuth?.bind(peer);
  const login = authRequest
    ? createProviderLogin({
        request: authRequest,
        context: () => {
          const current = getContext();
          return !disposed && !closed && current.open && current.connected
            ? JSON.stringify(current)
            : undefined;
        },
        refresh,
        changed: refreshBindings,
      })
    : undefined;
  if (login) Object.assign(actions, login.actions);
  function matchingBindings(): { binding: Binding; index: number }[] {
    const query = configuredSearch.snapshot.value.toLocaleLowerCase();
    return bindings
      .map((binding, index) => ({ binding, index }))
      .filter(
        ({ binding }) =>
          binding.label.toLocaleLowerCase().includes(query) ||
          binding.credentialReference.toLocaleLowerCase().includes(query) ||
          binding.modelReference.toLocaleLowerCase().includes(query),
      );
  }
  function setVisibleRows(visible: readonly { binding: Binding; index: number }[]): void {
    const rows = visible.map(({ binding, index }) => ({
      id: `models.binding.${index}`,
      label: bindingLabel(binding),
    }));
    selection.setItemsAndState(rows, {
      activeId: rows[0]?.id ?? null,
      selectedIds: [],
      selectionAnchorId: null,
    });
  }
  function updateRows(): void {
    lastConfiguredQuery = configuredSearch.snapshot.value;
    rowRevision++;
    setVisibleRows(matchingBindings());
  }
  function syncConfiguredSearch(): void {
    const query = configuredSearch.snapshot.value;
    if (query === lastConfiguredQuery) return;
    lastConfiguredQuery = query;
    rowRevision++;
    const visible = matchingBindings();
    setVisibleRows(visible);
    if (selected && !visible.some(({ binding }) => binding === selected)) {
      selected = undefined;
      modelIds = [];
      section = "destinations";
      detailPage = 0;
      status = visible.length
        ? "Selection hidden by configured destination search · draft unchanged"
        : "No matching configured destinations · selection cleared";
    } else {
      status = visible.length
        ? query
          ? "Configured destinations filtered · draft unchanged"
          : "Configured destination search cleared · draft unchanged"
        : "No matching configured destinations · draft unchanged";
    }
  }
  function reconcile(): void {
    const next = getContext();
    if (sameModelBrowserContext(identity, next)) return;
    identity = { ...next };
    // Retained input must not acquire the replacement context's authority.
    controlIds = allocateControlIds();
    revision++;
    bindings = [];
    configuredSearch.setValue("");
    search.setValue("");
    updateRows();
    selected = undefined;
    section = "destinations";
    detailPage = 0;
    modelIds = [];
    busy = false;
    status = next.connected
      ? "Context changed · Refresh required"
      : "Disconnected · Refresh required";
  }
  function available(): boolean {
    reconcile();
    syncConfiguredSearch();
    return !disposed && !closed && identity.open && identity.connected && !busy;
  }
  async function perform(operation: () => Promise<void>, pending: string): Promise<void> {
    if (!available()) return;
    const captured = { ...identity };
    const token = ++revision;
    busy = true;
    status = pending;
    refresh();
    try {
      await operation();
    } catch {
      if (current()) status = "Destination request failed · details withheld";
    } finally {
      if (current()) {
        busy = false;
        refresh();
      }
    }
    function current(): boolean {
      reconcile();
      syncConfiguredSearch();
      return (
        !disposed && !closed && token === revision && sameModelBrowserContext(captured, identity)
      );
    }
  }
  // Each continuation checks the live context before publishing, not just before sending.
  function capture() {
    const context = { ...identity };
    const token = revision;
    return () => {
      reconcile();
      syncConfiguredSearch();
      return (
        !disposed && !closed && revision === token && sameModelBrowserContext(context, identity)
      );
    };
  }
  async function refreshBindings(): Promise<void> {
    await perform(async () => {
      const current = capture();
      const [result, draft] = await Promise.all([
        peer.listProviderBindings(),
        peer.loadDraft(identity.profileId),
      ]);
      if (!current()) return;
      bindings = result;
      loadedDraft = draft;
      updateRows();
      selected = undefined;
      modelIds = [];
      section = "destinations";
      detailPage = 0;
      status = result.length
        ? "Choose an existing configured destination"
        : "No configured destinations";
    }, "Loading configured destinations");
  }
  async function inspect(): Promise<void> {
    if (!available()) return;
    const binding = selected;
    const listReportedModels = peer.listReportedModels?.bind(peer);
    if (!binding || !listReportedModels) {
      if (available()) {
        status = "Reported identifiers unavailable";
        refresh();
      }
      return;
    }
    await perform(async () => {
      section = "reported";
      detailPage = 0;
      const current = capture();
      modelIds = [];
      if (!current() || selected !== binding || !bindings.includes(binding)) return;
      const result = await listReportedModels(binding.credentialReference, binding.modelReference);
      if (
        !current() ||
        selected !== binding ||
        !matchingBindings().some((entry) => entry.binding === binding)
      )
        return;
      modelIds = result.status === "reported" ? result.modelIds : [];
      status =
        result.status === "unavailable"
          ? "Reported identifiers unavailable"
          : result.modelIds.length
            ? "Provider-reported identifiers · capabilities unknown"
            : "No reported identifiers · capabilities unknown";
    }, "Loading reported identifiers");
  }
  async function choose(
    binding: Binding,
    context: ModelBrowserContext,
    token: number,
    publish: boolean,
  ): Promise<void> {
    if (
      !available() ||
      !canPublishDraft(context.profileId) ||
      token !== revision ||
      !sameModelBrowserContext(context, identity) ||
      !bindings.includes(binding)
    )
      return;
    await perform(async () => {
      const current = capture();
      if (!current() || !bindings.includes(binding) || !canPublishDraft(context.profileId)) return;
      const controls = validateModelControls(
        binding.family ?? "",
        binding.model ?? "",
        modelControls,
      );
      unknownDrafts.add(context.profileId);
      pendingDrafts.add(context.profileId);
      try {
        const updated = await peer.selectProviderBinding(
          context.profileId,
          binding.credentialReference,
          binding.modelReference,
          Object.keys(controls).length ? controls : undefined,
        );
        const references = updated.sections.authReferences.values;
        if (
          updated.profileId !== context.profileId ||
          updated.draftError ||
          references["credentialReference"] !== binding.credentialReference ||
          references["modelReference"] !== binding.modelReference
        )
          throw new Error("destination preview mismatch");
        if (current()) {
          loadedDraft = updated;
          unknownDrafts.delete(context.profileId);
        }
      } catch {
        if (current()) status = "Destination update failed · draft outcome unknown";
        return;
      } finally {
        pendingDrafts.delete(context.profileId);
        draftState.onPendingSettled?.();
      }
      if (!current()) return;
      modelIds = [];
      let published = false;
      if (publish && peer.saveDraft) {
        try {
          published = (await peer.saveDraft(context.profileId)).status === "saved";
        } catch {
          // The draft stays selected; the status below tells the user to save it.
        }
        if (!current()) return;
      }
      if (matchingBindings().some((entry) => entry.binding === binding)) {
        selected = binding;
        status = published
          ? `Now using ${binding.label} · saved to this profile · close this and send your next message`
          : "Destination in temporary draft · Save in profile editor to publish · admitted work unchanged";
      } else {
        selected = undefined;
        status = published
          ? "Destination saved to this profile · hidden by search"
          : "Destination updated in temporary draft · hidden by search · Save in profile editor";
      }
    }, "Updating destination draft");
  }
  async function recoverDraft(): Promise<void> {
    if (
      !available() ||
      !unknownDrafts.has(identity.profileId) ||
      pendingDrafts.has(identity.profileId)
    )
      return;
    const profileId = identity.profileId;
    await perform(async () => {
      const current = capture();
      const updated = await peer.loadDraft(profileId);
      if (
        !current() ||
        updated.profileId !== profileId ||
        updated.draftError ||
        pendingDrafts.has(profileId)
      )
        return;
      loadedDraft = updated;
      unknownDrafts.delete(profileId);
      selected = undefined;
      modelIds = [];
      status =
        "Draft read back · Refresh and choose destination explicitly · admitted work unchanged";
    }, "Reading back destination draft");
  }
  function close(): void {
    if (disposed || closed) return;
    login?.close();
    closed = true;
    revision++;
    onClose();
    refresh();
  }
  function reopen(): void {
    if (disposed) return;
    reconcile();
    if (!closed || !identity.open || !identity.connected) return;
    closed = false;
    controlIds = allocateControlIds();
    revision++;
    busy = false;
    bindings = [];
    configuredSearch.setValue("");
    search.setValue("");
    updateRows();
    selected = undefined;
    modelIds = [];
    section = "destinations";
    detailPage = 0;
    status = "Refresh configured destinations to begin";
    refresh();
  }
  Object.assign(actions, {
    "models.login": async () => {
      if (available()) await login?.open();
    },
    "models.refresh": refreshBindings,
    "models.inspect": inspect,
    "models.close": close,
    "models.recover": recoverDraft,
    "models.use": () =>
      available() && selected ? choose(selected, { ...identity }, revision, false) : undefined,
    "models.useSave": () =>
      available() && selected ? choose(selected, { ...identity }, revision, true) : undefined,
    "models.details": () => {
      if (!available() || !selected) return;
      section = "details";
      detailPage = 0;
      refresh();
    },
    "models.destinations": () => {
      if (!available()) return;
      section = "destinations";
      detailPage = 0;
      refresh();
    },
    "models.page": () => {
      if (!available()) return;
      detailPage++;
      refresh();
    },
  });
  function navigate(
    action: UIActionContext | undefined,
    commandId: string,
    captured: ModelBrowserContext,
    token: number,
    rows: number,
  ): void {
    if (
      !action ||
      !available() ||
      token !== revision ||
      rows !== rowRevision ||
      !sameModelBrowserContext(captured, identity) ||
      !destinationSurfaceVisible
    )
      return;
    const result = selection.dispatch({ kind: "command", commandId });
    if (!result.ok) return;
    const index = bindings.findIndex(
      (_binding, i) => `models.binding.${i}` === result.value.snapshot.activeId,
    );
    selected = bindings[index];
    detailPage = 0;
    modelIds = [];
    status = "Configured destination highlighted · draft unchanged";
    refresh();
  }
  const SELECTION_COMMANDS = [
    "selection.previous",
    "selection.next",
    "selection.first",
    "selection.last",
  ];
  const own = (content: ReactNode) => (
    <OwnActions resolve={resolveBound(actions, liveGeneration)}>{content}</OwnActions>
  );
  const source = createReactView({
    initialState: 0,
    controllers: { search, configuredSearch, thinkingBudget, selection, ...login?.controllers },
    render: (_state, context) => {
      reconcile();
      const enabled = available();
      if (login?.isOpen()) {
        const columns = Math.max(1, context.viewport.columns - 4);
        actions["models.login.back"] = () => login.close();
        return own(
          <Dialog
            id={controlIds.dialog}
            label="Provider login"
            title="Provider login"
            open={identity.open && !closed}
            columns={columns}
            invokerId={invokerId}
            dismissible
            closeCommandId="models.login.back"
            closeLabel="Back"
            closeId={controlIds.close}
          >
            {login.render(columns)}
          </Dialog>,
        );
      }
      const captured = { ...identity };
      const token = revision;
      const generation = liveGeneration();
      const visibleBindings = matchingBindings();
      if (controlsBinding !== selected) {
        controlsBinding = selected;
        modelControls = {};
        const refs = loadedDraft?.sections.authReferences.values;
        if (
          selected &&
          refs?.["credentialReference"] === selected.credentialReference &&
          refs["modelReference"] === selected.modelReference &&
          typeof refs["modelControls"] === "string"
        ) {
          try {
            modelControls = validateModelControls(
              selected.family ?? "",
              selected.model ?? "",
              JSON.parse(refs["modelControls"]),
            );
          } catch {
            status =
              "Saved model controls unsupported · explicitly choose supported controls before Use";
          }
        }
        thinkingBudget.setValue(
          modelControls.budget === undefined ? "" : String(modelControls.budget),
        );
      }
      const capabilities = modelCapabilities(selected?.family ?? "", selected?.model ?? "");
      const editControl = (name: string, update: () => void) => {
        const commandId = `models.control.${name}`;
        actions[commandId] = () => {
          if (
            !available() ||
            token !== revision ||
            selected !== selectedForUse ||
            !sameModelBrowserContext(captured, identity)
          )
            return;
          update();
          refresh();
        };
        return boundCommand(commandId, generation);
      };
      const rowToken = rowRevision;
      const compact = context.viewport.rows <= 24;
      destinationSurfaceVisible = !compact || section === "destinations";
      const selectedForUse = selected;
      const currentAccount =
        loadedDraft?.profileId === identity.profileId
          ? loadedDraft.sections.authReferences.values["credentialReference"]
          : undefined;
      const changingAccount =
        !!selected &&
        typeof currentAccount === "string" &&
        currentAccount !== selected.credentialReference;
      const effortCommands =
        capabilities.efforts?.map((effort) => ({
          effort,
          commandId: editControl(`effort.${effort}`, () => {
            modelControls = {
              ...modelControls,
              effort,
              ...(capabilities.thinking ? { thinking: "on" as const } : {}),
            };
          }),
        })) ?? [];
      const thinkingCommands =
        capabilities.thinking?.map((thinking) => ({
          thinking,
          commandId: editControl(`thinking.${thinking}`, () => {
            const { budget: _budget, effort: _effort, ...rest } = modelControls;
            modelControls =
              thinking === "off" ? { ...rest, thinking } : { ...modelControls, thinking };
          }),
        })) ?? [];
      const budgetCommand = editControl("budget", () => {
        try {
          modelControls = validateModelControls(selected?.family ?? "", selected?.model ?? "", {
            ...modelControls,
            budget: Number(thinkingBudget.snapshot.value),
          });
          status = "Thinking budget staged · Use destination, then Save";
        } catch (error) {
          status = error instanceof Error ? error.message : "Unsupported thinking budget";
        }
      });
      const defaultCommand = editControl("default", () => {
        modelControls = {};
        thinkingBudget.setValue("");
      });
      for (const [command, publish] of [
        ["models.use", false],
        ["models.useSave", true],
      ] as const) {
        actions[command] = () => {
          if (
            !selectedForUse ||
            !available() ||
            token !== revision ||
            rowToken !== rowRevision ||
            !sameModelBrowserContext(captured, identity) ||
            selected !== selectedForUse ||
            !matchingBindings().some((entry) => entry.binding === selectedForUse)
          )
            return;
          return choose(selectedForUse, { ...identity }, revision, publish);
        };
      }
      const selectedForInspect = selected;
      actions["models.inspect"] = () => {
        if (
          !selectedForInspect ||
          !available() ||
          token !== revision ||
          rowToken !== rowRevision ||
          !sameModelBrowserContext(captured, identity) ||
          selected !== selectedForInspect ||
          !matchingBindings().some((entry) => entry.binding === selectedForInspect)
        )
          return;
        return inspect();
      };
      for (const commandId of SELECTION_COMMANDS) {
        actions[commandId] = (action) => navigate(action, commandId, captured, token, rowToken);
      }
      const items = visibleBindings.map(({ binding, index }) => {
        const commandId = `models.binding.${index}`;
        actions[commandId] = (action) => {
          if (
            !available() ||
            token !== revision ||
            rowToken !== rowRevision ||
            !sameModelBrowserContext(captured, identity) ||
            !destinationSurfaceVisible ||
            !bindings.includes(binding) ||
            !matchingBindings().some((entry) => entry.binding === binding)
          )
            return;
          if (action) {
            const result = dispatchControllerAction(selection, action, {
              commandId: "selection.select",
            });
            if (!result.ok) return;
          }
          selected = binding;
          detailPage = 0;
          modelIds = [];
          status = "Configured destination highlighted · draft unchanged";
          refresh();
        };
        return {
          id: commandId,
          commandId: boundCommand(commandId, generation),
          label: bindingLabel(binding),
          disabled: !enabled,
        };
      });
      const query = search.snapshot.value.toLocaleLowerCase();
      const reportedIds = modelIds
        .filter((id) => id.toLocaleLowerCase().includes(query))
        .slice(0, 5);
      const columns = context.viewport.columns;
      const disclosure =
        section === "details" && selected
          ? `Selected destination: ${selected.label} · ${selected.credentialReference} / ${selected.modelReference}`
          : reportedIds.length
            ? reportedIds.join(" · ")
            : "No matching reported identifiers";
      // Keep displayed graphemes intact across explicit identity pages.
      const points = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(disclosure),
        ({ segment }) => segment,
      );
      const pageSize = Math.max(1, Math.floor(columns / 2)) * 3;
      const pageCount = Math.max(1, Math.ceil(points.length / pageSize));
      const page = detailPage % pageCount;
      const compactText = points.slice(page * pageSize, (page + 1) * pageSize).join("");
      return own(
        <>
          {SELECTION_COMMANDS.map((command) => (
            <OwnedAction
              key={command}
              commandId={command}
              onAction={(action) => actions[command]?.(action)}
            />
          ))}
          <Dialog
            id={controlIds.dialog}
            label="Model destinations"
            title="Model destinations"
            open={identity.open && !closed}
            columns={columns}
            style={{ layout: { padding: 0, gap: 0 } }}
            partStyles={{ close: { style: controlStyle } }}
            dismissible
            closeCommandId={boundCommand("models.close", generation)}
            closeLabel="Close"
            closeId={controlIds.close}
            invokerId={invokerId}
          >
            <Stack direction="column" gap={0}>
              {renderTaskControls?.(columns)}
              {login ? (
                <Button
                  id={controlIds.login}
                  label="Provider login"
                  commandId={boundCommand("models.login", generation)}
                  disabled={!enabled}
                  style={controlStyle}
                />
              ) : null}
              <RichText
                columns={columns}
                wrap
                gap={0}
                blocks={[
                  {
                    kind: "paragraph",
                    text: identity.connected ? status : "Disconnected · Refresh required",
                  },
                ]}
              />
              {!canPublishDraft(identity.profileId) ? (
                <RichText
                  columns={columns}
                  wrap
                  gap={0}
                  blocks={[
                    {
                      kind: "paragraph",
                      text: "Destination draft outcome unknown · selection and Save held · Read back draft to recover",
                    },
                  ]}
                />
              ) : null}
              <Stack direction="row" gap={1}>
                <Button
                  id={controlIds.recover}
                  style={controlStyle}
                  label="Read back draft"
                  commandId={boundCommand("models.recover", generation)}
                  disabled={
                    !enabled ||
                    !unknownDrafts.has(identity.profileId) ||
                    pendingDrafts.has(identity.profileId)
                  }
                />
                <Button
                  id={controlIds.refresh}
                  style={controlStyle}
                  label="Refresh configured destinations"
                  commandId={boundCommand("models.refresh", generation)}
                  disabled={!enabled}
                />
              </Stack>
              {!compact || section === "destinations" ? (
                <Stack direction="column" gap={0}>
                  <Input
                    label="Search configured destinations"
                    controller={configuredSearch}
                    disabled={!enabled}
                    style={controlStyle}
                  />
                  <List
                    id={controlIds.list}
                    controller={selection}
                    label="Configured destinations"
                    items={items}
                    emptyLabel={
                      bindings.length
                        ? "No matching configured destinations"
                        : "No destinations loaded"
                    }
                    maxVisibleItems={compact ? 2 : 4}
                    partStyles={{
                      root: { style: { layout: { padding: 0 } } },
                      item: { style: { layout: { padding: 0 } } },
                    }}
                  />
                  <Stack direction="row" gap={1}>
                    <Button
                      id={controlIds.previous}
                      style={controlStyle}
                      label="Previous destination"
                      commandId="selection.previous"
                      disabled={!enabled || visibleBindings.length === 0}
                    />
                    <Button
                      id={controlIds.next}
                      style={controlStyle}
                      label="Next destination"
                      commandId="selection.next"
                      disabled={!enabled || visibleBindings.length === 0}
                    />
                  </Stack>
                  {selected ? (
                    <RichText
                      label="Selected destination"
                      columns={columns}
                      wrap
                      blocks={[
                        {
                          kind: "paragraph",
                          text: compact
                            ? `Selected destination: ${displayField(selected.label)}`
                            : `Selected destination: ${selected.label} · ${selected.credentialReference} / ${selected.modelReference}`,
                        },
                      ]}
                    />
                  ) : null}
                </Stack>
              ) : null}
              {changingAccount ? (
                <RichText
                  columns={columns}
                  wrap
                  gap={0}
                  blocks={[
                    {
                      kind: "paragraph",
                      text: "Different account selected. The next message carries conversation history to it; admitted work keeps its account.",
                    },
                  ]}
                />
              ) : null}
              <Stack direction="row" gap={1}>
                <Button
                  id={controlIds.use}
                  style={controlStyle}
                  label="Use destination in draft"
                  commandId={boundCommand("models.use", generation)}
                  disabled={!enabled || !selected || !canPublishDraft(identity.profileId)}
                />
                <Button
                  id={controlIds.useSave}
                  style={controlStyle}
                  label="Use and save as active model"
                  commandId={boundCommand("models.useSave", generation)}
                  disabled={
                    !enabled || !selected || !canPublishDraft(identity.profileId) || !peer.saveDraft
                  }
                />
                <Button
                  id={controlIds.inspect}
                  style={controlStyle}
                  label="Inspect reported identifiers"
                  commandId={boundCommand("models.inspect", generation)}
                  disabled={!enabled || !selected || !peer.listReportedModels}
                />
              </Stack>
              {compact ? (
                <Stack direction="row" gap={1}>
                  <Button
                    id={controlIds.destinations}
                    style={controlStyle}
                    label="Destinations"
                    commandId={boundCommand("models.destinations", generation)}
                    disabled={!enabled}
                  />
                  <Button
                    id={controlIds.details}
                    style={controlStyle}
                    label="Destination details"
                    commandId={boundCommand("models.details", generation)}
                    disabled={!enabled || !selected}
                  />
                  {section !== "destinations" ? (
                    <Button
                      id={controlIds.page}
                      style={controlStyle}
                      label="Next detail page"
                      commandId={boundCommand("models.page", generation)}
                      disabled={!enabled || pageCount < 2}
                    />
                  ) : null}
                </Stack>
              ) : null}
              {!compact || section === "reported" ? (
                <Stack direction="column" gap={0}>
                  <Input
                    label="Search reported identifiers"
                    controller={search}
                    disabled={!enabled}
                    style={controlStyle}
                  />
                  <RichText
                    label="Reported identifiers (not selectable)"
                    columns={columns}
                    wrap
                    gap={0}
                    blocks={[
                      { kind: "paragraph", text: "Reported identifiers (not selectable)" },
                      ...(compact
                        ? [{ kind: "paragraph" as const, text: compactText }]
                        : reportedIds.length
                          ? reportedIds.map((id) => ({ kind: "paragraph" as const, text: id }))
                          : [
                              {
                                kind: "paragraph" as const,
                                text: "No matching reported identifiers",
                              },
                            ]),
                    ]}
                  />
                </Stack>
              ) : null}
              {compact && section === "details" ? (
                <RichText
                  columns={columns}
                  wrap
                  gap={0}
                  blocks={[{ kind: "paragraph", text: compactText }]}
                />
              ) : null}
              {selected && (!compact || section === "details") ? (
                <Stack direction="column" gap={0}>
                  <Text
                    text={`Model controls (UNVERIFIED-OFFLINE): ${JSON.stringify(modelControls)} · Use destination, then Save`}
                  />
                  <Stack direction="row" gap={1}>
                    {effortCommands.map(({ effort, commandId }) => (
                      <Button
                        key={commandId}
                        id={controlNode(commandId)}
                        style={controlStyle}
                        label={`Effort ${effort}`}
                        commandId={commandId}
                        disabled={!enabled}
                      />
                    ))}
                  </Stack>
                  <Stack direction="row" gap={1}>
                    {thinkingCommands.map(({ thinking, commandId }) => (
                      <Button
                        key={commandId}
                        id={controlNode(commandId)}
                        style={controlStyle}
                        label={`Thinking ${thinking}`}
                        commandId={commandId}
                        disabled={!enabled}
                      />
                    ))}
                  </Stack>
                  {capabilities.budget ? (
                    <>
                      <Input
                        label={`Thinking budget (${capabilities.budget.min}-${capabilities.budget.max})`}
                        controller={thinkingBudget}
                        disabled={!enabled}
                        style={controlStyle}
                      />
                      <Button
                        id={controlNode(budgetCommand)}
                        style={controlStyle}
                        label="Apply thinking budget"
                        commandId={budgetCommand}
                        disabled={!enabled}
                      />
                    </>
                  ) : null}
                  <Button
                    id={controlNode(defaultCommand)}
                    style={controlStyle}
                    label="Model control defaults"
                    commandId={defaultCommand}
                    disabled={!enabled}
                  />
                  {!capabilities.efforts && !capabilities.thinking && !capabilities.budget ? (
                    <Text text="Effort/thinking controls unavailable for this model" />
                  ) : null}
                  <Text text={subscriptionUsageText(selected.subscriptionUsage)} />
                </Stack>
              ) : null}
              {compact && section !== "destinations" ? (
                <Text text={`Detail page ${page + 1} of ${pageCount}`} />
              ) : null}
              <RichText
                columns={columns}
                wrap
                gap={0}
                blocks={[
                  {
                    kind: "paragraph",
                    text: "Pricing and account entitlement unknown. Reported identifiers do not authorize model selection.",
                  },
                ]}
              />
            </Stack>
          </Dialog>
        </>,
      );
    },
  });
  function refresh(): void {
    if (!disposed) source.invalidate();
  }
  return {
    source,
    refresh,
    refreshBindings,
    inspect,
    recoverDraft,
    canPublishDraft,
    close,
    reopen,
    dispose() {
      disposed = true;
      login?.dispose();
      revision++;
      source.dispose();
      search.dispose();
      configuredSearch.dispose();
      selection.dispose();
    },
  };
}
