import type { ReactElement, ReactNode } from "react";
import { parseMetaAddress } from "../../../../../packages/protocol/src/meta-address.ts";
import { useAddressKinds } from "../addresses/kinds.ts";
import { CodeBlock, Markdown } from "sytui";
import type { ToolKind } from "../../config/domains/tools.ts";
import {
  maskFileForDisplay,
  maskForDisplay,
  maskPatchForDisplay,
  maskResultForDisplay,
} from "../../redaction.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { AddressLink } from "./address-link.tsx";
import { Arguments } from "./arguments.tsx";
import { PluginBody } from "./plugin-body.tsx";
import { pluginNames, toolNaming } from "./plugin-names.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { pictureOf } from "../images/results.tsx";
import { AskBody, JobLink, WaitBody } from "./call-results.tsx";
import { isBackground } from "./call-model.ts";
import { useCopy } from "./copy.ts";
import { asPatch, DiffBody } from "./diff-body.tsx";
import { newHunkSources } from "./hunks.ts";
import { harLines } from "./har-model.ts";
import { LargeDiff } from "./large-diff.tsx";
import { parseJsonResult } from "./structured-model.ts";
import { StructuredResult } from "./structured.tsx";
import { hasWebResult, WebBody } from "./web-body.tsx";
import {
  byteRange,
  commandLine,
  diffOf,
  exitCode,
  filePathOf,
  languageOf,
  linesOf,
  mcpParts,
  prettyJson,
  readRange,
  str,
  type Call,
} from "./model.ts";
import { searchMatches } from "./search-model.ts";
import { FolderBody, GlobBody } from "./file-bodies.tsx";
import { folderListing, globMatches, imageCaption, noticeOf } from "./file-results.ts";

interface RowsProps {
  readonly client: ClientStore;
  readonly sessionId: string;
  /** Key under which the session remembers that this body is shown in full. */
  readonly stateKey: string;
  readonly lines: readonly string[];
  /** Keep the end instead of the start (command output: the tail is what matters). */
  readonly tail?: boolean;
  readonly render: (text: string) => ReactNode;
}

/** At most `tools.bodyRows` rows, with a button to show every row and one to shorten again. */
function Rows({
  client,
  sessionId,
  stateKey,
  lines,
  tail = false,
  render,
}: RowsProps): ReactElement {
  const { config } = useEnvironment();
  const t = config.tools;
  const all = useStore(client, (s) => stateKey in selectSessionUi(s, sessionId).expanded);
  if (lines.length === 0) return <></>;
  const hidden = Math.max(0, lines.length - t.bodyRows);
  const shown =
    all || hidden === 0 ? lines : tail ? lines.slice(hidden) : lines.slice(0, t.bodyRows);
  const toggle =
    hidden === 0 ? null : (
      <Button
        label={all ? t.lessLabel : t.moreLabel.replace("{n}", String(hidden))}
        variant="quiet"
        size="compact"
        iconOnly={false}
        className="self-start text-accent"
        onPress={() => client.toggleExpanded(sessionId, stateKey)}
      />
    );
  return (
    <div className="flex flex-col">
      {tail && toggle}
      {render(shown.join("\n"))}
      {!tail && toggle}
    </div>
  );
}

/** Copies the patch as drawn, secrets masked; the label is a setting and an empty one hides the button. */
function CopyDiff({ patch }: { readonly patch: string }): ReactElement {
  const { config } = useEnvironment();
  const copy = useCopy();
  const label = config.diff.copyLabel;
  if (label === "" || patch === "") return <></>;
  return (
    <Button
      label={label}
      variant="quiet"
      size="compact"
      iconOnly={false}
      onPress={() => copy(patch)}
    />
  );
}

/** One button per hunk copying only that hunk's new text; the label is a setting and an empty one hides them. */
function CopyHunks({ patch }: { readonly patch: string }): ReactElement {
  const { config } = useEnvironment();
  const copy = useCopy();
  const label = config.copy.hunk;
  if (label === "") return <></>;
  return (
    <>
      {newHunkSources(asPatch(patch)).map((source, index) => (
        // The hunks of a patch have no identity but their position.
        <Button
          key={index}
          label={label.replace("{n}", String(index + 1))}
          variant="quiet"
          size="compact"
          iconOnly={false}
          onPress={() => copy(source)}
        />
      ))}
    </>
  );
}

/** Most address links one search card offers. */
const MAX_ADDRESS_LINKS = 8;

const plain = (text: string): ReactElement => <p className="text-ink break-words">{text}</p>;

export interface BodyProps {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly cardId: string;
  readonly kind: ToolKind;
  readonly call: Call;
  readonly output: string;
  /** The exit code the runtime reported; without one it is read from the end of the output. */
  readonly exitCode?: number | undefined;
  /** A failed package tool: its raw id and arguments are folded away, not the card's content. */
  readonly failed?: boolean;
}

const code =
  (language: string, first = 1) =>
  (text: string) => (
    <CodeBlock code={text} language={language} lineNumbers={first > 0} firstLineNumber={first} />
  );

/** A JSON result as the structured card; `undefined` for text, which the kind's own body draws. */
function resultOf(output: string): ReactElement | undefined {
  const value = parseJsonResult(output);
  return value === undefined ? undefined : <StructuredResult value={value} />;
}

/** The table or text of a JSON result that also lists pictures; `undefined` when it has neither. */
function alongsidePicture(output: string): ReactElement | undefined {
  const value = parseJsonResult(output);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  if (!["columns", "rows", "text", "cells"].some((key) => key in value)) return undefined;
  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "paths"));
  return <StructuredResult value={rest} />;
}

/** The expanded part of a card: what the call did, drawn per kind. */
export function Body(props: BodyProps): ReactElement | null {
  const { client, sessionId, cardId, kind, call } = props;
  const { config, theme } = useEnvironment();
  const names = useStore(pluginNames, (s) => s);
  const kinds = useAddressKinds();
  // Commands, paths and what a program printed are code: they never take the proportional face.
  // The face goes on a text node of its own: on a wrapping paragraph it would not reach the text.
  const mono = (text: string): ReactElement => (
    <span className={`text-ink break-words ${theme.typography.mono}`}>{text}</span>
  );
  // Secrets in a call's text are masked as drawn; the call the runtime ran is untouched.
  const mask = (text: string): string => maskForDisplay(text, config);
  const output = maskResultForDisplay(props.output, config);
  const rows = (lines: readonly string[], render: RowsProps["render"], tail = false) => (
    <Rows
      client={client}
      sessionId={sessionId}
      stateKey={`${cardId}:all`}
      lines={lines}
      tail={tail}
      render={render}
    />
  );
  const { args } = call;
  const picture = pictureOf(config.images, kind === "read", filePathOf(kind, call), output);
  // A result that also carries a table or text (an eval cell) shows it above the pictures.
  if (picture !== undefined) {
    const extra = kind === "read" ? undefined : alongsidePicture(output);
    const caption = kind === "read" ? imageCaption(output, config.search) : undefined;
    return extra === undefined && caption === undefined ? (
      picture
    ) : (
      <div className="flex flex-col">
        {caption !== undefined && <span className="text-subtle">{caption}</span>}
        {extra}
        {picture}
      </div>
    );
  }
  const notice = config.search.showNotice ? noticeOf(output) : undefined;
  const warned =
    notice === undefined ? null : <span className="text-warning break-words">{mask(notice)}</span>;
  if (kind === "web" && hasWebResult(call, output)) {
    return (
      <WebBody client={client} sessionId={sessionId} cardId={cardId} call={call} output={output} />
    );
  }
  switch (kind) {
    case "read": {
      const path = str(args, "path", "file", "filePath", "file_path") || call.text;
      const folder = folderListing(output);
      if (folder !== undefined) {
        return (
          <div className="flex flex-col">
            <AddressLink path={path} />
            <FolderBody folder={folder}>{rows(folder.lines, mono)}</FolderBody>
          </div>
        );
      }
      const first = readRange(args)?.first ?? 1;
      const bytes = byteRange(args);
      const lines = linesOf(maskFileForDisplay(output, path, config));
      return (
        <div className="flex flex-col">
          {bytes !== undefined && (
            <span className="text-subtle">{`bytes ${bytes.from}-${bytes.to}`}</span>
          )}
          <AddressLink path={path} />
          {rows(lines, code(languageOf(path), first))}
        </div>
      );
    }
    case "write": {
      const path = str(args, "path", "file", "filePath", "file_path") || call.text;
      const content = maskFileForDisplay(str(args, "content", "text"), path, config) || output;
      const mode = str(args, "mode");
      return (
        <div className="flex flex-col">
          {mode !== "" && <span className="text-subtle">{mode}</span>}
          {warned}
          {rows(linesOf(content), code(languageOf(path)))}
        </div>
      );
    }
    case "edit": {
      const path = str(args, "path", "file", "filePath", "file_path") || call.text;
      const raw = diffOf(call, output);
      // A summary line instead of a diff has no markers to keep; it is masked as text.
      const lines = linesOf(
        /^[+@-]/mu.test(raw) ? maskPatchForDisplay(raw, path, config) : mask(raw),
      );
      const { modalLines } = config.diff;
      const whole = lines.join("\n");
      // A change whose diff was not kept (an expired original) is its summary line, not an empty diff.
      const drawn = lines.some((line) => /^[+@-]/u.test(line));
      return (
        <div className="flex flex-col">
          {!drawn ? (
            rows(lines, mono, true)
          ) : modalLines > 0 && lines.length > modalLines ? (
            <LargeDiff diff={whole} />
          ) : (
            rows(lines, (text) => <DiffBody diff={text} />)
          )}
          {warned}
          <div className="flex flex-row flex-wrap gap-x-2 items-center">
            <CopyDiff patch={whole} />
            <CopyHunks patch={whole} />
          </div>
        </div>
      );
    }
    case "bash": {
      const status = props.exitCode ?? exitCode(output);
      const command = mask(commandLine(call));
      return (
        <div className="flex flex-col">
          {/* The header already says a one-line command; a script is shown whole. */}
          {command.includes("\n") && (
            <span
              className={`text-ink break-words ${theme.typography.mono}`}
            >{`$ ${command}`}</span>
          )}
          {isBackground(args, output) && (
            <JobLink client={client} toolCallId={cardId} output={output} />
          )}
          {rows(
            linesOf(output),
            status !== undefined && status !== 0
              ? (text) => (
                  <span className={`text-danger break-words ${theme.typography.mono}`}>{text}</span>
                )
              : mono,
            true,
          )}
        </div>
      );
    }
    case "search": {
      const globbed = globMatches(output);
      if (globbed !== undefined)
        return <GlobBody found={globbed}>{rows(globbed.lines, mono)}</GlobBody>;
      const found = searchMatches(output, config.search);
      const own = str(args, "path", "file", "filePath", "file_path");
      // The searched address and the addresses that matched, each a line that opens it.
      const links = [...new Set([own, ...(found?.paths ?? [])])]
        .filter((path) => path.startsWith("@") && parseMetaAddress(path, kinds).ok)
        .slice(0, MAX_ADDRESS_LINKS);
      const opens = links.map((path) => <AddressLink key={path} path={path} />);
      if (found === undefined) {
        return opens.length === 0 ? (
          rows(linesOf(output), mono)
        ) : (
          <div className="flex flex-col">
            {opens}
            {rows(linesOf(output), mono)}
          </div>
        );
      }
      return (
        <div className="flex flex-col">
          <span className="text-subtle">
            {config.search.matchesLabel
              .replace("{n}", String(found.lines.length))
              .replace("{files}", String(found.files))}
          </span>
          {opens}
          {rows(found.lines, mono)}
          {found.truncated && <span className="text-warning">{config.search.truncatedLabel}</span>}
        </div>
      );
    }
    case "mcp": {
      const result = prettyJson(output);
      const structured = resultOf(output);
      const input = mask(
        Object.keys(args).length === 0 ? call.text : JSON.stringify(args, null, 2),
      );
      return (
        <div className="flex flex-col">
          <span className="text-subtle">{mcpParts(call.name).tool}</span>
          {input !== "" && <CodeBlock code={input} language="json" />}
          {structured ??
            (config.mcp.renderMarkdownResults && !result.json && result.text.trim() !== "" ? (
              <Markdown source={result.text} streaming={false} />
            ) : (
              rows(linesOf(result.text), code(result.json ? "json" : "", 0))
            ))}
        </div>
      );
    }
    case "plugin":
      return resultOf(output) ?? <PluginBody output={output} />;
    case "wait":
      return <WaitBody sessionId={sessionId} output={output} />;
    case "ask":
      return <AskBody call={call} output={output} />;
    case "har": {
      const lines = harLines(output, config.har);
      return rows(lines ?? linesOf(output), mono);
    }
    case "web":
    case "skill":
    case "other": {
      const input = mask(Object.keys(args).length === 0 ? "" : JSON.stringify(args, null, 2));
      const typed = kind === "other" ? resultOf(output) : undefined;
      return (
        <div className="flex flex-col">
          {kind === "other" && (
            <Arguments
              json={input}
              rawId={toolNaming(names, call.name) === undefined ? "" : call.name}
              hidden={typed !== undefined || props.failed === true}
            />
          )}
          {typed ?? rows(linesOf(output), plain)}
        </div>
      );
    }
  }
}
