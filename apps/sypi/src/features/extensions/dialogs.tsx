import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { ExtensionOffer, InstalledExtension } from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Button, Notice, gap, gapY } from "../../ui/index.ts";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { ConfirmDialog } from "../confirm-dialog.tsx";
import { ReadingSheet } from "../reading-sheet.tsx";
import { CapabilityList } from "./capability-list.tsx";
import type { Extensions, PeekedPermissions } from "./model.ts";
import { DataDisclosure, UpdateProgress } from "./ops.tsx";
import { ResourceLine, type Usage } from "./resources.tsx";
import { InstalledDetails } from "./review.tsx";

export type PluginDetailTarget =
  | { readonly kind: "installed"; readonly extension: InstalledExtension }
  | { readonly kind: "available"; readonly offer: ExtensionOffer };

function provenanceOf(extension: InstalledExtension): string {
  if (extension.source === undefined) return "Installed package";
  return extension.source.kind === "path"
    ? extension.source.path
    : `Catalog (${extension.source.id})`;
}

function MetaRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): ReactElement {
  return (
    <div className={`flex flex-row ${gap(2)}`}>
      <span className="w-[12ch] shrink-0 text-subtle">{label}</span>
      <span className="flex-1 min-w-0 text-ink break-words">{value}</span>
    </div>
  );
}

/** What a catalog package's own manifest asks for, read when its detail opens; never "none" until it says so. */
function OfferPermissions({
  id,
  extensions,
}: {
  readonly id: string;
  readonly extensions: Extensions;
}): ReactElement {
  const { config } = useEnvironment();
  const [peeked, setPeeked] = useState<PeekedPermissions | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setPeeked(undefined);
    void extensions.peekPermissions(id).then((result) => {
      if (live) setPeeked(result);
      return result;
    });
    return () => {
      live = false;
    };
  }, [extensions, id]);
  return (
    <>
      <span className="text-subtle">Permissions preview</span>
      {peeked === undefined ? (
        <span className="text-subtle">Reading its permissions…</span>
      ) : !peeked.ok ? (
        <Notice tone="warning">{`Its permissions could not be read: ${peeked.reason}`}</Notice>
      ) : peeked.permissions.mode === "inherit-profile" ? (
        <Notice tone="info">{config.extensions.inheritLabel}</Notice>
      ) : (
        <CapabilityList capabilities={peeked.permissions.capabilities} />
      )}
    </>
  );
}

/** Names what {@link InstalledDetails} says about `extension`. */
const grantWords = ({
  id,
  version,
  program,
  trust,
  machineUse,
  permissions,
  permission,
  hostValues,
  commands,
  tools,
}: InstalledExtension): string =>
  JSON.stringify([
    [id, version, program, trust, machineUse, permissions, permission, hostValues],
    commands,
    tools,
  ]);

export function PluginDetailDialog({
  target,
  extensions,
  usage,
  switching,
  busy,
  removing,
  onClose,
}: {
  readonly target: PluginDetailTarget;
  readonly extensions: Extensions;
  readonly usage: Usage;
  readonly switching: boolean;
  readonly busy: boolean;
  readonly removing: boolean;
  readonly onClose: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const { columns, rows } = useRenderContext().viewport;
  // All the actions in the footer of a small window would leave no rows to read in.
  const small =
    columns < config.responsive.narrowColumns || rows < config.responsive.compactBelowRows;
  // Only what the words are made of: a reading of memory or an update's progress leaves them read.
  const gate = useGrantGate(target.kind === "available" ? "" : grantWords(target.extension));

  if (target.kind === "available") {
    const { offer } = target;
    return (
      <ReadingSheet
        closeTestId="extension-detail-close"
        label={offer.id}
        title={offer.id}
        onClose={onClose}
        width={Math.min(72, labels.reviewWidth)}
        footer={
          <>
            <Button label={labels.closeLabel} onPress={onClose} />
            <Button
              testId={`extension-detail-install-${offer.id}`}
              variant="primary"
              autoFocus
              label="Install…"
              onPress={() => {
                onClose();
                setTimeout(
                  () => void extensions.reviewTarget({ kind: "catalog", id: offer.id }),
                  0,
                );
              }}
            />
          </>
        }
      >
        <span className="text-subtle break-words">{offer.description}</span>
        <MetaRow label="State" value="not installed" />
        <MetaRow label="Package" value={offer.id} />
        <MetaRow label="Version" value={fill(labels.versionLabel, { version: offer.version })} />
        <MetaRow label="Source" value="SyPi catalog" />
        <OfferPermissions id={offer.id} extensions={extensions} />
      </ReadingSheet>
    );
  }

  const { extension } = target;
  const { id, enabled, permission } = extension;
  const stateLabel = extension.enabled ? labels.enabledLabel : "installed, off";
  const others = (
    <>
      <Button
        testId={`extension-detail-uninstall-${extension.id}`}
        variant="destructive"
        disabled={busy}
        label={removing ? config.extensionOps.removingLabel : "Uninstall"}
        onPress={() => {
          onClose();
          setTimeout(() => void extensions.remove(extension.id), 0);
        }}
      />
      <Button
        testId={`extension-detail-update-${extension.id}`}
        variant="secondary"
        disabled={busy}
        label={labels.updateLabel}
        onPress={() => {
          onClose();
          setTimeout(() => void extensions.reviewUpdate(extension.id), 0);
        }}
      />
      {extension.failed === true && extension.enabled && (
        <Button
          testId={`extension-detail-restart-${extension.id}`}
          variant="secondary"
          disabled={busy}
          label={switching && !removing ? labels.pendingLabel : labels.restartLabel}
          onPress={() => void extensions.restart(extension.id)}
        />
      )}
    </>
  );

  return (
    <ReadingSheet
      closeTestId="extension-detail-close"
      label={extension.name}
      title={extension.name}
      onClose={onClose}
      width={Math.min(76, labels.reviewWidth)}
      footer={
        <>
          {!small && others}
          {permission !== undefined && (
            <GrantButton
              testId={`extension-detail-permission-${id}`}
              autoFocus
              rest={gate.rest}
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.givePermissionLabel}
              onPress={() => gate.allow(() => void extensions.givePermission(id))}
            />
          )}
          {enabled ? (
            <Button
              testId={`extension-detail-toggle-${id}`}
              autoFocus={permission === undefined}
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.disableLabel}
              onPress={() => void extensions.setEnabled(id, false)}
            />
          ) : (
            <GrantButton
              testId={`extension-detail-toggle-${id}`}
              autoFocus
              rest={gate.rest}
              disabled={busy}
              label={switching && !removing ? labels.pendingLabel : labels.enableLabel}
              onPress={() => gate.allow(() => void extensions.setEnabled(id, true))}
            />
          )}
        </>
      }
    >
      <span className="text-subtle break-words">{extension.description}</span>
      <MetaRow label="State" value={stateLabel} />
      <MetaRow label="Package" value={extension.id} />
      <MetaRow label="Version" value={fill(labels.versionLabel, { version: extension.version })} />
      <MetaRow label="Provenance" value={provenanceOf(extension)} />
      <ResourceLine usage={usage} />
      {extension.problem !== undefined && (
        <span className="text-warning break-words">{extension.problem}</span>
      )}
      {permission !== undefined && (
        <span className="text-warning break-words">{labels.needsPermissionLabel}</span>
      )}
      {extension.update !== undefined &&
        (extension.update.state !== "done" || extension.update.reason !== undefined) && (
          <UpdateProgress
            extension={extension}
            progress={extension.update}
            onSettle={(mode) => void extensions.settleUpdate(extension.id, mode)}
          />
        )}
      <GrantText gate={gate}>
        <InstalledDetails details={extension} />
      </GrantText>
      {small && <div className={`flex flex-row flex-wrap pt-row-1 ${gap(1)}`}>{others}</div>}
    </ReadingSheet>
  );
}

export function UninstallConfirmDialog({
  extension,
  purging,
  busy,
  removing,
  extensions,
}: {
  readonly extension: InstalledExtension;
  readonly purging: boolean;
  readonly busy: boolean;
  readonly removing: boolean;
  readonly extensions: Extensions;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const ops = config.extensionOps;

  const confirmLabel = removing
    ? ops.removingLabel
    : purging
      ? fill(ops.confirmDelete, { mode: labels.settleMode })
      : labels.removeYes;

  return (
    <ConfirmDialog
      isOpen
      testId={
        purging
          ? `extension-purge-dialog-${extension.id}`
          : `extension-remove-dialog-${extension.id}`
      }
      title={fill(labels.removeQuestion, { name: extension.name })}
      confirm={confirmLabel}
      cancel={labels.cancelLabel}
      tone="danger"
      width={60}
      onClose={() => {
        if (!busy) extensions.cancelRemove();
      }}
      onConfirm={() => {
        if (busy) return;
        if (purging) void extensions.removeWithData(extension.id);
        else void extensions.remove(extension.id);
      }}
      message={
        <div className={`flex flex-col ${gapY(1)}`}>
          <span className="text-subtle break-words">
            {purging
              ? "This removes the plugin and permanently deletes its stored package data. You can install it again later."
              : "Its commands, tools and panels will stop immediately. You can install it again later."}
          </span>
          {purging && extension.data !== undefined && <DataDisclosure data={extension.data} />}
          {!purging && (
            <div className="flex flex-row">
              <Button
                testId={`extension-remove-data-${extension.id}`}
                variant="secondary"
                size="compact"
                disabled={busy}
                label={ops.removeDeleteLabel}
                onPress={() => void extensions.removeWithData(extension.id)}
              />
            </div>
          )}
        </div>
      }
    />
  );
}
