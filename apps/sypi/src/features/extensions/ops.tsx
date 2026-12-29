import { testIdKey } from "../../ui/test-id.ts";
import { useEffect, useState, useSyncExternalStore, type ReactElement } from "react";
import type { PluginSlotSelection } from "../../../../../packages/protocol/src/plugin-customization-contract.ts";
import type { ExtensionOpsConfig } from "../../config/domains/extension-ops.ts";
import type {
  ExtensionData,
  ExtensionUpdateProgress,
  InstalledExtension,
} from "../../runtime/extensions.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { LayoutAction } from "../plugin-views/layout.ts";
import { orderLabel, type PluginProfile } from "./profile.ts";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";
import { gap } from "../../ui/space.ts";

/** An update that is settling or has settled, with the two ways to end the old version's work. */
export function UpdateProgress({
  extension,
  progress,
  onSettle,
}: {
  readonly extension: Pick<InstalledExtension, "name" | "version">;
  readonly progress: ExtensionUpdateProgress;
  readonly onSettle: (mode: "drain" | "cancel") => void;
}): ReactElement {
  const { config } = useEnvironment();
  const ops: ExtensionOpsConfig = config.extensionOps;
  const [details, setDetails] = useState(false);
  const open = !["done", "refused"].includes(progress.state);
  const headline = {
    staged: ops.updateStaged,
    activating: ops.updateActivating,
    draining: ops.updateDraining,
    done: ops.updateDone,
    refused: ops.updateRefused,
  }[progress.state];
  return (
    <div className="flex flex-col">
      <Row wrap>
        <span
          className={`${progress.state === "refused" ? "text-danger" : "text-subtle"} break-words flex-1 min-w-0`}
        >
          {fill(headline, { name: extension.name, version: extension.version })}
        </span>
        <Button
          size="compact"
          testId={`extension-details-${testIdKey(extension.name)}`}
          label={details ? ops.detailsHide : ops.detailsShow}
          onPress={() => setDetails(!details)}
        />
      </Row>
      {details && (
        <span className="text-subtle break-words">
          {fill(ops.updateProgress, {
            state: progress.state,
            runs: progress.runs,
            writers: progress.writers,
          })}
        </span>
      )}
      {progress.reason !== undefined && (
        <span className="text-subtle break-words">
          {fill(progress.state === "refused" ? ops.refusedNote : ops.cleanupNote, {
            reason: progress.reason,
          })}
        </span>
      )}
      {open && (
        <Row wrap>
          <Button size="compact" label={ops.drainLabel} onPress={() => onSettle("drain")} />
          <Button size="compact" label={ops.cancelWorkLabel} onPress={() => onSettle("cancel")} />
        </Row>
      )}
    </div>
  );
}

/** Where the package keeps data, shown before a removal that deletes it. */
export function DataDisclosure({ data }: { readonly data: ExtensionData }): ReactElement {
  const ops = useEnvironment().config.extensionOps;
  return (
    <div className="flex flex-col">
      <SectionHeader title={ops.dataHeading} />
      {data.namespaces.map((entry) => (
        <span key={`${entry.profile}/${entry.namespace}`} className="text-ink break-words">
          {fill(ops.dataLine, { profile: entry.profile, namespace: entry.namespace })}
        </span>
      ))}
      {data.unattributed && <span className="text-warning">{ops.dataUnattributed}</span>}
    </div>
  );
}

const useLayouts = (views: PluginViews): readonly PluginSlotSelection["contents"][number][] => {
  const records = useSyncExternalStore(
    (listener) => views.subscribe(listener),
    () => views.records(),
  );
  return records.flatMap((record) =>
    record.state === "eligible" && record.descriptor.kind === "layout"
      ? [
          {
            origin: record.key.origin,
            packageId: record.key.packageId,
            contributionId: record.key.contributionId,
          },
        ]
      : [],
  );
};

const useTools = (
  views: PluginViews,
): readonly (PluginSlotSelection["contents"][number] & { readonly description: string })[] => {
  const records = useSyncExternalStore(
    (listener) => views.subscribe(listener),
    () => views.records(),
  );
  return records.flatMap((record) =>
    record.state === "eligible" && record.descriptor.kind === "tool"
      ? [
          {
            origin: record.key.origin,
            packageId: record.key.packageId,
            contributionId: record.key.contributionId,
            description: record.descriptor.description,
          },
        ]
      : [],
  );
};

const LAYOUT_BUTTONS: readonly (readonly [LayoutAction, keyof ExtensionOpsConfig])[] = [
  ["left", "layoutLeft"],
  ["right", "layoutRight"],
  ["earlier", "layoutEarlier"],
  ["later", "layoutLater"],
  ["remove", "layoutRemove"],
  ["expand", "layoutExpand"],
  ["collapse", "layoutCollapse"],
];

/** Plugin order and layout: edits go to the profile draft, which only Save publishes. */
export function PluginProfilePanel({
  profile,
  views,
  installed,
}: {
  readonly profile: PluginProfile;
  readonly views: PluginViews;
  /** The installed list; the profile is read again whenever packages are turned on or off. */
  readonly installed: readonly InstalledExtension[];
}): ReactElement {
  const { config } = useEnvironment();
  const ops = config.extensionOps;
  const state = useStore(profile.state, (s) => s);
  const layouts = useLayouts(views);
  const tools = useTools(views);
  // Turning a package on or off offers or withdraws its tools in the saved profile, so what was
  // read before is stale.
  const enabledKey = installed.map((item) => `${item.id}:${item.enabled}`).join(",");
  useEffect(() => {
    void profile.load();
  }, [profile, enabledKey]);
  // The runtime is still starting its plugins: ask again until it answers.
  useEffect(() => {
    if (!state.pending) return undefined;
    const timer = setInterval(() => void profile.load(), Math.max(ops.pollMs, 500));
    return () => clearInterval(timer);
  }, [profile, state.pending, ops.pollMs]);
  const placement = (selector: PluginSlotSelection["contents"][number]): string => {
    const slot = state.layout.find((entry) =>
      entry.contents.some(
        (item) =>
          item.origin === selector.origin &&
          item.packageId === selector.packageId &&
          item.contributionId === selector.contributionId,
      ),
    );
    return slot === undefined ? ops.layoutUnplaced : fill(ops.layoutPlaced, { slot: slot.slot });
  };
  return (
    <Card>
      <SectionHeader title={ops.orderHeading} />
      {state.pending && <span className="text-subtle break-words">{ops.orderLoading}</span>}
      {state.error !== undefined && <span className="text-danger break-words">{state.error}</span>}
      {state.conflicts.length === 0 ? (
        <span className="text-subtle">{ops.orderNoConflicts}</span>
      ) : (
        state.conflicts.map((line) => (
          <span key={line} className="text-warning break-words">
            {line}
          </span>
        ))
      )}
      {state.working?.length === 0 ? (
        <span className="text-subtle">{ops.orderNone}</span>
      ) : (
        <span className="text-ink break-words">
          {fill(ops.orderResolved, { order: (state.working ?? []).map(orderLabel).join(" → ") })}
        </span>
      )}
      {(state.working ?? []).map((entry, at) => (
        <Row key={orderLabel(entry)} wrap>
          <span className="text-ink">{orderLabel(entry)}</span>
          <Button size="compact" label={ops.orderEarlier} onPress={() => profile.move(at, -1)} />
          <Button size="compact" label={ops.orderLater} onPress={() => profile.move(at, 1)} />
        </Row>
      ))}
      <Button size="compact" label={ops.orderApply} onPress={() => void profile.applyOrder()} />
      <SectionHeader title={ops.layoutHeading} />
      {layouts.length === 0 && <span className="text-subtle">{ops.layoutNone}</span>}
      {layouts.map((selector) => (
        <div
          key={`${selector.origin}/${selector.packageId}/${selector.contributionId}`}
          className="flex flex-col pb-1"
        >
          <Row wrap>
            <span className="text-ink">{`${selector.packageId}/${selector.contributionId}`}</span>
            <span className="text-subtle">{placement(selector)}</span>
          </Row>
          <Row wrap>
            {LAYOUT_BUTTONS.map(([action, key]) => (
              <Button
                size="compact"
                key={action}
                testId={`extension-layout-${action}-${testIdKey(selector.packageId)}-${testIdKey(selector.contributionId)}`}
                label={String(ops[key])}
                onPress={() => void profile.place(selector, action)}
              />
            ))}
          </Row>
        </div>
      ))}
      <SectionHeader title={ops.toolsHeading} />
      <span className="text-subtle break-words">{ops.toolsNote}</span>
      {tools.length === 0 && <span className="text-subtle">{ops.toolsNone}</span>}
      {tools.map((tool) => {
        const on = state.tools.some(
          (item) =>
            item.origin === tool.origin &&
            item.packageId === tool.packageId &&
            item.contributionId === tool.contributionId,
        );
        const { description: _description, ...selector } = tool;
        return (
          <div
            key={`${tool.origin}/${tool.packageId}/${tool.contributionId}`}
            className="flex flex-col pb-1"
          >
            <div className={`flex flex-row flex-nowrap items-center ${gap(1)}`}>
              <div className="flex flex-row flex-wrap flex-1 min-w-0 gap-x-col-1">
                <span className="text-ink break-words">{`${tool.packageId}.${tool.contributionId}`}</span>
                <span className="text-subtle">{on ? ops.toolOn : ops.toolOff}</span>
              </div>
              <Button
                size="compact"
                testId={`extension-tool-${testIdKey(tool.packageId)}-${testIdKey(tool.contributionId)}`}
                label={on ? ops.toolOffButton : ops.toolOnButton}
                onPress={() => void profile.toggleTool(selector, !on)}
              />
            </div>
            <span className="text-subtle break-words">{tool.description}</span>
          </div>
        );
      })}
      {state.message !== undefined && <span className="text-success">{state.message}</span>}
      {state.dirty && <span className="text-warning">{ops.draftKept}</span>}
      <div className="flex flex-col pt-1">
        <Button
          size="compact"
          variant="primary"
          label={ops.orderSave}
          onPress={() => void profile.save()}
        />
      </div>
    </Card>
  );
}
