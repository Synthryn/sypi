/** @jsxImportSource @sytui/react */
import { type AppSource, type UIActionContext } from "sytui";
import { Button, Dialog, Input, RichText, ScrollArea, Stack, Text } from "@sytui/react";
import { createReactView, type ReactViewComponent } from "../presentation/react-bridge.tsx";
import { TextInputController } from "sytui/ui";
import type {
  ProfileGrants,
  RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  validateGrantSelector,
  type GrantSelector,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

export interface ProfileGrantsView {
  source: AppSource<number> & { readonly Component: ReactViewComponent };
  actions: Record<string, (context?: UIActionContext) => Promise<void>>;
  getActionOrigins(): readonly { commandId: string; nodeId: string }[];
  dispose(): void;
}
export function createProfileGrantsView(options: {
  profileId: string;
  peer: Pick<
    RemoteProfilePeer,
    "listProfileGrants" | "revokeProfileGrant" | "migrateLegacyCommandGrant"
  >;
  onClose(): void;
}): ProfileGrantsView {
  let displayed: ProfileGrants | null = null;
  let pending = false;
  let disposed = false;
  let generation = 0;
  let status = "";
  let migration: string | null = null;
  const selector = new TextInputController({ multiline: true });
  const workspace = new TextInputController();
  const nodes = new Map<string, () => void | Promise<void>>();
  const ids = new Map<string, string>();
  const source = createReactView({
    initialState: 0,
    render: (_state, context) => {
      nodes.clear();
      const columns = Math.max(1, context.viewport.columns - 6);
      const migrationSource = migration;
      const button = (label: string, action: () => void | Promise<void>, disabled = false) => {
        const key = `${generation}:${label}`;
        let id = ids.get(key);
        if (!id) {
          id = allocateNodeId();
          ids.set(key, id);
        }
        const captured = generation;
        nodes.set(id, async () => {
          if (!pending && !disposed && captured === generation && !disabled) await action();
        });
        return (
          <Button
            id={id}
            commandId="profile.grants.activate"
            label={label}
            disabled={pending || disabled}
          >
            {label}
          </Button>
        );
      };
      const paragraph = (text: string) => (
        <RichText columns={columns} wrap blocks={[{ kind: "paragraph", text }]} />
      );
      return (
        <Dialog title="Permissions → Grants" label="Profile grants" modal>
          <ScrollArea followEnd={false} label="Profile grants list">
            <Stack direction="column" gap={1}>
              {paragraph(
                `Profile: ${options.profileId} · Changes apply immediately, independently of unsaved profile drafts. Viewing another profile does not switch the active run owner.`,
              )}
              {paragraph(
                `Mode: ${displayed?.commandApprovalMode ?? "always-ask"} · Managed checks are not OS confinement. Hard/manual gates always win.`,
              )}
              {button("Refresh grants", refresh)}
              {displayed?.grants.length === 0 ? (
                <Text text="No effective local persistent grants." />
              ) : null}
              {displayed
                ? displayed.grants.map((grant) => (
                    <Stack key={grant.id} direction="column" gap={1}>
                      {paragraph(
                        `Selector: ${JSON.stringify(grant.selector)} · Scope: ${JSON.stringify(grant.scope)} · Status: ${grant.status} · Revision: ${grant.revision} · Source: ${grant.source} · Consent: ${grant.createdByConsentId}`,
                      )}
                      {paragraph(
                        `Risk: ${grant.scope.kind === "all-workspaces" ? "HIGH RISK across workspaces. " : ""}${grant.family === "file" ? "Reads disclose data; writes/edits alter files." : grant.family === "command" ? "Commands run code with OS access, may spawn processes and use the network." : "Tools and plugins may have external effects."}`,
                      )}
                      {button(
                        `Revoke ${grant.id}`,
                        async () => {
                          const snapshot = displayed;
                          if (snapshot)
                            await mutate(() => options.peer.revokeProfileGrant(snapshot, grant));
                        },
                        grant.status !== "active",
                      )}
                    </Stack>
                  ))
                : null}
              {displayed
                ? displayed.legacySources.map((legacy) => (
                    <Stack key={legacy.sourceId} direction="column" gap={1}>
                      {paragraph(
                        `Source: legacy configured authority · ${legacy.sourceId} · ${legacy.executable} · Folder and descendants: ${legacy.directory} · Any argv · Manual approval required: ${legacy.requireUserApproval} · Status: ${legacy.status} · HIGH RISK: arbitrary program arguments.`,
                      )}
                      {button(
                        `Migrate legacy ${legacy.sourceId}`,
                        () => {
                          generation++;
                          nodes.clear();
                          migration = legacy.sourceId;
                          selector.setValue("");
                          workspace.setValue("");
                          invalidate();
                        },
                        legacy.status !== "configured",
                      )}
                    </Stack>
                  ))
                : null}
              {migration ? (
                <Stack direction="column" gap={1}>
                  {paragraph(
                    `Migrate ${migration} to profile ${options.profileId}. Choose an explicit workspace identity and command selector. This disables the legacy source; it does not copy historical argv. HIGH RISK: review all selector fields.`,
                  )}
                  <Input controller={workspace} label="Destination workspace identity" />
                  <Input controller={selector} label="Explicit command selector JSON" multiline />
                  {button("Confirm legacy migration", async () => {
                    const snapshot = displayed;
                    const sourceId = migrationSource;
                    if (!snapshot || !sourceId) return;
                    await mutate(async () => {
                      const parsed = JSON.parse(selector.snapshot.value) as GrantSelector;
                      const scope = {
                        kind: "workspace" as const,
                        workspaceId: workspace.snapshot.value,
                      };
                      validateGrantSelector(parsed, scope);
                      if (parsed.family !== "command") throw new Error("Choose a command selector");
                      return options.peer.migrateLegacyCommandGrant(
                        snapshot,
                        sourceId,
                        parsed,
                        scope,
                        true,
                      );
                    });
                  })}
                  {button("Cancel migration", () => {
                    generation++;
                    nodes.clear();
                    migration = null;
                    invalidate();
                  })}
                </Stack>
              ) : null}
              {status ? paragraph(status) : null}
              {button("Back to Profile Settings", () => options.onClose())}
            </Stack>
          </ScrollArea>
        </Dialog>
      );
    },
  });
  function invalidate() {
    if (!disposed) source.updateState((revision) => revision + 1);
  }
  async function mutate(action: () => Promise<ProfileGrants>) {
    pending = true;
    generation++;
    nodes.clear();
    invalidate();
    try {
      displayed = await action();
      migration = null;
      status = "Runtime confirmed the grant change.";
    } catch (error) {
      status = `Grant change unconfirmed: ${String(error)}. Refresh before retrying.`;
      displayed = null;
    } finally {
      pending = false;
      invalidate();
    }
  }
  async function refresh() {
    await mutate(() => options.peer.listProfileGrants(options.profileId));
  }
  void refresh();
  return {
    source,
    getActionOrigins: () =>
      [...nodes.keys()].map((nodeId) => ({ commandId: "profile.grants.activate", nodeId })),
    actions: {
      "profile.grants.activate": async (context?: UIActionContext) => {
        if (
          !context ||
          context.commandId !== "profile.grants.activate" ||
          (context.inputRoute !== "keyboard" && context.inputRoute !== "pointer")
        )
          return;
        await nodes.get(context.nodeId)?.();
      },
    },
    dispose() {
      disposed = true;
      generation++;
      nodes.clear();
      source.dispose();
    },
  };
}
