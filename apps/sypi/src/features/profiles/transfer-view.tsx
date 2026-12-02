import type { ReactElement } from "react";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { ProfileTransferWarning } from "../../runtime/profile-transfer.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import type { EditorPage } from "./editor-page.ts";
import type { Preview } from "./editor-model.ts";
import { fill } from "../../text/template.ts";

const WARNING_TEXT: Readonly<Record<ProfileTransferWarning, keyof ProfileEditorConfig>> = {
  "missing-follow-source": "warnMissingFollow",
  "auth-bindings-unbound": "warnAuth",
  "unsafe-instructions-omitted": "warnUnsafe",
  "skills-unbound": "warnSkills",
  "plugin-mcp-dependencies-unsupported": "warnPlugins",
  "permissions-and-authority-omitted": "warnPermissions",
};

/** The words for one transfer warning, from the settings. */
const warningText = (warning: ProfileTransferWarning, labels: ProfileEditorConfig): string =>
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
  const limit = config.profileEditor.listLimit;
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col">
      <span className="text-accent">{heading}</span>
      {items.slice(0, limit).map((item) => (
        <span key={item} className={`${tone} break-words`}>
          {item}
        </span>
      ))}
      {items.length > limit && (
        <span className="text-subtle">
          {fill(config.grants.moreLabel, { count: items.length - limit })}
        </span>
      )}
    </div>
  );
}

/** What a portable copy or an outside file would create: the warnings first, the document only after review. */
export function PreviewPanel({
  page,
  preview,
}: {
  readonly page: EditorPage;
  readonly preview: Exclude<Preview, { kind: "sources" | "starter" }>;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const warnings = preview.view.warnings.map((warning) => warningText(warning, text));
  return (
    <div className="flex flex-col flex-1 min-h-0 px-2 overflow-y-auto">
      <span className={`${theme.typography.strong} text-accent`}>
        {preview.kind === "export" ? text.exportTitle : text.importTitle}
      </span>
      {preview.kind === "import" && <span className="text-success">{text.nothingCommitted}</span>}
      <span className="text-subtle">
        {preview.view.omittedPrivateFields.length > 0 ? text.omittedLayout : text.noOmission}
      </span>
      <List heading="" items={warnings} tone="text-warning" />
      {preview.kind === "import" && (
        <>
          <List heading={text.mappedHeading} items={preview.view.mapped} tone="text-ink" />
          <List
            heading={text.unsupportedHeading}
            items={preview.view.unsupported}
            tone="text-subtle"
          />
          <List
            heading={text.secretsHeading}
            items={preview.view.secretReferences}
            tone="text-warning"
          />
          <List
            heading={text.serversHeading}
            items={preview.view.servers.map((server) => server.id)}
            tone="text-ink"
          />
        </>
      )}
      {preview.kind === "export" && preview.reviewed && (
        <span className="text-ink break-words">
          {JSON.stringify(preview.view.document, null, 2)}
        </span>
      )}
      <div className="flex flex-row gap-2">
        {preview.kind === "export" && !preview.reviewed && (
          <Button
            testId="profile-transfer-review"
            variant="primary"
            label={text.reviewLabel}
            onPress={() => page.reviewExport()}
          />
        )}
        {preview.kind === "import" && (
          <Button
            testId="profile-transfer-confirm"
            variant="primary"
            label={text.confirmImport}
            onPress={() => void page.confirmImport()}
          />
        )}
        <Button
          testId="profile-transfer-close"
          variant="cancel"
          label={preview.kind === "import" ? text.cancelImport : text.closePreview}
          onPress={() => page.closePreview()}
        />
      </div>
    </div>
  );
}
