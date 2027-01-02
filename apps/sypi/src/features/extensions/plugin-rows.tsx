import { useContext, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import type { ExtensionOffer, InstalledExtension } from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Badge,
  Button,
  Card,
  List,
  ListRow,
  Reveal,
  gap,
  gapY,
  useMetrics,
} from "../../ui/index.ts";
import type { CapabilityLabels } from "../../config/domains/extension-capabilities.ts";
import { describeCapabilities } from "./capabilities.ts";
import type { Extensions } from "./model.ts";
import { UpdateProgress } from "./ops.tsx";
import { ResourceLine, type Usage } from "./resources.tsx";

export function matchesInstalled(
  extension: InstalledExtension,
  needle: string,
  labels?: Partial<CapabilityLabels>,
): boolean {
  if (needle === "") return true;
  const caps =
    extension.permissions.mode === "required"
      ? describeCapabilities(extension.permissions.capabilities, labels)
          .map((c) => `${c.id} ${c.title} ${c.detail}`)
          .join(" ")
      : "";
  const haystack =
    `${extension.id} ${extension.name} ${extension.description} ${caps}`.toLowerCase();
  return haystack.includes(needle);
}

/** Matches a search query against an available catalog offer's id and description (its manifest is only read on opening it). */
export function matchesOffer(offer: ExtensionOffer, needle: string): boolean {
  return needle === "" || `${offer.id} ${offer.description}`.toLowerCase().includes(needle);
}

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
  const { tight } = useMetrics();
  if (count === 0) return null;
  return (
    <div data-testid={testId} className={`flex flex-col ${gapY(tight ? 0 : 1)}`}>
      <span className={`${theme.typography.strong} text-ink`}>{`${heading} ${count}`}</span>
      <Card compact>
        <List label={heading} className={gapY(tight ? 0 : 1)}>
          {children}
        </List>
      </Card>
    </div>
  );
}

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
  // At the narrow width too, the description needs the badge's columns; the group names the state.
  const narrow = useRenderContext().viewport.columns <= config.responsive.narrowColumns;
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
          <ListRow
            plain="flush"
            testId={`plugin-inspect-${extension.id}`}
            title={extension.name}
            subtitle={extension.description}
            onPress={onInspect}
          />
        </div>
        <div className={`flex flex-row flex-wrap items-center shrink-0 ${gap(1)}`}>
          {!narrow && <Badge tone={badgeTone}>{badgeText}</Badge>}
          <Button
            testId={`extension-toggle-${extension.id}`}
            variant={extension.enabled ? "secondary" : "primary"}
            size="compact"
            disabled={busy}
            label={
              switching && !removing
                ? labels.pendingLabel
                : extension.enabled
                  ? labels.disableLabel
                  : `${labels.enableLabel}…`
            }
            // Turning on grants what the package asks for: the details show it first, and do it.
            onPress={
              extension.enabled ? () => void extensions.setEnabled(extension.id, false) : onInspect
            }
          />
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
            {/* The row does not say what the permission covers: the details do, and give it. */}
            <Button
              testId={`extension-permission-${extension.id}`}
              variant="secondary"
              size="compact"
              disabled={busy}
              label={
                switching && !removing ? labels.pendingLabel : `${labels.givePermissionLabel}…`
              }
              onPress={onInspect}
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
  const narrow = useRenderContext().viewport.columns <= config.responsive.narrowColumns;

  return (
    <div
      data-testid={`plugin-row-${offer.id}`}
      className={`flex flex-row items-center min-w-0 ${gap(1)}`}
    >
      <div className="flex-1 min-w-0">
        <ListRow
          plain="flush"
          testId={`plugin-inspect-${offer.id}`}
          title={offer.id}
          subtitle={offer.description}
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
