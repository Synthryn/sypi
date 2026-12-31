import type { ReactElement, ReactNode } from "react";
import type { McpServerSetting } from "../../../../../packages/runtime/src/mcp/settings.ts";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { parseFrontmatter } from "../../../../../packages/runtime/src/skills/frontmatter.ts";
import type { ImportView } from "../../runtime/profile-transfer.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { SectionHeader } from "../../ui/surfaces.tsx";
import { launchLine } from "../mcp/launch.ts";
import { warningText } from "../profiles/transfer-view.tsx";
import { ReadingSheet } from "../reading-sheet.tsx";

/** What starts or reaches the server, and the names of the values it is sent. */
function serverLines({ transport }: McpServerSetting, passes: string): readonly string[] {
  const [line, names = []] =
    transport.kind === "stdio"
      ? [launchLine(transport.command, transport.argv), transport.env]
      : [showForApproval(transport.url), transport.headers];
  return names.length === 0 ? [line] : [line, fill(passes, { names: names.join(", ") })];
}

const describedAs = (source: string): readonly string[] => {
  const description = parseFrontmatter(source)?.fields.get("description");
  return typeof description === "string" ? description.split(/\r?\n/u) : [];
};

const lines = (items: readonly string[], tone: string): ReactNode =>
  items.map((item, at) => (
    <span key={`${at}:${item}`} className={`${tone} break-words`}>
      {showForApproval(item, "\t")}
    </span>
  ));

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col">
      <SectionHeader title={title} />
      {children}
    </div>
  );
}

/**
 * Everything a profile made from outside files would hold, uncut: the model reads the instructions
 * and the skills' names and descriptions at once. Nothing is made before all of it was shown.
 */
export function ImportSheet({
  view,
  text,
  testId,
  notice,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly view: ImportView;
  readonly text: Readonly<
    Record<
      "title" | "nothing" | "taken" | "left" | "references" | "servers" | "confirm" | "cancel",
      string
    >
  >;
  /** Its buttons are `<testId>-confirm` and `<testId>-cancel`. */
  readonly testId: string;
  /** Why the last attempt was refused; the page's own notice lies under the sheet. */
  readonly notice: string | undefined;
  readonly busy: boolean;
  readonly onConfirm: () => Promise<void>;
  readonly onCancel: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { importSheet, profileEditor } = config;
  const gate = useGrantGate(JSON.stringify(view));
  const instructions = view.document.instructions.text;
  const list = (title: string, items: readonly string[], tone: string): ReactNode =>
    items.length > 0 && <Section title={title}>{lines(items, tone)}</Section>;
  return (
    <ReadingSheet
      label={text.title}
      title={text.title}
      width={config.extensions.reviewWidth}
      onClose={onCancel}
      {...(notice === undefined || notice === ""
        ? {}
        : { pinned: <span className="text-warning break-words">{notice}</span> })}
      footer={
        <>
          <Button
            testId={`${testId}-cancel`}
            variant="cancel"
            label={text.cancel}
            onPress={onCancel}
          />
          <GrantButton
            testId={`${testId}-confirm`}
            autoFocus
            rest={gate.rest}
            pending={busy}
            label={text.confirm}
            onPress={() => gate.allow(() => void onConfirm())}
          />
        </>
      }
    >
      <GrantText gate={gate} className={theme.spacing[config.density].gap}>
        <div className="flex flex-col">
          <span className="text-success break-words">{text.nothing}</span>
          {lines(
            view.warnings.map((warning) => warningText(warning, profileEditor)),
            "text-warning",
          )}
        </div>
        {list(text.taken, view.mapped, "text-ink")}
        {instructions !== "" &&
          list(importSheet.instructionsHeading, instructions.split(/\r?\n/u), "text-ink")}
        {view.servers.length > 0 && (
          <Section title={text.servers}>
            {view.servers.map((server) => (
              <div key={server.id} className="flex flex-col">
                <span className={`${theme.typography.strong} text-ink break-words`}>
                  {showForApproval(server.id)}
                </span>
                {lines(serverLines(server, importSheet.serverPasses), "text-subtle")}
              </div>
            ))}
          </Section>
        )}
        {view.skills.length > 0 && (
          <Section title={importSheet.skillsHeading}>
            {view.skills.map(({ name, source }) => (
              <div key={name} className="flex flex-col">
                <span className={`${theme.typography.strong} text-ink break-words`}>{name}</span>
                {lines(describedAs(source), "text-subtle")}
              </div>
            ))}
            <span className="text-warning break-words">
              {fill(importSheet.skillsNote, {
                folders: [...new Set(view.skills.map(({ from }) => from))].join(", "),
              })}
            </span>
          </Section>
        )}
        {list(text.left, view.unsupported, "text-subtle")}
        {list(text.references, view.secretReferences, "text-warning")}
      </GrantText>
    </ReadingSheet>
  );
}
