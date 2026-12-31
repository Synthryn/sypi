import { useState, type ReactElement } from "react";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { ProfileTransferWarning } from "../../runtime/profile-transfer.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { LoadMore } from "../../ui/list.tsx";
import type { EditorPage } from "./editor-page.ts";
import type { Preview } from "./editor-model.ts";

const WARNING_TEXT: Readonly<Record<ProfileTransferWarning, keyof ProfileEditorConfig>> = {
  "missing-follow-source": "warnMissingFollow",
  "auth-bindings-unbound": "warnAuth",
  "unsafe-instructions-omitted": "warnUnsafe",
  "skills-unbound": "warnSkills",
  "plugin-mcp-dependencies-unsupported": "warnPlugins",
  "permissions-and-authority-omitted": "warnPermissions",
};

/** The words for one transfer warning, from the settings. */
export const warningText = (warning: ProfileTransferWarning, labels: ProfileEditorConfig): string =>
  String(labels[WARNING_TEXT[warning]]);

export function List({
  heading,
  items,
  tone,
}: {
  readonly heading: string;
  readonly items: readonly string[];
  readonly tone: string;
}): ReactElement | null {
  const { config } = useEnvironment();
  const [limit, setLimit] = useState(config.profileEditor.listLimit);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col">
      <span className="text-primary">{heading}</span>
      {items.slice(0, limit).map((item) => (
        <span key={item} className={`${tone} break-words`}>
          {item}
        </span>
      ))}
      <LoadMore
        left={items.length - limit}
        onPress={() => setLimit(limit + config.profileEditor.listLimit)}
      />
    </div>
  );
}

/** What a portable copy leaves out: the warnings first, the document only after review. */
export function ExportPanel({
  page,
  preview,
}: {
  readonly page: EditorPage;
  readonly preview: Extract<Preview, { kind: "export" }>;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const warnings = preview.view.warnings.map((warning) => warningText(warning, text));
  return (
    <div className="flex flex-col flex-1 min-h-0 px-2 overflow-y-auto">
      <span className={`${theme.typography.strong} text-primary`}>{text.exportTitle}</span>
      <span className="text-subtle">
        {preview.view.omittedPrivateFields.length > 0 ? text.omittedLayout : text.noOmission}
      </span>
      <List heading="" items={warnings} tone="text-warning" />
      {preview.reviewed && (
        <span className="text-ink break-words">
          {JSON.stringify(preview.view.document, null, 2)}
        </span>
      )}
      <div className="flex flex-row gap-2">
        {!preview.reviewed && (
          <Button
            testId="profile-transfer-review"
            variant="primary"
            label={text.reviewLabel}
            onPress={() => page.reviewExport()}
          />
        )}
        <Button
          testId="profile-transfer-close"
          variant="cancel"
          label={text.closePreview}
          onPress={() => page.closePreview()}
        />
      </div>
    </div>
  );
}
