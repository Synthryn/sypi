import { version } from "../../../../../packages/runtime/src/package-version.ts";
import { useState, type ReactElement } from "react";
import type { ModelsSource } from "../../runtime/models.ts";
import type { McpSource } from "../../runtime/mcp.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { TextBox } from "../../ui/text-box.tsx";
import { createStore, type Store } from "../../state/create-store.ts";
import { selectMessage } from "../../state/selectors.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { ListRow } from "../../ui/list.tsx";
import { messageMarkdown, plainText } from "../context-menu/text.ts";
import type { Feature } from "../feature.ts";
import { CopyBridge, type Copy } from "../tool-cards/copy.ts";
import { codeBlocks } from "../transcript/code-blocks.ts";
import { fill } from "../../text/template.ts";

const SLASH_ACTIONS = {
  copy: "clipboard.copyLast",
  copyCode: "clipboard.copyCode",
  copyPrompt: "clipboard.copyPrompt",
  status: "status.open",
  bug: "bug.report",
} as const;

/** One assistant reply the `/copy` sheet offers: its number counts from the session's first reply. */
interface Reply {
  readonly n: number;
  readonly text: string;
  /** As the model wrote it, fences included. */
  readonly markdown: string;
}

const SNIPPET_CHARS = 90;

/** The first words of a reply on one line. */
function snippet(text: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > SNIPPET_CHARS ? `${line.slice(0, SNIPPET_CHARS - 1)}…` : line;
}

type Sheet =
  | { readonly kind: "none" }
  | { readonly kind: "bug"; readonly environment: string }
  | { readonly kind: "copy"; readonly replies: readonly Reply[] }
  | { readonly kind: "status"; readonly rows: readonly (readonly [string, string])[] };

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
  if (shown.kind === "copy")
    return (
      <ModalSheet label={text.copyTitle} title={text.copyTitle} onClose={close} width={80}>
        <div data-testid="copy-replies" className="flex flex-col">
          {shown.replies.map((reply) => (
            <ListRow
              key={reply.n}
              testId={`copy-reply-${reply.n}`}
              title={fill(text.copyReply, { n: reply.n })}
              subtitle={snippet(reply.text)}
              onPress={() => {
                copy(reply.text);
                close();
              }}
            />
          ))}
        </div>
      </ModalSheet>
    );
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
      const sink: { current: Copy } = { current: () => undefined };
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
          run(argument) {
            const state = client.get();
            const ids = state.entities.sessions[state.activeSessionId ?? ""]?.messageIds ?? [];
            const replies: Reply[] = ids
              .filter((id) => selectMessage(state, id)?.role === "assistant")
              .map((id) => messageMarkdown(state, [id]))
              .flatMap((markdown, index) => {
                const reply = plainText(markdown);
                return reply === "" ? [] : [{ n: index + 1, text: reply, markdown }];
              });
            const last = replies.at(-1);
            if (last === undefined) return { ok: false, reason: text().copyNone };
            const [word = "", rest = ""] = (argument?.trim() ?? "").split(/\s+/u, 2);
            // `/copy` lists the replies to pick from; `/copy 3` copies reply 3, `/copy last` the last.
            if (word === "") {
              sheet.set({ kind: "copy", replies: replies.toReversed() });
              return undefined;
            }
            if (word === "last") {
              sink.current(last.text);
              return undefined;
            }
            // `/copy code` is the last code block of the last reply, `/copy code 2` its second.
            if (word === "code") {
              const blocks = codeBlocks(last.markdown);
              const asked = rest === "" ? blocks.length : Number(rest);
              const block = Number.isInteger(asked) ? blocks[asked - 1] : undefined;
              if (blocks.length === 0) return { ok: false, reason: text().copyNoCode };
              if (block === undefined)
                return {
                  ok: false,
                  reason: fill(text().copyNoBlock, { n: rest, count: blocks.length }),
                };
              sink.current(block.code);
              return undefined;
            }
            const reply = replies.find((item) => item.n === Number(word));
            if (reply === undefined)
              return {
                ok: false,
                reason: fill(text().copyNoReply, { n: word, count: replies.length }),
              };
            sink.current(reply.text);
            return undefined;
          },
        }),
        actions.provide({
          id: SLASH_ACTIONS.copyCode,
          run: () => actions.run(SLASH_ACTIONS.copy, "code"),
        }),
        actions.provide({
          id: SLASH_ACTIONS.copyPrompt,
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
