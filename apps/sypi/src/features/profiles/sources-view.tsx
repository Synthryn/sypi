import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { TreeList } from "../onboarding/import-step.tsx";
import type { EditorPage } from "./editor-page.ts";
import { currentItem, sheetRows, type Sheet } from "./sources-model.ts";
import { List } from "./transfer-view.tsx";
import { fill } from "../../text/template.ts";

/** What other tools left on this machine as a file tree, with a checkbox each and a preview of what a copy would hold. */
export function SourcesSheet({
  page,
  sheet,
}: {
  readonly page: EditorPage;
  readonly sheet: Sheet;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.importSheet;
  const rows = sheetRows(sheet, t.folderRows);
  // The page's tabs, profiles, notice and buttons, and the sheet's own heading, preview and footer.
  const chrome = 12;
  const shown = Math.max(
    8,
    Math.min(config.profileEditor.visibleRows, useRenderContext().viewport.rows - chrome),
  );
  const start = Math.max(0, sheet.cursor - shown + 1);
  const current = currentItem(sheet, t.folderRows);
  const lines = (current?.preview ?? "").split("\n");
  const previewed = lines.slice(0, t.previewLines);
  return (
    <div className="flex flex-col flex-1 min-h-0 px-2 overflow-y-auto">
      <span className={`${theme.typography.strong} text-primary`}>{t.title}</span>
      <span className="text-success break-words">{t.safety}</span>
      <TreeList
        rows={rows.slice(start, start + shown)}
        from={start}
        cursor={sheet.cursor}
        picked={sheet.picked}
        text={{
          picked: t.checkedMark,
          unpicked: t.uncheckedMark,
          somePicked: t.somePickedMark,
          blocked: t.blockedMark,
          open: t.openMark,
          closed: t.closedMark,
          everything: t.everything,
          project: t.project,
          loadMore: t.loadMore,
          kind: { mcp: t.kindMcp, instructions: t.kindInstructions, skill: t.kindSkill },
        }}
        actions={{
          testId: "profile-source",
          open: (at) => page.openRow(at),
          pick: (at) => page.toggleItem(at),
          more: (at) => page.loadMore(at),
        }}
      />
      {current?.blocked !== undefined && (
        <>
          <span className="text-primary">{t.blockedHeading}</span>
          <span className="text-warning break-words">{current.blocked}</span>
        </>
      )}
      {current !== undefined && current.blocked === undefined && (
        <>
          <span className="text-primary">{`${t.previewHeading}: ${current.label}`}</span>
          {previewed.map((line, n) => (
            <span key={`${n}:${line}`} className="text-success break-words">
              {`${t.addedMark} ${line}`}
            </span>
          ))}
          {lines.length > previewed.length && (
            <span className="text-subtle">
              {fill(t.moreLines, { count: lines.length - previewed.length })}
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
      <span className="text-subtle">{fill(t.chosenCount, { count: sheet.picked.length })}</span>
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
