import { useEffect, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";
import type { ExtensionsConfig } from "../../config/domains/extensions.ts";
import type {
  ExtensionDetails,
  ExtensionReview,
  InstalledExtension,
} from "../../runtime/extensions.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Extensions } from "./model.ts";
import { Btn, Card, fill, Field, Heading, Row } from "./kit.tsx";
import { Button, Chip } from "../ui.tsx";
import { DataDisclosure, PluginProfilePanel, UpdateProgress } from "./ops.tsx";
import type { PluginProfile } from "./profile.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";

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
        <span className="text-ink">{labels.inheritLabel}</span>
      ) : permissions.capabilities.length === 0 ? (
        <span className="text-ink">{labels.noPermissionsLabel}</span>
      ) : (
        permissions.capabilities.map((capability) => (
          <span key={capability} className="text-warning">
            {capability}
          </span>
        ))
      )}
    </div>
  );
}

function Listed({
  heading,
  lines,
}: {
  readonly heading: string;
  readonly lines: readonly string[];
}): ReactElement | null {
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-col">
      <Heading>{heading}</Heading>
      {lines.map((line, at) => (
        <span key={`${at}:${line}`} className="text-ink break-words">
          {line}
        </span>
      ))}
    </div>
  );
}

/** Everything the install would give the package, shown before anything is installed. */
function Review({
  extensions,
  review,
}: {
  readonly extensions: Extensions;
  readonly review: ExtensionReview;
}) {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const { details } = review;
  const shownFiles = details.files.slice(0, labels.maxFiles);
  const more = details.files.length - shownFiles.length;
  const version = fill(labels.versionLabel, { version: details.version });
  return (
    <Card>
      <Heading>{labels.reviewTitle}</Heading>
      <span className="text-ink">
        {details.name}{" "}
        {review.installedVersion === undefined
          ? version
          : fill(labels.upgradeLabel, {
              from: fill(labels.versionLabel, { version: review.installedVersion }),
              to: version,
            })}
      </span>
      <span className="text-subtle break-words">{details.description}</span>
      <span className={details.program === undefined ? "text-subtle" : "text-warning"}>
        {details.program === undefined
          ? labels.declarativeLabel
          : fill(labels.programLabel, { command: details.program })}
      </span>
      {details.trust !== undefined && (
        <Listed heading={labels.trustLabel} lines={[details.trust]} />
      )}
      <Permissions details={details} labels={labels} />
      {review.fetch !== undefined && (
        <Listed
          heading={labels.sourceLabel}
          lines={[
            review.fetch.from,
            fill(labels.digestLabel, { digest: review.fetch.sha256 }),
            ...(review.fetch.pinned === review.fetch.sha256 ? [labels.pinnedLabel] : []),
            ...(review.fetch.downloads?.length
              ? [labels.downloadsLabel, ...review.fetch.downloads]
              : [labels.noDownloadsLabel]),
          ]}
        />
      )}
      <Listed
        heading={config.extensionOps.collisionHeading}
        lines={(review.collisions ?? []).map((collision) =>
          fill(config.extensionOps.collisionLine, {
            profile: collision.profile,
            name: collision.name,
            owners: collision.owners.join(", "),
          }),
        )}
      />
      <Listed
        heading={labels.commandsLabel}
        lines={details.commands.map((c) => `/${c.name}  ${c.description}`)}
      />
      <Listed
        heading={labels.toolsLabel}
        lines={details.tools.map((t) => `${t.name}  ${t.description}`)}
      />
      <Listed
        heading={labels.segmentsLabel}
        lines={details.surfaces.statusSegments.map((s) => `${s.id}: ${s.text}`)}
      />
      <Listed
        heading={labels.actionsLabel}
        lines={details.surfaces.actions.map((a) => `${a.title} (/${a.command})`)}
      />
      <Listed
        heading={labels.filesLabel}
        lines={[...shownFiles, ...(more > 0 ? [fill(labels.moreFiles, { count: more })] : [])]}
      />
      <Row>
        <Btn
          accent
          label={review.installedVersion === undefined ? labels.installLabel : labels.updateLabel}
          onClick={() => void extensions.install()}
        />
        <Btn label={labels.cancelLabel} onClick={extensions.cancelReview} />
      </Row>
    </Card>
  );
}

function ExtensionCard({
  extensions,
  extension,
  confirming,
  purging,
}: {
  readonly extensions: Extensions;
  readonly extension: InstalledExtension;
  readonly confirming: boolean;
  readonly purging: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const { permissions } = extension;
  return (
    <Card>
      <Row>
        <span className={`${theme.typography.strong} text-ink`}>{extension.name}</span>
        <Chip>{fill(labels.versionLabel, { version: extension.version })}</Chip>
        <Chip tone={extension.enabled ? "success" : "neutral"}>
          {extension.enabled ? labels.enabledLabel : labels.disabledLabel}
        </Chip>
      </Row>
      <span className="text-subtle break-words">{extension.description}</span>
      {extension.problem !== undefined && (
        <span className="text-warning break-words">{extension.problem}</span>
      )}
      {permissions.mode !== "inherit-profile" && permissions.capabilities.length > 0 ? (
        <Row>
          <span className="text-subtle">{labels.permissionsLabel}</span>
          {permissions.capabilities.map((capability) => (
            <Chip key={capability}>{capability}</Chip>
          ))}
        </Row>
      ) : (
        <span className="text-subtle break-words">
          {permissions.mode === "inherit-profile" ? labels.inheritLabel : labels.noPermissionsLabel}
        </span>
      )}
      {extension.update !== undefined && (
        <UpdateProgress
          progress={extension.update}
          onSettle={(mode) => void extensions.settleUpdate(extension.id, mode)}
        />
      )}
      {purging ? (
        <>
          {extension.data !== undefined && <DataDisclosure data={extension.data} />}
          <Row>
            <span className="text-warning">
              {fill(labels.removeQuestion, { name: extension.name })}
            </span>
            <Btn
              accent
              label={fill(config.extensionOps.confirmDelete, { mode: labels.settleMode })}
              onClick={() => void extensions.removeWithData(extension.id)}
            />
            <Btn label={labels.cancelLabel} onClick={extensions.cancelRemove} />
          </Row>
        </>
      ) : confirming ? (
        <Row>
          <span className="text-warning">
            {fill(labels.removeQuestion, { name: extension.name })}
          </span>
          <Btn
            accent
            label={labels.removeYes}
            onClick={() => void extensions.remove(extension.id)}
          />
          <Btn label={labels.cancelLabel} onClick={extensions.cancelRemove} />
        </Row>
      ) : (
        <Row>
          <Btn
            label={extension.enabled ? labels.disableLabel : labels.enableLabel}
            onClick={() => void extensions.setEnabled(extension.id, !extension.enabled)}
          />
          <Btn
            label={labels.updateLabel}
            onClick={() => void extensions.reviewUpdate(extension.id)}
          />
          <Button kind="danger" onClick={() => void extensions.remove(extension.id)}>
            {labels.removeLabel}
          </Button>
          <Button kind="danger" onClick={() => void extensions.removeWithData(extension.id)}>
            {config.extensionOps.removeDeleteLabel}
          </Button>
        </Row>
      )}
    </Card>
  );
}

/** The extension manager: installed cards, the catalog, a local-path field and the review step. */
export function ExtensionsManager({
  extensions,
  onClose,
  profile,
  views,
  autoFocus = false,
}: {
  readonly extensions: Extensions;
  /** The plugin order and layout controls; absent when the runtime keeps no profile draft. */
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
  readonly onClose?: () => void;
  /** Focus the path field on open; the settings section leaves focus with the settings list. */
  readonly autoFocus?: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const state = useStore(extensions.state, (s) => s);
  useEffect(() => {
    void extensions.refresh();
  }, [extensions]);
  const { gap } = theme.spacing[config.density];
  const offers = state.offers.filter(
    (offer) => !state.installed.some((item) => item.id === offer.id),
  );
  return (
    <div className={`flex flex-col ${gap} px-2 py-1 ${theme.typography.body}`}>
      <Row>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {labels.title}
        </span>
        <div className="flex-1" />
        {onClose !== undefined && <Btn label={labels.closeLabel} onClick={onClose} />}
      </Row>
      {state.error !== undefined && <span className="text-danger">{state.error}</span>}
      {state.notice !== undefined && <span className="text-success">{state.notice}</span>}
      {state.review !== undefined ? (
        <Review extensions={extensions} review={state.review} />
      ) : (
        <>
          <Row>
            <span className="text-accent">{theme.icons.prompt}</span>
            <Field
              autoFocus={autoFocus}
              placeholder={labels.pathPlaceholder}
              value={state.path}
              onChange={extensions.setPath}
            />
            <Btn
              label={labels.reviewLabel}
              onClick={() =>
                void extensions.reviewTarget({ kind: "path", path: state.path.trim() })
              }
            />
          </Row>
          <Heading>{labels.installedHeading}</Heading>
          {state.installed.length === 0 && state.status !== "loading" && (
            <span className="text-subtle">{labels.emptyLabel}</span>
          )}
          {state.installed.map((extension) => (
            <ExtensionCard
              key={extension.id}
              extensions={extensions}
              extension={extension}
              confirming={state.confirming === extension.id}
              purging={state.purging === extension.id}
            />
          ))}
          {labels.showCatalog && offers.length > 0 && (
            <>
              <Heading>{labels.catalogHeading}</Heading>
              {offers.map((offer) => (
                <Card key={offer.id}>
                  <Row>
                    <span className={`${theme.typography.strong} text-ink`}>{offer.id}</span>
                    <Chip>{fill(labels.versionLabel, { version: offer.version })}</Chip>
                    <div className="flex-1" />
                    <Btn
                      label={labels.catalogReviewLabel}
                      onClick={() =>
                        void extensions.reviewTarget({ kind: "catalog", id: offer.id })
                      }
                    />
                  </Row>
                  <span className="text-subtle break-words">{offer.description}</span>
                </Card>
              ))}
            </>
          )}
          {profile !== undefined && views !== undefined && (
            <PluginProfilePanel profile={profile} views={views} />
          )}
        </>
      )}
    </div>
  );
}

/** The manager as a full-size sheet over the app, behind `extensions.open`. */
export function ExtensionsSheet({
  extensions,
  profile,
  views,
}: {
  readonly extensions: Extensions;
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
}): ReactElement | null {
  const { theme } = useEnvironment();
  const open = useStore(extensions.state, (s) => s.open);
  if (!open) return null;
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && extensions.close()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog
          aria-label="Extensions"
          className={`flex flex-col h-full w-full overflow-y-auto ${theme.typography.body}`}
        >
          <ExtensionsManager
            autoFocus
            extensions={extensions}
            profile={profile}
            views={views}
            onClose={extensions.close}
          />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
