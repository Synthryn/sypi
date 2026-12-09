import { version } from "../../cli/version.ts";
import { useEffect, useState, type ReactElement } from "react";
import type { ModelsSource } from "../../runtime/models.ts";
import type { McpSource } from "../../runtime/mcp.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { TextBox } from "../../ui/text-box.tsx";
import { createStore, type Store } from "../../state/create-store.ts";
import { selectMessage } from "../../state/selectors.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { messageMarkdown, plainText } from "../context-menu/text.ts";
import type { Feature } from "../feature.ts";
import { useCopy } from "../tool-cards/copy.ts";
import { codeBlocks } from "../transcript/code-blocks.ts";
import { fill } from "../../text/template.ts";

export const SLASH_ACTIONS = {
  copy: "clipboard.copyLast",
  copyPrompt: "clipboard.copyPrompt",
  status: "status.open",
  bug: "bug.report",
} as const;

type Sheet =
  | { readonly kind: "none" }
  | { readonly kind: "bug"; readonly environment: string }
  | { readonly kind: "status"; readonly rows: readonly (readonly [string, string])[] };

/** Hands the terminal's clipboard writer, which only a drawn component can reach, to the action. */
function CopyBridge({ sink }: { readonly sink: { current: (text: string) => void } }): null {
  const copy = useCopy();
  useEffect(() => {
    sink.current = copy;
  });
  return null;
}

/** `/bug`: two fields and the environment already filled in; Copy report puts the whole on the clipboard. */
function BugSheet({
  environment,
  close,
  copy,
}: {
  readonly environment: string;
  readonly close: () => void;
  readonly copy: (report: string) => void;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.slashCommands;
  const [happened, setHappened] = useState("");
  const [expected, setExpected] = useState("");
  const report = fill(text.bugTemplate, { happened, expected, environment });
  return (
    <ModalSheet
      label={text.bugTitle}
      title={text.bugTitle}
      onClose={close}
      width={72}
      footer={
        <>
          <Button variant="quiet" label={text.bugClose} onPress={close} />
          <Button
            variant="primary"
            label={text.bugCopy}
            onPress={() => {
              copy(report);
              close();
            }}
          />
        </>
      }
    >
      <div data-testid="bug-report" className="flex flex-col gap-y-row-1">
        <TextBox autoFocus label={text.bugHappened} value={happened} onChange={setHappened} />
        <TextBox label={text.bugExpected} value={expected} onChange={setExpected} />
        <span className="text-subtle break-words">{environment}</span>
      </div>
    </ModalSheet>
  );
}

function SheetView({
  sheet,
  close,
  copy,
}: {
  readonly sheet: Store<Sheet>;
  readonly close: () => void;
  readonly copy: (report: string) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const text = config.slashCommands;
  const shown = useStore(sheet, (value) => value);
  if (shown.kind === "none") return null;
  if (shown.kind === "bug")
    return <BugSheet environment={shown.environment} close={close} copy={copy} />;
  return (
    <ModalSheet label={text.statusTitle} title={text.statusTitle} onClose={close} width={60} fit>
      {shown.rows.map(([label, value]) => (
        <div key={label} className="flex flex-row gap-2">
          <span className="w-[14ch] shrink-0 text-subtle">{label}</span>
          <span className="flex-1 min-w-0 truncate text-ink">{value}</span>
        </div>
      ))}
    </ModalSheet>
  );
}

/**
 * `/status`, `/copy` and `/bug`: the familiar commands that read or act on what other
 * features already keep (the models source, MCP, the transcript, the draft). `/bug` opens a sheet to fill
 * in and copy; nothing is sent anywhere.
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

      const surface = slots.register({
        slot: "palette",
        owner: "slash-commands",
        op: { kind: "add" },
        render: () => (
          <>
            <CopyBridge sink={sink} />
            <SheetView
              sheet={sheet}
              close={() => sheet.set({ kind: "none" })}
              copy={(report) => sink.current(report)}
            />
          </>
        ),
      });

      const undo = [
        actions.provide({
          id: SLASH_ACTIONS.copy,
          title: "Copy last reply",
          run(argument) {
            const state = client.get();
            const ids = state.entities.sessions[state.activeSessionId ?? ""]?.messageIds ?? [];
            const last = ids.findLast((id) => selectMessage(state, id)?.role === "assistant");
            const reply = last === undefined ? "" : plainText(messageMarkdown(state, [last]));
            if (reply === "") return { ok: false, reason: text().copyNone };
            // `/copy 2` is the second code block of the reply, `/copy code` the last one.
            const word = argument?.trim() ?? "";
            if (word === "") {
              sink.current(reply);
              return;
            }
            const blocks = codeBlocks(reply);
            const asked = word === "code" ? blocks.length : Number(word);
            const block = Number.isInteger(asked) ? blocks[asked - 1] : undefined;
            if (block === undefined)
              return { ok: false, reason: fill(text().copyNoBlock, { n: word }) };
            sink.current(block.code);
            return undefined;
          },
        }),
        actions.provide({
          id: SLASH_ACTIONS.copyPrompt,
          title: "Copy last prompt",
          run() {
            const state = client.get();
            const ids = state.entities.sessions[state.activeSessionId ?? ""]?.messageIds ?? [];
            const last = ids.findLast((id) => selectMessage(state, id)?.role === "user");
            const prompt = last === undefined ? "" : plainText(messageMarkdown(state, [last]));
            if (prompt === "") return { ok: false, reason: text().copyNoPrompt };
            sink.current(prompt);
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
            const runtime = app.get().runtime;
            sheet.set({
              kind: "bug",
              environment: fill(text().bugEnvironment, {
                version: version(),
                platform: `${process.platform}-${process.arch}`,
                node: process.version,
                model: none(runtime?.model),
                profile: none(runtime?.profile),
                workspace: none(runtime?.workspace),
              }),
            });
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
