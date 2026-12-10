import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { ExternalItem, ExternalSource } from "../../runtime/profile-transfer.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Capped } from "../../ui/rounded.tsx";
import type { EditorPage } from "./editor-page.ts";
import type { Sheet } from "./sources-model.ts";
import { List } from "./transfer-view.tsx";
import { fill } from "../../text/template.ts";

type Entry = { readonly header: string } | { readonly item: ExternalItem; readonly index: number };

const entriesOf = (found: readonly ExternalSource[]): Entry[] => {
  let index = 0;
  return found.flatMap((source) => [
    { header: source.product },
    ...source.items.map((item) => ({ item, index: index++ })),
  ]);
};

/** What other tools left on this machine, per tool, with a checkbox each and a preview of what a copy would hold. */
export function SourcesSheet({
  page,
  sheet,
}: {
  readonly page: EditorPage;
  readonly sheet: Sheet;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.importSheet;
  const entries = entriesOf(sheet.found);
  // The page's tabs, profiles, notice and buttons, and the sheet's own heading, preview and footer.
  const chrome = 12;
  const rows = Math.max(
    8,
    Math.min(config.profileEditor.visibleRows, useRenderContext().viewport.rows - chrome),
  );
  const at = entries.findIndex((entry) => "item" in entry && entry.index === sheet.cursor);
  const start = Math.max(0, at - rows + 1);
  const current = entries.flatMap((entry) =>
    "item" in entry && entry.index === sheet.cursor ? [entry.item] : [],
  )[0];
  const kindText = { mcp: t.kindMcp, instructions: t.kindInstructions, skill: t.kindSkill };
  const lines = (current?.preview ?? "").split("\n");
  const shown = lines.slice(0, t.previewLines);
  return (
    <div className="flex flex-col flex-1 min-h-0 px-2 overflow-y-auto">
      <span className={`${theme.typography.strong} text-accent`}>{t.title}</span>
      <span className="text-success break-words">{t.safety}</span>
      {entries.slice(start, start + rows).map((entry) => {
        if ("header" in entry)
          return (
            <span key={`h:${entry.header}`} className={`${theme.typography.strong} text-ink`}>
              {entry.header}
            </span>
          );
        const { item, index } = entry;
        const mark =
          item.blocked !== undefined
            ? t.blockedMark
            : sheet.checked.includes(item.id)
              ? t.checkedMark
              : t.uncheckedMark;
        return (
          <Capped
            key={item.id}
            data-testid={`profile-source-${item.id}`}
            fill={index === sheet.cursor ? "bg-selected" : ""}
            radius="rounded-row"
            pad="px-1"
            capPad="px-0"
            className="flex flex-row gap-2"
            onClick={() => page.toggleItem(index)}
          >
            <span className={item.blocked === undefined ? "text-accent" : "text-subtle"}>
              {mark}
            </span>
            <span className="text-ink">{item.label}</span>
            <span className="text-subtle">{kindText[item.kind]}</span>
            <span className="text-subtle flex-1 break-words">{item.path}</span>
          </Capped>
        );
      })}
      {current?.blocked !== undefined && (
        <>
          <span className="text-accent">{t.blockedHeading}</span>
          <span className="text-warning break-words">{current.blocked}</span>
        </>
      )}
      {current !== undefined && current.blocked === undefined && (
        <>
          <span className="text-accent">{`${t.previewHeading}: ${current.label}`}</span>
          {shown.map((line, n) => (
            <span key={`${n}:${line}`} className="text-success break-words">
              {`${t.addedMark} ${line}`}
            </span>
          ))}
          {lines.length > shown.length && (
            <span className="text-subtle">
              {fill(t.moreLines, { count: lines.length - shown.length })}
            </span>
          )}
          <List
            heading={config.profileEditor.unsupportedHeading}
            items={current.unsupported}
            tone="text-subtle"
          />
          <List
            heading={config.profileEditor.secretsHeading}
            items={current.secretReferences}
            tone="text-warning"
          />
        </>
      )}
      <span className="text-subtle">{fill(t.chosenCount, { count: sheet.checked.length })}</span>
      <span className="text-subtle">{t.keys}</span>
      <div className="flex flex-row gap-2">
        <Button
          testId="profile-sources-import"
          variant="primary"
          label={t.importLabel}
          onPress={() => void page.confirmSources()}
        />
        <Button
          testId="profile-sources-cancel"
          variant="cancel"
          label={t.cancelLabel}
          onPress={() => page.closePreview()}
        />
      </div>
    </div>
  );
}
