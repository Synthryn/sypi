import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useEffect, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";
import type { ModelsSource } from "../../runtime/models.ts";
import type { McpSource } from "../../runtime/mcp.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { selectMessage } from "../../state/selectors.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { SheetFrame } from "../../ui/sheet.tsx";
import { messageMarkdown, plainText } from "../context-menu/text.ts";
import { parseSlash } from "../composer/model.ts";
import type { Feature } from "../feature.ts";
import { fill } from "../session-commands/model.ts";
import { useCopy } from "../tool-cards/copy.ts";

export const SLASH_ACTIONS = {
  logout: "session.logout",
  copy: "clipboard.copyLast",
  status: "status.open",
  bug: "bug.report",
} as const;

type Sheet =
  | { readonly kind: "none" }
  | { readonly kind: "status"; readonly rows: readonly (readonly [string, string])[] }
  | {
      readonly kind: "logout";
      readonly ask: string;
      readonly credentialId: string;
      readonly done: string;
    };

/** The package's version: the `sypi` package.json nearest above this file, in the source tree and in `dist/` alike. */
const version = (): string => {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    try {
      const found = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (found.name === "sypi") return found.version ?? "unknown";
    } catch {
      // No package.json here, or not one of ours: keep climbing.
    }
    if (dirname(dir) === dir) return "unknown";
  }
};

/** Hands the terminal's clipboard writer, which only a drawn component can reach, to the action. */
function CopyBridge({ sink }: { readonly sink: { current: (text: string) => void } }): null {
  const copy = useCopy();
  useEffect(() => {
    sink.current = copy;
  });
  return null;
}

function SheetView({
  sheet,
  close,
  confirm,
}: {
  readonly sheet: Store<Sheet>;
  readonly close: () => void;
  readonly confirm: () => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const text = config.slashCommands;
  const shown = useStore(sheet, (value) => value);
  if (shown.kind === "none") return null;
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && close()}>
      <Modal className="w-full max-w-[60ch]">
        <Dialog aria-label={shown.kind === "status" ? text.statusTitle : shown.ask}>
          <SheetFrame
            title={shown.kind === "status" ? text.statusTitle : shown.ask}
            onClose={close}
            footer={
              shown.kind === "logout" ? (
                <>
                  <Button variant="quiet" label={text.logoutNo} onPress={close} />
                  <Button variant="destructive" label={text.logoutYes} onPress={confirm} />
                </>
              ) : undefined
            }
          >
            {shown.kind === "status"
              ? shown.rows.map(([label, value]) => (
                  <div key={label} className="flex flex-row gap-2">
                    <span className="w-[14ch] shrink-0 text-subtle">{label}</span>
                    <span className="flex-1 min-w-0 truncate text-ink">{value}</span>
                  </div>
                ))
              : null}
          </SheetFrame>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * `/status`, `/copy`, `/logout` and `/bug`: the familiar commands that read or act on what other
 * features already keep (the models source, MCP, the transcript, the draft). `/bug` only fills the
 * prompt; nothing is sent anywhere.
 */
export function slashCommandsFeature(deps: {
  readonly models: ModelsSource;
  readonly mcp: McpSource;
}): Feature {
  return {
    id: "slash-commands",
    install({ slots, actions, client, app, config }) {
      const text = () => config.get().slashCommands;
      const sheet = createStore<Sheet>({ kind: "none" });
      const sink = { current: (_text: string): void => undefined };
      const none = (value: string | undefined): string =>
        value === undefined || value === "" ? text().statusNone : value;
      const toast = (message: string): void => {
        if (actions.get("toast.show") !== undefined) void actions.run("toast.show", message);
      };

      const currentAccount = async () => {
        const listing = await deps.models.models();
        if (!listing.ok) return undefined;
        const entry = listing.models.find((item) => item.key === listing.current);
        if (entry === undefined) return undefined;
        const providers = await deps.models.providers();
        const account = providers.ok
          ? providers.providers
              .flatMap((p) => p.accounts)
              .find((a) => a.credentialId === entry.credentialId)
          : undefined;
        return { entry, account };
      };

      const confirm = (): void => {
        const shown = sheet.get();
        if (shown.kind !== "logout") return;
        sheet.set({ kind: "none" });
        void deps.models.signOut(shown.credentialId).then((result) => {
          toast(result.ok ? shown.done : result.reason);
          return result;
        });
      };

      const surface = slots.register({
        slot: "palette",
        owner: "slash-commands",
        op: { kind: "add" },
        render: () => (
          <>
            <CopyBridge sink={sink} />
            <SheetView sheet={sheet} close={() => sheet.set({ kind: "none" })} confirm={confirm} />
          </>
        ),
      });

      const undo = [
        actions.provide({
          id: SLASH_ACTIONS.copy,
          title: "Copy last reply",
          run() {
            const state = client.get();
            const ids = state.entities.sessions[state.activeSessionId ?? ""]?.messageIds ?? [];
            const last = ids.findLast((id) => selectMessage(state, id)?.role === "assistant");
            const reply = last === undefined ? "" : plainText(messageMarkdown(state, [last]));
            if (reply === "") return { ok: false, reason: text().copyNone };
            sink.current(reply);
            return undefined;
          },
        }),
        actions.provide({
          id: SLASH_ACTIONS.logout,
          title: "Sign out",
          async run() {
            const found = await currentAccount();
            if (found === undefined) return { ok: false, reason: text().logoutNone };
            const provider = found.entry.providerLabel;
            const values = { provider, account: found.account?.accountId ?? "" };
            sheet.set({
              kind: "logout",
              ask: fill(text().logoutAsk, values),
              credentialId: found.entry.credentialId,
              done: fill(config.get().models.signedOutDone, { provider }),
            });
            return undefined;
          },
        }),
        actions.provide({
          id: SLASH_ACTIONS.status,
          title: "Status",
          async run() {
            const t = text();
            const runtime = app.get().runtime;
            const found = await currentAccount();
            const servers = await deps.mcp.list();
            const providers = await deps.models.providers();
            const accounts = providers.ok
              ? providers.providers.reduce((n, p) => n + p.accounts.length, 0)
              : 0;
            const connected = servers.ok
              ? servers.servers.filter((s) => s.status === "connected").length
              : 0;
            sheet.set({
              kind: "status",
              rows: [
                [t.statusVersion, version()],
                [t.statusRuntime, `node ${process.version} ${process.platform}-${process.arch}`],
                [t.statusProvider, none(found?.entry.providerLabel)],
                [t.statusModel, none(found?.entry.model ?? runtime?.model)],
                [t.statusProfile, none(runtime?.profile)],
                [t.statusWorkspace, none(runtime?.workspace)],
                [
                  t.statusConnections,
                  fill(t.statusConnectionsValue, { accounts, servers: connected }),
                ],
              ],
            });
            return undefined;
          },
        }),
        actions.provide({
          id: SLASH_ACTIONS.bug,
          title: "Report a bug",
          run() {
            const id = client.get().activeSessionId ?? "";
            const typed = client.get().ui[id]?.draft ?? "";
            // The command line that ran this action is not text to protect.
            const command = parseSlash(typed, config.get().composer.slashPrefix);
            if (typed !== "" && command?.argument !== "") {
              return { ok: false, reason: text().bugBusy };
            }
            const runtime = app.get().runtime;
            client.setDraft(
              id,
              fill(text().bugTemplate, {
                version: version(),
                platform: `${process.platform}-${process.arch}`,
                node: process.version,
                model: none(runtime?.model),
                profile: none(runtime?.profile),
                workspace: none(runtime?.workspace),
              }),
            );
            return undefined;
          },
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
