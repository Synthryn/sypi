import { useContext, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { ExtensionOffer, InstalledExtension } from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Badge, Button, Card, List, ListItem, Reveal, gap, gapY } from "../../ui/index.ts";
import { capabilitiesForPlugins, describeCapabilities } from "./capabilities.ts";
import type { Extensions } from "./model.ts";
import { UpdateProgress } from "./ops.tsx";
import { ResourceLine, type Usage } from "./resources.tsx";

/** Matches a search query against a plugin's id, name, description, and capability titles. */
export function matchesInstalled(extension: InstalledExtension, needle: string): boolean {
  if (needle === "") return true;
  const caps =
    extension.permissions.mode === "required"
      ? describeCapabilities(extension.permissions.capabilities)
          .map((c) => `${c.id} ${c.title} ${c.detail}`)
          .join(" ")
      : "";
  const haystack =
    `${extension.id} ${extension.name} ${extension.description} ${caps}`.toLowerCase();
  return haystack.includes(needle);
}

/** Matches a search query against an available catalog offer's id, description, and known capabilities. */
export function matchesOffer(offer: ExtensionOffer, needle: string): boolean {
  if (needle === "") return true;
  const caps = capabilitiesForPlugins([offer.id])
    .map((c) => `${c.id} ${c.title} ${c.detail}`)
    .join(" ");
  return `${offer.id} ${offer.description} ${caps}`.toLowerCase().includes(needle);
}

/** Group heading with live count. */
export function PluginGroup({
  heading,
  count,
  testId,
  children,
}: {
  readonly heading: string;
  readonly count: number;
  readonly testId: string;
  readonly children: ReactElement[];
}): ReactElement | null {
  const { theme } = useEnvironment();
  if (count === 0) return null;
  return (
    <div data-testid={testId} className={`flex flex-col ${gapY(0)}`}>
      <span className={`${theme.typography.strong} text-ink`}>{`${heading} (${count})`}</span>
      <Card compact>
        <List label={heading}>{children}</List>
      </Card>
    </div>
  );
}

/** One installed plugin row (either `Enabled` or `Installed, off`) with sibling live actions. */
export function InstalledPluginRow({
  extension,
  extensions,
  switching,
  busy,
  removing,
  dialogOpen,
  usage,
  fresh,
  onInspect,
}: {
  readonly extension: InstalledExtension;
  readonly extensions: Extensions;
  readonly switching: boolean;
  readonly busy: boolean;
  readonly removing: boolean;
  /** True while the uninstall confirmation dialog owns the pending removal label. */
  readonly dialogOpen: boolean;
  readonly usage: Usage;
  readonly fresh: boolean;
  readonly onInspect: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  useEffect(() => {
    if (fresh && node.current !== null) reveal(node.current);
  }, [fresh, reveal]);

  const badgeTone = extension.enabled ? "success" : "muted";
  const badgeText = extension.enabled ? labels.enabledLabel : "installed";
  const showRowRemoving = removing && !dialogOpen;

  return (
    <div ref={node} data-testid={`plugin-row-${extension.id}`} className="flex flex-col">
      <div className={`flex flex-row items-center min-w-0 ${gap(1)}`}>
        <div className="flex-1 min-w-0">
          <ListItem
            testId={`plugin-inspect-${extension.id}`}
            title={extension.name}
            sub={`${fill(labels.versionLabel, { version: extension.version })} · ${extension.description}`}
            onPress={onInspect}
          />
        </div>
        <div className={`flex flex-row flex-wrap items-center shrink-0 ${gap(1)}`}>
          {!narrow && <Badge tone={badgeTone}>{badgeText}</Badge>}
          {extension.enabled ? (
            <Button
              testId={`extension-toggle-${extension.id}`}
              variant="secondary"
              size="compact"
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.disableLabel}
              onPress={() => void extensions.setEnabled(extension.id, false)}
            />
          ) : (
            <Button
              testId={`extension-toggle-${extension.id}`}
              variant="primary"
              size="compact"
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.enableLabel}
              onPress={() => void extensions.setEnabled(extension.id, true)}
            />
          )}
          <Button
            testId={`extension-remove-${extension.id}`}
            variant="quiet"
            size="compact"
            disabled={busy}
            label={showRowRemoving ? config.extensionOps.removingLabel : "Uninstall"}
            onPress={() => void extensions.remove(extension.id)}
          />
        </div>
      </div>
      <div className="flex flex-col pl-2">
        <ResourceLine usage={usage} />
        {extension.problem !== undefined && (
          <span className="text-warning break-words">{extension.problem}</span>
        )}
        {extension.permission !== undefined && (
          <div className={`flex flex-row flex-wrap items-center ${gap(1)}`}>
            <span className="text-warning break-words">{labels.needsPermissionLabel}</span>
            <Button
              testId={`extension-permission-${extension.id}`}
              variant="secondary"
              size="compact"
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.givePermissionLabel}
              onPress={() => void extensions.givePermission(extension.id)}
            />
          </div>
        )}
        {extension.failed === true && extension.enabled && (
          <div className="flex flex-row">
            <Button
              testId={`extension-restart-${extension.id}`}
              variant="secondary"
              size="compact"
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.restartLabel}
              onPress={() => void extensions.restart(extension.id)}
            />
          </div>
        )}
        {extension.update !== undefined &&
          (extension.update.state !== "done" || extension.update.reason !== undefined) && (
            <UpdateProgress
              extension={extension}
              progress={extension.update}
              onSettle={(mode) => void extensions.settleUpdate(extension.id, mode)}
            />
          )}
      </div>
    </div>
  );
}

/** One available (not installed) catalog plugin row with sibling Install button. */
export function AvailablePluginRow({
  offer,
  extensions,
  onInspect,
}: {
  readonly offer: ExtensionOffer;
  readonly extensions: Extensions;
  readonly onInspect: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;

  return (
    <div
      data-testid={`plugin-row-${offer.id}`}
      className={`flex flex-row items-center min-w-0 ${gap(1)}`}
    >
      <div className="flex-1 min-w-0">
        <ListItem
          testId={`plugin-inspect-${offer.id}`}
          title={offer.id}
          sub={`${fill(labels.versionLabel, { version: offer.version })} · ${offer.description}`}
          onPress={onInspect}
        />
      </div>
      <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
        {!narrow && <Badge tone="muted">not installed</Badge>}
        <Button
          testId={`extension-review-${offer.id}`}
          variant="secondary"
          size="compact"
          label={labels.installLabel}
          onPress={() => void extensions.reviewTarget({ kind: "catalog", id: offer.id })}
        />
      </div>
    </div>
  );
}
