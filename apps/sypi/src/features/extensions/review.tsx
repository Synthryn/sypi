import { useRef, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay, useRenderContext, type DirectHandle } from "sytui";
import { scrollKey } from "../modal-sheet.tsx";
import type { PluginHostValue } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ExtensionsConfig } from "../../config/domains/extensions.ts";
import type { ExtensionDetails, ExtensionReview } from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { Reveal } from "../ui.tsx";
import type { Extensions } from "./model.ts";
import { Btn, fill, Heading, Row } from "./kit.tsx";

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
}: {
  readonly details: ExtensionDetails;
  readonly labels: ExtensionsConfig;
}): ReactElement {
  const { permissions } = details;
  return (
    <div className="flex flex-col">
      <Heading>{labels.permissionsLabel}</Heading>
      {permissions.mode === "inherit-profile" ? (
        <span className="text-ink break-words">{labels.inheritLabel}</span>
      ) : permissions.capabilities.length === 0 ? (
        <span className="text-ink break-words">{labels.noPermissionsLabel}</span>
      ) : (
        <div className="flex flex-col">
          <Row>
            {permissions.capabilities.map((capability) => (
              <Chip key={capability} tone="warning" text={capability} />
            ))}
          </Row>
          {permissions.capabilities.includes("tool.catalog") && (
            <span className="text-subtle break-words">{labels.capabilityToolCatalog}</span>
          )}
          {permissions.capabilities.includes("tool.nested") && (
            <span className="text-subtle break-words">{labels.capabilityToolNested}</span>
          )}
        </div>
      )}
    </div>
  );
}

const hostValueLabels = (labels: ExtensionsConfig): Record<PluginHostValue, string> => ({
  userThemesDirectory: labels.hostValueUserThemesDirectory,
  sshAgentSocket: labels.hostValueSshAgentSocket,
  packageSettings: labels.hostValuePackageSettings,
  dataDirectory: labels.hostValueDataDirectory,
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
      <Heading>{heading}</Heading>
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
          <div key={`${at}:${item.digest}`} className="flex flex-row flex-wrap items-center gap-2">
            <span className={`text-ink ${theme.typography.mono}`}>
              {fill(config.extensions.digestLabel, { digest: shortDigest(item.digest) })}
            </span>
            <Btn label={config.extensions.copyDigestLabel} onClick={() => copy(item.digest)} />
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
      <Permissions details={details} labels={labels} />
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
 * The review as a sheet over the page: a scrim, a card with the package's name, a body that
 * scrolls and the Install and Cancel buttons that stay in view. Escape cancels.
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
  const { gap, pad } = theme.spacing[config.density];
  const version = fill(labels.versionLabel, { version: details.version });
  const body = useRef<DirectHandle>(null);
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && extensions.cancelReview()}>
      {/* The sheet floats over the page: its buttons never scroll the page behind it. */}
      <Reveal.Provider value={() => undefined}>
        <Modal
          className={`flex flex-col w-[${labels.reviewWidth}ch] max-w-full max-h-full border border-border bg-surface ${theme.radius.dialog}`}
        >
          <Dialog
            aria-label={labels.reviewTitle}
            className={`flex flex-col min-h-0 ${pad} ${theme.typography.body}`}
          >
            <div
              className={`flex flex-col min-h-0 ${gap}`}
              onKeyDown={(event) => {
                // Focus sits on Install, so the page keys scroll the list the person is reading.
                if (event.modifiers.length === 0 && scrollKey(body.current, event.key))
                  event.preventDefault();
              }}
            >
              <Row>
                <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
                  {details.name}
                </span>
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
              <div ref={body} className="flex flex-col min-h-0 overflow-y-auto">
                <div className={`flex flex-col shrink-0 ${gap}`}>
                  <ReviewBody details={details} review={review} />
                </div>
              </div>
              <Row>
                <Btn
                  accent
                  autoFocus
                  label={
                    review.installedVersion === undefined ? labels.installLabel : labels.updateLabel
                  }
                  onClick={() => void extensions.install()}
                />
                <Btn label={labels.cancelLabel} onClick={extensions.cancelReview} />
              </Row>
            </div>
          </Dialog>
        </Modal>
      </Reveal.Provider>
    </ModalOverlay>
  );
}
