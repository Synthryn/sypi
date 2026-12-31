import type { ReactElement } from "react";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { useRenderContext } from "@synthryn/sytui";
import { ReadingSheet } from "../reading-sheet.tsx";
import { Badge, Button, Chip, Notice } from "../../ui/index.ts";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { useStore } from "../../state/store.ts";
import type { PluginHostValue } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ExtensionsConfig } from "../../config/domains/extensions.ts";
import type {
  ExtensionDetails,
  ExtensionReview,
  InstalledExtension,
} from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { CapabilityList } from "./capability-list.tsx";
import type { Extensions } from "./model.ts";
import { fill } from "../../text/template.ts";
import { SectionHeader } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";
import { gapY } from "../../ui/space.ts";

/**
 * A line of a review section: plain text, a name (in code type) with its description under it, or a
 * path or digest that wraps at its separators.
 */
type Item = string | { readonly name: string; readonly detail: string } | { readonly path: string };

/** Columns the sheet's border and padding take from its width. */
const SHEET_CHROME = 8;

/**
 * `path` as lines of at most `width` columns that break after a `/` or `-`, never inside a word
 * (shortcut: a single word wider than `width` is cut at `width`, counted in UTF-16 units).
 */
export function wrapPath(path: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const piece of path.match(/[^/-]+[/-]?|[/-]/gu) ?? []) {
    if (line !== "" && line.length + piece.length > width) {
      lines.push(line);
      line = "";
    }
    line += piece;
    while (line.length > width) {
      lines.push(line.slice(0, width));
      line = line.slice(width);
    }
  }
  return line === "" ? lines : [...lines, line];
}

const hostValueLabels = (labels: ExtensionsConfig): Record<PluginHostValue, string> => ({
  userThemesDirectory: labels.hostValueUserThemesDirectory,
  sshAgentSocket: labels.hostValueSshAgentSocket,
  packageSettings: labels.hostValuePackageSettings,
  dataDirectory: labels.hostValueDataDirectory,
  homeDirectory: labels.hostValueHomeDirectory,
  environmentPassthrough: labels.hostValueEnvironmentPassthrough,
});

type AskedPermissions = ExtensionDetails["permissions"];

/** The permissions `asked` has beyond what the version it replaces had; none on a first install. */
const addedTo = (asked: AskedPermissions, had: AskedPermissions | undefined): readonly string[] =>
  asked.mode !== "required" || had === undefined
    ? []
    : asked.capabilities.filter((id) => had.mode !== "required" || !had.capabilities.includes(id));

function Permissions({
  details,
  everyFolder,
  replaced,
}: {
  readonly details: ExtensionDetails;
  /** What is granted here holds in every folder; the list says so. */
  readonly everyFolder: boolean;
  /** What the installed version an update replaces asks for: what it did not have is marked. */
  readonly replaced?: AskedPermissions | undefined;
}): ReactElement {
  const labels = useEnvironment().config.extensions;
  const { permissions } = details;
  return (
    <>
      <div className={`flex flex-col ${gapY(1)}`}>
        <SectionHeader title={labels.permissionsLabel} />
        {everyFolder && permissions.mode === "required" && permissions.capabilities.length > 0 && (
          <span className="text-subtle break-words">{labels.everyFolderLabel}</span>
        )}
        {permissions.mode === "inherit-profile" ? (
          <>
            {replaced?.mode === "required" && (
              <Badge tone="warning">{labels.newPermissionLabel}</Badge>
            )}
            <Notice tone="info">{labels.inheritLabel}</Notice>
          </>
        ) : (
          <CapabilityList
            capabilities={permissions.capabilities}
            added={addedTo(permissions, replaced)}
            emptyText={labels.noPermissionsLabel}
            testId="extension-review-capabilities"
          />
        )}
      </div>
      <Listed
        heading={labels.hostValuesLabel}
        items={(details.hostValues ?? []).map((value) => hostValueLabels(labels)[value])}
      />
    </>
  );
}

function Listed({
  heading,
  items,
}: {
  readonly heading: string;
  readonly items: readonly Item[];
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const width = Math.max(10, Math.min(config.extensions.reviewWidth, columns) - SHEET_CHROME);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col">
      <SectionHeader title={heading} />
      {items.map((item, at) =>
        typeof item === "string" ? (
          <span key={`${at}:${item}`} className="text-ink break-words">
            {item}
          </span>
        ) : "path" in item ? (
          <div key={`${at}:${item.path}`} className="flex flex-col">
            {wrapPath(item.path, width).map((line, index) => (
              <span key={index} className={`text-ink ${theme.typography.mono}`}>
                {line}
              </span>
            ))}
          </div>
        ) : (
          <div key={`${at}:${item.name}`} className="flex flex-col">
            <span className={`text-ink break-words ${theme.typography.mono}`}>{item.name}</span>
            {item.detail !== "" && <span className="text-subtle break-words">{item.detail}</span>}
          </div>
        ),
      )}
    </div>
  );
}

function ProgramAndTrust({ details }: { readonly details: ExtensionDetails }): ReactElement {
  const labels = useEnvironment().config.extensions;
  return (
    <>
      <span
        className={`break-words ${details.program === undefined ? "text-subtle" : "text-warning"}`}
      >
        {details.program === undefined
          ? labels.declarativeLabel
          : fill(labels.programLabel, { command: details.program })}
      </span>
      {details.trust !== undefined && (
        <Listed heading={labels.trustLabel} items={[details.trust]} />
      )}
      {details.machineUse !== undefined && (
        <Listed heading={labels.machineUseLabel} items={details.machineUse} />
      )}
    </>
  );
}

function CommandsAndTools({ details }: { readonly details: ExtensionDetails }): ReactElement {
  const labels = useEnvironment().config.extensions;
  return (
    <>
      <Listed
        heading={labels.commandsLabel}
        items={details.commands.map((c) => ({ name: `/${c.name}`, detail: c.description }))}
      />
      <Listed
        heading={labels.toolsLabel}
        items={details.tools.map((t) => ({
          name: t.name,
          detail: t.everyCall ? `${labels.everyCallLabel} · ${t.description}` : t.description,
        }))}
      />
    </>
  );
}

/** What an installed package runs and offers: its program, permissions, commands and tools. */
export function InstalledDetails({
  details,
}: {
  readonly details: InstalledExtension;
}): ReactElement {
  return (
    <div className={`flex flex-col ${gapY(1)}`}>
      <ProgramAndTrust details={details} />
      <Permissions details={details} everyFolder={details.permission !== undefined} />
      <CommandsAndTools details={details} />
    </div>
  );
}

/** Everything the install would give the package, shown before anything is installed. */
export function ReviewBody({
  review,
  replaced,
}: {
  readonly review: ExtensionReview;
  /** What the installed version asks for, when this review updates it. */
  readonly replaced?: AskedPermissions | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const { details } = review;
  return (
    <>
      <span className="text-subtle break-words">{details.description}</span>
      <ProgramAndTrust details={details} />
      <Permissions details={details} everyFolder replaced={replaced} />
      {review.fetch !== undefined && (
        <Listed
          heading={labels.sourceLabel}
          items={[
            { path: review.fetch.from },
            { path: fill(labels.digestLabel, { digest: review.fetch.sha256 }) },
            ...(review.fetch.pinned === review.fetch.sha256 ? [labels.pinnedLabel] : []),
            ...(review.fetch.downloads?.length
              ? [labels.downloadsLabel, ...review.fetch.downloads.map((path) => ({ path }))]
              : [labels.noDownloadsLabel]),
          ]}
        />
      )}
      <Listed
        heading={config.extensionOps.collisionHeading}
        items={(review.collisions ?? []).map((collision) =>
          fill(config.extensionOps.collisionLine, {
            profile: collision.profile,
            name: collision.name,
            owners: collision.owners.join(", "),
          }),
        )}
      />
      <Listed
        heading={labels.clientSurfacesLabel}
        items={[
          ...(details.clientSurfaces?.pages ?? []).map((page) =>
            fill(labels.clientPageLine, {
              title: page.title,
              slash: page.slash.map((name) => `/${name}`).join(" "),
            }),
          ),
          ...(details.clientSurfaces?.terminals ?? []).map((terminal) =>
            fill(labels.clientTerminalLine, { title: terminal.title }),
          ),
        ]}
      />
      <CommandsAndTools details={details} />
      <Listed
        heading={labels.segmentsLabel}
        items={details.surfaces.statusSegments.map((s) => ({ name: s.id, detail: s.text }))}
      />
      <Listed
        heading={labels.actionsLabel}
        items={details.surfaces.actions.map((a) => ({ name: `/${a.command}`, detail: a.title }))}
      />
      <Listed
        heading={`${labels.filesLabel} (${details.files.length})`}
        items={details.files.map((name) => ({ name, detail: "" }))}
      />
    </>
  );
}

/**
 * The review as a modal over the page: the package's name as the title, a body that scrolls and
 * the Install and Cancel buttons that stay in view. Nothing installs before the body was read to
 * its end. Fullscreen on a phone. Escape cancels.
 */
export function ReviewSheet({
  extensions,
  review,
}: {
  readonly extensions: Extensions;
  readonly review: ExtensionReview;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const { details, fetch, installedVersion } = review;
  const replaced = useStore(extensions.state, (s) =>
    installedVersion === undefined
      ? undefined
      : s.installed.find((item) => item.id === details.id && item.origin === details.origin)
          ?.permissions,
  );
  const gate = useGrantGate(JSON.stringify([review, replaced]));
  const copy = useCopy();
  const { gap } = theme.spacing[config.density];
  const version = fill(labels.versionLabel, { version: details.version });
  const install = (options?: { readonly enable: boolean }) => () =>
    gate.allow(() => void extensions.install(options));
  return (
    <ReadingSheet
      closeTestId="extension-review-close"
      label={labels.reviewTitle}
      title={details.name}
      onClose={extensions.cancelReview}
      width={labels.reviewWidth}
      footer={
        <>
          <Button
            testId="extension-review-cancel"
            variant="cancel"
            label={labels.cancelLabel}
            onPress={extensions.cancelReview}
          />
          {installedVersion === undefined && (
            <GrantButton
              testId="extension-review-install-off"
              primary={false}
              rest={gate.rest}
              label={labels.installLabel}
              onPress={install({ enable: false })}
            />
          )}
          <GrantButton
            testId="extension-review-confirm"
            autoFocus
            rest={gate.rest}
            label={installedVersion === undefined ? "Install and enable" : labels.updateLabel}
            onPress={installedVersion === undefined ? install({ enable: true }) : install()}
          />
        </>
      }
    >
      <GrantText gate={gate} className={gap}>
        <span className={`break-words ${theme.typography.strong} text-ink`}>
          {showForApproval(details.name)}
        </span>
        <Row wrap>
          <Chip
            tone="accent"
            text={
              installedVersion === undefined
                ? version
                : fill(labels.upgradeLabel, {
                    from: fill(labels.versionLabel, { version: installedVersion }),
                    to: version,
                  })
            }
          />
          <span className="min-w-0 max-w-full text-subtle break-words">
            {showForApproval(details.id)}
          </span>
          <span className="text-subtle">{labels.reviewTitle}</span>
        </Row>
        <ReviewBody review={review} replaced={replaced} />
      </GrantText>
      {fetch !== undefined && (
        <div className="flex flex-row pt-row-1">
          <Button
            size="compact"
            label={labels.copyDigestLabel}
            onPress={() => copy(fetch.sha256)}
          />
        </div>
      )}
    </ReadingSheet>
  );
}
