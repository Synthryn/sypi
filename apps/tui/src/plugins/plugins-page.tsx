/** @jsxImportSource @sytui/react */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Button, Dialog, Input, RichText, ScrollArea, Stack, Text } from "@sytui/react";
import type { UIActionContext } from "sytui";
import { TextInputController, createActionBinding } from "sytui/ui";
import { createReactView, type ReactView } from "../presentation/react-bridge.tsx";
import {
  OwnActions,
  boundCommand,
  resolveBound,
  trackGeneration,
} from "../presentation/owned-actions.tsx";
import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import type {
  InstalledPlugins,
  PluginInstallReview,
} from "../../../../packages/runtime/src/service/plugin-management.ts";
import { ARCHIVE_LIMITS } from "../../../../packages/runtime/src/plugins/installer.ts";
import type { NetworkDestination } from "../../../../packages/runtime/src/plugins/backends/destinations.ts";
import {
  catalogManifestMatches,
  catalogProvenanceLabel,
  parsePackageCatalog,
  readBundledPackageCatalog,
  type PackageCatalog,
} from "../../../../packages/runtime/src/plugins/catalog.ts";
import {
  isHostedEntry,
  listPackages,
  type HostedIndexClient,
  type ListedPackage,
} from "../../../../packages/runtime/src/plugins/index/client.ts";
import {
  hostedProvenanceLabel,
  originHost,
  type HostedIndex,
} from "../../../../packages/runtime/src/plugins/index/schema.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { wrapRows } from "../presentation/text-wrap.ts";
import { disclosure, registryDisclosure, requestDisclosure } from "./impact.tsx";

type Action = (context?: UIActionContext) => void | Promise<void>;
export interface PluginsPage {
  readonly source: ReactView<null>;
  readonly refresh: () => Promise<void>;
  readonly dispose: () => void;
}

const provenanceLabel = (entry: ListedPackage) =>
  isHostedEntry(entry) ? hostedProvenanceLabel(entry) : catalogProvenanceLabel(entry);
const hostedDetails = (entry: ListedPackage): string[] =>
  isHostedEntry(entry)
    ? [
        `Tag: ${entry.tag} · Publisher origin: ${entry.origin}`,
        `Archive reference (not fetched by SyPi; obtain it yourself): ${entry.artifactUrl}`,
        `Listing evidence: metadata served by ${originHost(entry.origin)}; no signature or safety review is implied.`,
      ]
    : [];

function spacer(key: string, rows: number) {
  return rows > 0 ? (
    <Stack
      key={key}
      direction="column"
      gap={0}
      style={{ layout: { height: { kind: "cells", value: rows } } }}
    />
  ) : null;
}

/** Management stays on the authenticated client route; package code never enters this view. */
export function createPluginsPage(options: {
  readonly peer: PluginManagementPeer;
  readonly connected: () => boolean;
  readonly onClose: () => void;
  readonly invokerId: string;
  readonly catalog?: PackageCatalog;
  /** Hosted discovery index; contacted only when the user chooses to search it. */
  readonly hostedIndex?: HostedIndexClient;
  readonly initialView?: "installed" | "browse";
}): PluginsPage {
  const listDestinations = options.peer.listNetworkDestinations?.bind(options.peer);
  const setDestination = options.peer.setNetworkDestination?.bind(options.peer);
  const removeDestination = options.peer.removeNetworkDestination?.bind(options.peer);
  const path = new TextInputController({ maxLength: 4096 });
  const catalog = options.catalog
    ? parsePackageCatalog(options.catalog)
    : readBundledPackageCatalog();
  let browsing = options.initialView === "browse";
  let catalogSelection: ListedPackage | undefined;
  let hosted: HostedIndex | undefined;
  let indexSearch: AbortController | undefined;
  const destinationId = new TextInputController({ maxLength: 128 });
  const destinationUrl = new TextInputController({ maxLength: 4096 });
  const credentialReference = new TextInputController({ maxLength: 128 });
  let destinationsOpen = false;
  let destinations: readonly NetworkDestination[] = [];
  let destinationMethod: NetworkDestination["method"] = "POST";
  let allowPrivateAddresses = false;
  let loopbackDevelopment = false;
  const scrollId = allocateNodeId();
  const dialogId = allocateNodeId();
  const ids = new Map<string, string>();
  const id = (command: string) => {
    let value = ids.get(command);
    if (!value) {
      value = allocateNodeId();
      ids.set(command, value);
    }
    return value;
  };
  let installed: InstalledPlugins | undefined;
  let review: PluginInstallReview | undefined;
  let selected = 0;
  let scope: "profile" | "project" | "global" = "project";
  let removalMode: "drain" | "cancel" = "drain";
  let removalConfirmation: "keep" | "purge" | undefined;
  let status = "Refresh to read installed packages";
  let busy = false;
  let updateControlBusy = false;
  let disposed = false;
  let epoch = 0;
  // The packages and review the controls act on; a new one changes every command id, so a
  // handler kept for the previous one is refused. Read at dispatch, so it is never behind the state.
  const liveGeneration = trackGeneration(() => [installed, review, selected]);
  let offset = 0;
  const actions: Record<string, Action> = {};
  const available = () => !disposed && options.connected();
  /** `fixed` commands are authored by a binding, not per generation. */
  function bind(command: string, callback: Action, fixed = false): void {
    actions[command] = (context) => {
      const expected = fixed ? command : boundCommand(command, liveGeneration());
      if (!context || !available() || context.commandId !== expected) return;
      return callback(context);
    };
  }
  function button(
    command: string,
    label: string,
    callback: Action,
    disabled = busy,
    identity = command,
  ) {
    bind(command, callback);
    return (
      <Button
        key={identity}
        id={id(identity)}
        className="w-full"
        commandId={boundCommand(command, liveGeneration())}
        label={label}
        disabled={disabled || !available()}
        style={{ layout: { height: { kind: "cells", value: 1 }, padding: 0 } }}
      >
        {label}
      </Button>
    );
  }
  /** The only network path in Browse: one bare GET, started and cancelled by the user. */
  async function searchIndex(): Promise<void> {
    const client = options.hostedIndex;
    if (!client || indexSearch || !available()) return;
    const controller = new AbortController();
    indexSearch = controller;
    status = "Searching hosted index (bare GET; no local data is sent)…";
    source.invalidate();
    try {
      const result = await client.refresh(controller.signal);
      if (disposed || controller.signal.aborted) {
        if (!disposed) status = "Search cancelled; bundled catalog and cache unchanged";
        return;
      }
      if (result.status === "unavailable") {
        status = `Hosted index unavailable (${result.reason}); bundled catalog still works`;
      } else {
        hosted = result.index;
        const hidden = result.hidden.length
          ? ` · ${result.hidden.length} changed listing(s) hidden`
          : "";
        status =
          result.status === "fresh"
            ? `Hosted index revision ${result.index.revision} · ${result.index.packages.length} community listing(s) · unsigned${hidden}`
            : `Offline or rejected (${result.reason}); showing cached index revision ${result.index.revision} from ${result.fetchedAt}`;
      }
    } catch {
      if (!disposed)
        status = controller.signal.aborted
          ? "Search cancelled; bundled catalog and cache unchanged"
          : "Hosted index search failed; bundled catalog still works";
    } finally {
      if (indexSearch === controller) indexSearch = undefined;
      source.invalidate();
    }
  }
  async function run(operation: () => Promise<void>, mutation = false): Promise<void> {
    if (busy || !available()) return;
    busy = true;
    const token = ++epoch;
    source.invalidate();
    try {
      await operation();
    } catch {
      if (!disposed && token === epoch) {
        status = mutation
          ? "Change outcome unknown; Refresh to reconcile"
          : "Request failed; Refresh or review again";
        review = undefined;
        if (mutation) installed = undefined;
      }
    } finally {
      if (!disposed && token === epoch) {
        busy = false;
        source.invalidate();
      }
    }
  }
  async function refresh(): Promise<void> {
    const result = await options.peer.listPlugins();
    removalConfirmation = undefined;
    if (!available()) return;
    installed = result;
    selected = Math.min(selected, Math.max(0, result.packages.length - 1));
    status = "Installed packages loaded";
  }
  const source = createReactView({
    initialState: null,
    controllers: { path, destinationId, destinationUrl, credentialReference },
    render: (_state, context) => {
      const columns = context.viewport.columns;
      const ownedGeneration = liveGeneration();
      const item = browsing ? undefined : installed?.packages[selected];
      const displayedReview = review;
      const binding = review?.binding ?? item?.binding;
      const manifest = binding?.manifest;
      // The label above the scroll area wraps at narrow widths; reserve its extra rows so the
      // controls below stay inside the viewport.
      const labelRows = binding
        ? Math.ceil((review?.label ?? item?.label ?? "").length / Math.max(1, columns - 6))
        : 1;
      const detailRows = Math.max(
        1,
        context.viewport.rows - (review ? 17 : item ? 25 : 14) - Math.max(0, labelRows - 1),
      );
      const details =
        binding && manifest
          ? [
              ...(catalogSelection
                ? [
                    provenanceLabel(catalogSelection),
                    `Exact source: ${catalogSelection.source}`,
                    ...hostedDetails(catalogSelection),
                    `Source manifest digest: ${catalogSelection.manifestSha256}`,
                    `Pinned archive digest: ${catalogSelection.artifactSha256}`,
                  ]
                : []),
              review?.label ?? item?.label ?? "",
              ...(review?.provisioning
                ? [
                    ...review.provisioning.lines.map((line) => `Downloads on approval: ${line}`),
                    ...review.provisioning.unavailable.map(
                      (entry) => `Managed runtime unavailable (install will be refused): ${entry}`,
                    ),
                  ]
                : []),
              ...(review
                ? [
                    ...registryDisclosure(review.registry),
                    ...requestDisclosure(review.requestImpact),
                  ]
                : []),
              `Package: ${manifest.identity.id}@${manifest.identity.version}`,
              `Origin: ${manifest.identity.origin}`,
              `Artifact digest: ${binding.sha256}`,
              `Generation: ${installed?.generation ?? "not installed"}`,
              `Permissions: ${manifest.permissionMode === "inherit-profile" ? "inherits profile permissions" : manifest.requestedCapabilities.join(", ") || "none"}`,
              ...(item && !review
                ? [
                    `Effective enable state: ${item.enabled ? "enabled" : "disabled"}; source: ${item.source}`,
                    `Runtime state: ${item.state}`,
                    ...(item.update
                      ? [
                          `Update: ${item.update.state}; retained runs: ${item.update.runs}; writers: ${item.update.writers}`,
                          ...(item.update.reason
                            ? [
                                `${item.update.state === "refused" ? "Refused" : "Committed cleanup"}: ${item.update.reason}`,
                              ]
                            : []),
                        ]
                      : []),
                    ...item.remaining.map((resource) => `Remaining: ${resource}`),
                    ...(removalConfirmation === "purge"
                      ? [
                          `Delete package data for ${manifest.identity.origin}/${manifest.identity.id}:`,
                          ...item.stateData.namespaces.map(
                            ({ profileId, namespace }) =>
                              `Profile ${profileId}: namespace ${namespace}`,
                          ),
                          ...(item.stateData.namespaces.length
                            ? []
                            : ["No attributed state namespaces"]),
                          ...(item.stateData.unattributed
                            ? [
                                "Unattributed legacy state cannot be identified safely and will be retained; deletion will report incomplete.",
                              ]
                            : []),
                        ]
                      : []),
                  ]
                : []),
            ]
          : catalogSelection
            ? [
                provenanceLabel(catalogSelection),
                `${catalogSelection.id}@${catalogSelection.version}`,
                catalogSelection.description,
                `Exact source: ${catalogSelection.source}`,
                ...hostedDetails(catalogSelection),
                `Source manifest digest: ${catalogSelection.manifestSha256}`,
                `Pinned archive digest: ${catalogSelection.artifactSha256}`,
                "Choose the separately obtained pinned local .tgz below. Review verifies archive bytes; approval is separate.",
              ]
            : [];
      // Every wrapped row is a native node and a batch holds at most 4096 records, so only the
      // rows inside the scroll window are built; spacers keep the full scrollable height.
      const detailRowsText = [...details, ...(review ? disclosure(review.impact) : [])].flatMap(
        (text) => wrapRows(text, Math.max(1, columns - 6)),
      );
      const listed = browsing && !review ? listPackages(catalog, hosted) : [];
      const leadingRows =
        listed.length +
        (!review && !browsing ? (installed?.packages.length ?? 0) : 0) +
        (installed?.packages.length === 0 ? 1 : 0);
      const windowTop = Math.min(
        offset,
        Math.max(0, leadingRows + detailRowsText.length - detailRows),
      );
      const windowStart = Math.min(detailRowsText.length, Math.max(0, windowTop - leadingRows));
      const windowEnd = Math.min(
        detailRowsText.length,
        Math.max(windowStart, windowTop + detailRows - leadingRows),
      );
      const controls = (
        <Stack direction="column" gap={0} className="col w-full">
          {options.peer.listNetworkDestinations
            ? button("plugins.destinations", "Network destinations", () =>
                run(async () => {
                  if (!listDestinations) return;
                  const result = await listDestinations();
                  if (!available()) return;
                  destinations = result;
                  destinationsOpen = true;
                  status = "Private host destinations; credentials are never displayed";
                }),
              )
            : null}
          {button(
            "plugins.refresh",
            "Refresh",
            async () => {
              try {
                await refresh();
              } catch {
                status = "Refresh failed";
              }
              source.invalidate();
            },
            false,
          )}
          <Input label="Local .tgz path" controller={path} disabled={busy || !available()} />
          {button(
            "plugins.review",
            "Review local .tgz / update",
            () =>
              run(async () => {
                review = undefined;
                const artifactPath = path.snapshot.value;
                const hash = createHash("sha256");
                const file = await open(
                  artifactPath,
                  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
                );
                try {
                  const stat = await file.stat();
                  if (!stat.isFile() || stat.size > ARCHIVE_LIMITS.archiveBytes)
                    throw new Error("Invalid local archive");
                  let length = 0;
                  for await (const bytes of file.createReadStream({
                    autoClose: false,
                    start: 0,
                    end: stat.size,
                  })) {
                    length += bytes.length;
                    hash.update(bytes);
                  }
                  if (length !== stat.size) throw new Error("Archive changed during hashing");
                } finally {
                  await file.close();
                }
                if (!available()) return;
                const sha256 = `sha256:${hash.digest("hex")}`;
                if (catalogSelection && sha256 !== catalogSelection.artifactSha256) {
                  status =
                    "Archive digest does not match the catalog pin; not reviewed or approved.";
                  return;
                }
                const result = await (
                  item
                    ? options.peer.updatePlugin.bind(options.peer)
                    : options.peer.reviewPlugin.bind(options.peer)
                )(artifactPath, sha256);
                if (!available() || path.snapshot.value !== artifactPath) return;
                if (
                  catalogSelection &&
                  !catalogManifestMatches(catalogSelection, result.binding.manifest)
                ) {
                  status =
                    "Package does not match the catalog identity, version and source manifest; not approved.";
                  return;
                }
                review = result;
                offset = 0;
                status =
                  "Review only; package not approved. Read disclosure, then explicitly approve.";
              }),
            busy || !path.snapshot.value.endsWith(".tgz"),
          )}
          {displayedReview
            ? button(
                "plugins.approve",
                "Approve reviewed installation",
                () =>
                  run(async () => {
                    if (review !== displayedReview) return;
                    review = undefined;
                    const result = await options.peer.approvePlugin(displayedReview.reviewId);
                    if (!available()) return;
                    installed = result;
                    status = "Installation approved; installed graph refreshed";
                  }, true),
                busy,
                `plugins.approve:${displayedReview.reviewId}`,
              )
            : null}
          {review
            ? button("plugins.reject", "Discard review", () => {
                review = undefined;
                source.invalidate();
              })
            : null}
          {!review && item ? (
            <Stack direction="column" gap={0}>
              {item.update?.state === "draining" ? (
                <Stack direction="column" gap={0}>
                  {(["drain", "cancel"] as const).map((mode) =>
                    button(
                      `plugins.update.${mode}`,
                      mode === "drain" ? "Drain old work" : "Cancel old work",
                      async () => {
                        if (updateControlBusy) return;
                        updateControlBusy = true;
                        status =
                          mode === "drain"
                            ? "Draining old work"
                            : "Old work cancellation requested";
                        source.invalidate();
                        try {
                          installed = await options.peer.settlePluginUpdate(
                            item.binding.manifest.identity.origin,
                            item.binding.manifest.identity.id,
                            mode,
                          );
                          status =
                            mode === "drain"
                              ? "Old work drained"
                              : "Old work cancellation settled; external effects are not rolled back";
                        } catch {
                          status = "Update control failed; Refresh to reconcile";
                        } finally {
                          updateControlBusy = false;
                          source.invalidate();
                        }
                      },
                      updateControlBusy,
                    ),
                  )}
                </Stack>
              ) : null}
              {button("plugins.scope", `Edit scope: ${scope}`, () => {
                scope = scope === "project" ? "global" : scope === "global" ? "profile" : "project";
                source.invalidate();
              })}
              {([true, false, null] as const).map((enabled) =>
                button(
                  `plugins.enabled.${enabled}`,
                  enabled === null ? "Clear override / inherit" : enabled ? "Enable" : "Disable",
                  () =>
                    run(async () => {
                      installed = await options.peer.setPluginEnabled(
                        item.binding.manifest.identity.origin,
                        item.binding.manifest.identity.id,
                        scope,
                        enabled,
                      );
                      if (available()) status = "Enable preference applied; permissions unchanged";
                    }, true),
                ),
              )}
              {button("plugins.remove-mode", `Removal mode: ${removalMode}`, () => {
                removalMode = removalMode === "drain" ? "cancel" : "drain";
                removalConfirmation = undefined;
                source.invalidate();
              })}
              <Text
                text={
                  removalMode === "drain"
                    ? "Drain: finish admitted work before removal"
                    : "Cancel: request cancellation of admitted work; external effects are not rolled back"
                }
              />
              {(["keep", "purge"] as const).map((choice) =>
                button(
                  `plugins.remove.${choice}`,
                  removalConfirmation === choice
                    ? `Confirm remove ${choice === "purge" ? "and delete data" : "(keep data)"} (${removalMode})`
                    : choice === "purge"
                      ? "Remove and delete package data"
                      : "Remove (keep data)",
                  () => {
                    if (removalConfirmation !== choice) {
                      removalConfirmation = choice;
                      offset = 0;
                      source.invalidate();
                      return;
                    }
                    return run(async () => {
                      removalConfirmation = undefined;
                      const result = await options.peer.removePlugin(
                        item.binding.manifest.identity.origin,
                        item.binding.manifest.identity.id,
                        removalMode,
                        true,
                        choice === "purge",
                      );
                      await refresh();
                      if (available())
                        status =
                          result.status === "removed"
                            ? choice === "purge"
                              ? "Package removed and package data deleted"
                              : "Package removed; data kept"
                            : `Removal incomplete: ${result.remaining.join(", ")}`;
                    }, true);
                  },
                  busy,
                  `plugins.remove.${choice}:${item.binding.sha256}:${removalMode}:${removalConfirmation === choice}`,
                ),
              )}
            </Stack>
          ) : null}
        </Stack>
      );
      const rendered = (
        <Dialog
          id={dialogId}
          open={!disposed}
          title={destinationsOpen ? "Network destinations" : "Plugins"}
          label={destinationsOpen ? "Network destinations" : "Plugins"}
          columns={columns}
          className="col bg-surface border-border rounded-lg"
          invokerId={options.invokerId}
          dismissible
          closeId={id("plugins.close")}
          closeCommandId={boundCommand("plugins.close", ownedGeneration)}
          closeLabel="Close"
          style={{
            layout: {
              padding: 0,
              gap: 0,
              height: { kind: "cells", value: Math.max(1, context.viewport.rows - 2) },
              width: { kind: "cells", value: Math.max(1, columns) },
            },
          }}
          partStyles={{
            close: { style: { layout: { height: { kind: "cells", value: 1 }, padding: 0 } } },
            title: { style: { layout: { height: { kind: "cells", value: 1 }, padding: 0 } } },
          }}
        >
          <Stack
            direction="column"
            gap={0}
            className="col w-full"
            style={{
              layout: {
                height: { kind: "cells", value: Math.max(1, context.viewport.rows - 4) },
                minHeight: 0,
                overflow: "clip",
              },
            }}
          >
            <Text text={status} style={{ layout: { height: { kind: "cells", value: 1 } } }} />
            {!destinationsOpen
              ? button("plugins.browse", browsing ? "Installed" : "Browse", () => {
                  browsing = !browsing;
                  catalogSelection = undefined;
                  review = undefined;
                  offset = 0;
                  status = browsing
                    ? `Bundled catalog revision ${catalog.revision} · No account · No network fetch`
                    : "Installed packages";
                  source.invalidate();
                  if (browsing && options.hostedIndex && !hosted)
                    void options.hostedIndex.readCache().then(
                      (cached) => {
                        if (disposed || !cached) return;
                        hosted = cached.index;
                        status = `Bundled catalog revision ${catalog.revision} · Cached hosted index revision ${cached.index.revision} (${cached.fetchedAt}) · Search to refresh`;
                        source.invalidate();
                        return undefined;
                      },
                      () => undefined,
                    );
                })
              : null}
            {browsing && !destinationsOpen && options.hostedIndex
              ? indexSearch
                ? button(
                    "plugins.index.cancel",
                    "Cancel search",
                    () => {
                      indexSearch?.abort();
                    },
                    false,
                  )
                : button("plugins.index.search", "Search hosted index", () => {
                    void searchIndex();
                  })
              : null}
            {destinationsOpen ? (
              <Stack direction="column" gap={0}>
                <Text>
                  Save replaces a destination and revokes its old revision. Packages need the new
                  id/revision and separate consent.
                </Text>
                <Text>
                  First-party services require no extra API keys. Credential references are for
                  separately trusted third-party integrations; never reuse AI-provider keys for
                  another service.
                </Text>
                <Input label="Destination id" controller={destinationId} disabled={busy} />
                <Input label="Destination URL" controller={destinationUrl} disabled={busy} />
                <Input
                  label="Credential reference (optional)"
                  controller={credentialReference}
                  disabled={busy}
                />
                {button(
                  "destinations.method",
                  `Method: ${destinationMethod}`,
                  () => {
                    destinationMethod = destinationMethod === "POST" ? "GET" : "POST";
                    source.invalidate();
                  },
                  busy,
                )}
                {button(
                  "destinations.private",
                  `Private addresses: ${allowPrivateAddresses ? "allowed" : "blocked"}`,
                  () => {
                    allowPrivateAddresses = !allowPrivateAddresses;
                    if (!allowPrivateAddresses) loopbackDevelopment = false;
                    source.invalidate();
                  },
                )}
                {button(
                  "destinations.loopback",
                  `HTTP loopback development: ${loopbackDevelopment ? "on" : "off"}`,
                  () => {
                    loopbackDevelopment = !loopbackDevelopment;
                    if (loopbackDevelopment) allowPrivateAddresses = true;
                    source.invalidate();
                  },
                )}
                {button(
                  "destinations.save",
                  "Save destination",
                  () =>
                    run(async () => {
                      if (!setDestination) return;
                      const result = await setDestination({
                        ...destinations.find((d) => d.id === destinationId.snapshot.value),
                        id: destinationId.snapshot.value,
                        url: destinationUrl.snapshot.value,
                        credentialReference: credentialReference.snapshot.value || null,
                        method: destinationMethod,
                        allowPrivateAddresses,
                        loopbackDevelopment,
                      });
                      if (!available()) return;
                      destinations = result;
                      status = "Destination saved; copy its id/revision into package preferences";
                    }, true),
                  busy || !options.peer.setNetworkDestination,
                )}
                {button(
                  "destinations.remove",
                  "Delete destination",
                  () =>
                    run(async () => {
                      if (!removeDestination) return;
                      const result = await removeDestination(destinationId.snapshot.value);
                      if (!available()) return;
                      destinations = result;
                      destinationId.setValue("");
                      destinationUrl.setValue("");
                      credentialReference.setValue("");
                      status = "Destination deleted; delivery authority revoked";
                    }, true),
                  busy ||
                    !options.peer.removeNetworkDestination ||
                    !destinations.some((d) => d.id === destinationId.snapshot.value),
                )}
                {button("destinations.back", "Back to plugins", () => {
                  destinationsOpen = false;
                  source.invalidate();
                })}
                <ScrollArea
                  followEnd={false}
                  id={scrollId}
                  label="Private destinations"
                  offsetRow={offset}
                  scrollCommandId="plugins.scroll"
                  style={{
                    layout: {
                      height: {
                        kind: "cells",
                        value: Math.max(1, context.viewport.rows - 19),
                      },
                    },
                  }}
                >
                  {destinations.map((destination, index) => (
                    <Stack key={index} direction="column" gap={0}>
                      {button(`destinations.edit.${index}`, `Edit ${destination.id}`, () => {
                        destinationId.setValue(destination.id);
                        destinationUrl.setValue(destination.url);
                        credentialReference.setValue(destination.credentialReference ?? "");
                        destinationMethod = destination.method;
                        allowPrivateAddresses = destination.allowPrivateAddresses;
                        loopbackDevelopment = destination.loopbackDevelopment;
                        source.invalidate();
                      })}
                      <Text>{`id: ${destination.id}; revision: ${destination.revision}`}</Text>
                    </Stack>
                  ))}
                  {destinations.length === 0 ? <Text>No destinations</Text> : null}
                </ScrollArea>
              </Stack>
            ) : (
              <>
                {binding ? (
                  <RichText
                    columns={Math.max(1, columns - 6)}
                    wrap
                    gap={0}
                    blocks={[{ kind: "paragraph", text: review?.label ?? item?.label ?? "" }]}
                  />
                ) : null}
                <ScrollArea
                  followEnd={false}
                  id={scrollId}
                  label="Plugin details and installation review"
                  offsetRow={offset}
                  scrollCommandId="plugins.scroll"
                  bindings={[
                    createActionBinding({
                      commandId: "plugins.scroll",
                      title: "Scroll plugin details",
                      keyboardRoutes: [],
                      pointerRoutes: [{ gesture: "scroll", button: null }],
                    }),
                    ...["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home"].map((key) =>
                      createActionBinding({
                        commandId: `plugins.scroll.${key}`,
                        title: "Scroll plugin details",
                        keyboardRoutes: [{ keys: [key] }],
                      }),
                    ),
                  ]}
                  className="col min-h-0 w-full"
                  style={{
                    layout: {
                      height: {
                        kind: "cells",
                        value: detailRows,
                      },
                    },
                  }}
                >
                  {browsing && !review
                    ? listed.map((entry, listIndex) =>
                        button(
                          isHostedEntry(entry)
                            ? `plugins.hosted.${listIndex}`
                            : `plugins.catalog.${entry.id}`,
                          `${entry.id}@${entry.version} · ${provenanceLabel(entry)}`,
                          () => {
                            catalogSelection = entry;
                            review = undefined;
                            offset = 0;
                            status = `Selected ${entry.id}; choose a local .tgz and review`;
                            source.invalidate();
                          },
                        ),
                      )
                    : null}
                  {!review && !browsing
                    ? (installed?.packages ?? []).map((entry, index) =>
                        button(
                          `plugins.select.${index}`,
                          `${entry.binding.manifest.identity.id}: ${entry.state}${entry.remaining.length ? ` (${entry.remaining.join(", ")})` : ""}`,
                          () => {
                            selected = index;
                            removalConfirmation = undefined;
                            offset = 0;
                            source.invalidate();
                          },
                        ),
                      )
                    : null}
                  {installed?.packages.length === 0 ? <Text>No installed packages</Text> : null}
                  {spacer("detail-before", windowStart)}
                  {detailRowsText.slice(windowStart, windowEnd).map((line, index) => (
                    <Text key={`detail-${windowStart + index}`} text={line} />
                  ))}
                  {spacer("detail-after", detailRowsText.length - windowEnd)}
                </ScrollArea>
                {controls}
              </>
            )}
          </Stack>
        </Dialog>
      );
      bind("plugins.close", () => options.onClose());
      for (const [key, delta] of [
        ["", 1],
        [".ArrowUp", -1],
        [".ArrowDown", 1],
        [".PageUp", -Math.min(10, detailRows)],
        [".PageDown", Math.min(10, detailRows)],
        [".Home", 0],
      ] as const) {
        bind(
          `plugins.scroll${key}`,
          () => {
            offset = key === ".Home" ? 0 : Math.max(0, offset + delta);
            source.invalidate();
          },
          true,
        );
      }
      return <OwnActions resolve={resolveBound(actions, liveGeneration)}>{rendered}</OwnActions>;
    },
  });
  let observedPath = path.snapshot.value;
  const unsubscribe = path.subscribe(() => {
    // The controller also notifies when focus commits an unchanged value; only a different path
    // invalidates the reviewed archive.
    if (path.snapshot.value !== observedPath) {
      observedPath = path.snapshot.value;
      review = undefined;
    }
    source.invalidate();
  });
  const destinationSubscriptions = [destinationId, destinationUrl, credentialReference].map(
    (controller) => controller.subscribe(() => source.invalidate()),
  );
  return {
    source,
    refresh: () => run(refresh),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      indexSearch?.abort();
      epoch++;
      unsubscribe();
      for (const detachDestination of destinationSubscriptions) detachDestination();
      source.dispose();
      path.dispose();
      destinationId.dispose();
      destinationUrl.dispose();
      credentialReference.dispose();
    },
  };
}
