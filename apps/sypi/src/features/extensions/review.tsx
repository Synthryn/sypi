import { useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { ModalSheet, scrollKey } from "../modal-sheet.tsx";
import { Button, Chip, Notice, Reveal } from "../../ui/index.ts";
import type { PluginHostValue } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ExtensionsConfig } from "../../config/domains/extensions.ts";
import type { ExtensionDetails, ExtensionReview } from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { CapabilityList } from "./capability-list.tsx";
import type { Extensions } from "./model.ts";
import { fill } from "../../text/template.ts";
import { SectionHeader } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";
import { gapY } from "../../ui/space.ts";

/**
 * A line of a review section: plain text, a name (in code type) with its description under it, a
 * path that wraps at its separators, or a digest shown shortened beside a button that copies it.
 */
type Item =
  | string
  | { readonly name: string; readonly detail: string }
  | { readonly path: string }
  | { readonly digest: string };

/** `digest` with its middle cut out: both ends stay, which is what a person compares. */
export const shortDigest = (digest: string): string =>
  digest.length <= 24 ? digest : `${digest.slice(0, 12)}\u2026${digest.slice(-8)}`;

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

function Permissions({
  details,
  labels,
  everyFolder = false,
}: {
  readonly details: ExtensionDetails;
  readonly labels: ExtensionsConfig;
  /** An install or update grants what it asks for in every folder; the review says so. */
  readonly everyFolder?: boolean;
}): ReactElement {
  const { permissions } = details;
  return (
    <div className={`flex flex-col ${gapY(1)}`}>
      <SectionHeader title={labels.permissionsLabel} />
      {everyFolder && permissions.mode === "required" && permissions.capabilities.length > 0 && (
        <span className="text-subtle break-words">{labels.everyFolderLabel}</span>
      )}
      {permissions.mode === "inherit-profile" ? (
        <Notice tone="info">{labels.inheritLabel}</Notice>
      ) : (
        <CapabilityList
          capabilities={permissions.capabilities}
          emptyText={labels.noPermissionsLabel}
          testId="extension-review-capabilities"
        />
      )}
    </div>
  );
}

const hostValueLabels = (labels: ExtensionsConfig): Record<PluginHostValue, string> => ({
  userThemesDirectory: labels.hostValueUserThemesDirectory,
  sshAgentSocket: labels.hostValueSshAgentSocket,
  packageSettings: labels.hostValuePackageSettings,
  dataDirectory: labels.hostValueDataDirectory,
  homeDirectory: labels.hostValueHomeDirectory,
  environmentPassthrough: labels.hostValueEnvironmentPassthrough,
});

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
  const copy = useCopy();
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
        ) : "digest" in item ? (
          <div
            key={`${at}:${item.digest}`}
            className={`flex flex-row flex-wrap items-center gap-col-1`}
          >
            <span className={`text-ink ${theme.typography.mono}`}>
              {fill(config.extensions.digestLabel, { digest: shortDigest(item.digest) })}
            </span>
            <Button
              size="compact"
              label={config.extensions.copyDigestLabel}
              onPress={() => copy(item.digest)}
            />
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
  readonly details: ExtensionDetails;
}): ReactElement {
  const labels = useEnvironment().config.extensions;
  return (
    <div className={`flex flex-col ${gapY(1)}`}>
      <ProgramAndTrust details={details} />
      <Permissions details={details} labels={labels} />
      <CommandsAndTools details={details} />
    </div>
  );
}

/** Everything the install would give the package, shown before anything is installed. */
export function ReviewBody({
  details,
  review,
}: {
  readonly details: ExtensionDetails;
  readonly review: ExtensionReview;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const shownFiles = details.files.slice(0, labels.maxFiles);
  const more = details.files.length - shownFiles.length;
  return (
    <>
      <span className="text-subtle break-words">{details.description}</span>
      <ProgramAndTrust details={details} />
      <Permissions details={details} labels={labels} everyFolder />
      <Listed
        heading={labels.hostValuesLabel}
        items={(details.hostValues ?? []).map((value) => hostValueLabels(labels)[value])}
      />
      {review.fetch !== undefined && (
        <Listed
          heading={labels.sourceLabel}
          items={[
            { path: review.fetch.from },
            { digest: review.fetch.sha256 },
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
        heading={labels.filesLabel}
        items={[
          ...shownFiles.map((name) => ({ name, detail: "" })),
          ...(more > 0 ? [fill(labels.moreFiles, { count: more })] : []),
        ]}
      />
    </>
  );
}

/**
 * The review as a modal over the page: the package's name as the title, a body that scrolls and
 * the Install and Cancel buttons that stay in view. Fullscreen on a phone. Escape cancels.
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
  const { details } = review;
  const { gap } = theme.spacing[config.density];
  const version = fill(labels.versionLabel, { version: details.version });
  const body = useRef<DirectHandle>(null);
  return (
    // The modal floats over the page: its buttons never scroll the page behind it.
    <Reveal.Provider value={() => undefined}>
      <ModalSheet
        closeTestId="extension-review-close"
        label={labels.reviewTitle}
        title={details.name}
        onClose={extensions.cancelReview}
        width={labels.reviewWidth}
        scrollRef={body}
        onKeyDown={(event) => {
          // Focus sits on Install, so the page keys scroll the list the person is reading.
          if (event.modifiers.length === 0 && scrollKey(body.current, event.key))
            event.preventDefault();
        }}
        footer={
          <>
            <Button
              testId="extension-review-cancel"
              variant="cancel"
              label={labels.cancelLabel}
              onPress={extensions.cancelReview}
            />
            {review.installedVersion === undefined ? (
              <>
                <Button
                  testId="extension-review-install-off"
                  variant="secondary"
                  label={labels.installLabel}
                  onPress={() => void extensions.install({ enable: false })}
                />
                <Button
                  testId="extension-review-confirm"
                  variant="primary"
                  autoFocus
                  label="Install and enable"
                  onPress={() => void extensions.install({ enable: true })}
                />
              </>
            ) : (
              <Button
                testId="extension-review-confirm"
                variant="primary"
                autoFocus
                label={labels.updateLabel}
                onPress={() => void extensions.install()}
              />
            )}
          </>
        }
      >
        <div className={`flex flex-col ${gap}`}>
          <Row wrap>
            <Chip
              tone="accent"
              text={
                review.installedVersion === undefined
                  ? version
                  : fill(labels.upgradeLabel, {
                      from: fill(labels.versionLabel, { version: review.installedVersion }),
                      to: version,
                    })
              }
            />
            <span className="text-subtle">{labels.reviewTitle}</span>
          </Row>
          <ReviewBody details={details} review={review} />
        </div>
      </ModalSheet>
    </Reveal.Provider>
  );
}
