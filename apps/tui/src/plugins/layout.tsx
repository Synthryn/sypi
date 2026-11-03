/** @jsxImportSource @sytui/react */
import { Panel, Stack, Text, Button, Input } from "@sytui/react";
import type { ReactElement, ReactNode } from "react";
import type { UIElement, UIViewport } from "sytui";
import type {
  ContributionSnapshot,
  ContributionRecord,
} from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PublicClientNode } from "../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginLayoutSlot } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import { renderReactLayout } from "../presentation/react-compat.ts";
import { HOST_CHROME_STYLE } from "../presentation/host-chrome.ts";
import {
  pluginHostViewport,
  pluginSideRailsVisible,
  PLUGIN_SIDE_FRACTION,
} from "./layout-viewport.ts";

function node(value: PublicClientNode): ReactNode {
  switch (value.kind) {
    case "text":
      return <Text text={value.text} />;
    case "group":
      return (
        <Panel label={value.label} className="col min-w-0">
          {value.children.map((child) => node(child))}
        </Panel>
      );
    case "button":
      return <Button label={value.label} disabled />;
    case "choice":
      return (
        <Text
          text={`${value.label}: ${value.options.find((option) => option.id === value.selectedId)?.label ?? ""}`}
        />
      );
    case "input":
      return <Input label={value.label} value={value.value} disabled />;
  }
}

/**
 * Only inert reviewed nodes cross the plugin boundary; plugins never supply React code or host IDs.
 * Returns undefined when no region is selected. `host` renders only where the host is shown.
 */
export function pluginLayoutFrame(
  snapshot: ContributionSnapshot | undefined,
  viewport: UIViewport,
  host: (viewport: UIViewport) => ReactNode,
): ReactElement | undefined {
  if (!snapshot?.layout?.some((selection) => !selection.collapsed && selection.contents.length))
    return undefined;
  const regions = new Map<PluginLayoutSlot, ReactNode[]>();
  let unavailable = false;
  for (const selection of snapshot.layout) {
    if (selection.collapsed) continue;
    if (
      (selection.slot === "left" || selection.slot === "right") &&
      !pluginSideRailsVisible(viewport)
    )
      continue;
    const contents: ReactNode[] = [];
    for (const selector of selection.contents) {
      const layout = snapshot.records.find(
        (record) =>
          record.state === "eligible" &&
          record.key.origin === selector.origin &&
          record.key.packageId === selector.packageId &&
          record.key.contributionId === selector.contributionId &&
          record.descriptor.kind === "layout",
      );
      if (!layout || layout.descriptor.kind !== "layout") {
        if (selection.slot !== "left" && selection.slot !== "right") unavailable = true;
        continue;
      }
      const components: ContributionRecord[] = [];
      for (const id of layout.descriptor.components) {
        const component = snapshot.records.find(
          (record) =>
            record.state === "eligible" &&
            record.key.origin === layout.key.origin &&
            record.key.packageId === layout.key.packageId &&
            record.key.generation === layout.key.generation &&
            record.key.contributionId === id &&
            record.descriptor.kind === "component",
        );
        if (!component) break;
        components.push(component);
      }
      if (components.length !== layout.descriptor.components.length) {
        unavailable = true;
        continue;
      }
      contents.push(
        <Panel
          key={layout.registrationId}
          label={`SyPi · Plugin content · ${layout.package.origin}/${layout.package.id}`}
          className="col min-w-0 overflow-clip"
          style={{
            layout: { padding: 1 },
            paint: { border: "cyan", borderWidth: 1 },
          }}
        >
          <Text
            text={`╔═ SyPi · Plugin content · ${layout.package.origin}/${layout.package.id} ═╗`}
            style={HOST_CHROME_STYLE}
          />
          <Text text={`${layout.package.origin}/${layout.package.id}`} style={HOST_CHROME_STYLE} />
          {selector.expanded !== false ? (
            <Stack
              direction={layout.descriptor.style.direction}
              gap={layout.descriptor.style.gap}
              className="grow min-w-0 overflow-clip"
              style={{ paint: { foreground: "default", background: "default", emphasis: [] } }}
            >
              {components.map((component) => (
                <Panel
                  key={component.registrationId}
                  label={`Plugin: ${component.package.id}/${component.key.contributionId}`}
                  className="col min-w-0 overflow-clip"
                >
                  {component.descriptor.kind === "component"
                    ? node(component.descriptor.root)
                    : null}
                </Panel>
              ))}
            </Stack>
          ) : null}
          <Text text="╚═ End plugin content ═╝" style={HOST_CHROME_STYLE} />
        </Panel>,
      );
    }
    regions.set(selection.slot, contents);
  }
  // Structural regions fall back together; unavailable sidebar modules detach independently.
  if (unavailable)
    return (
      <Stack direction="column" className="col grow overflow-clip">
        <Text text="SyPi · Selected plugin layout unavailable; using default layout" />
        {host(viewport)}
      </Stack>
    );
  const region = (slot: PluginLayoutSlot) => regions.get(slot);
  const hostViewport = pluginHostViewport(viewport, {
    left: !!region("left")?.length,
    right: !!region("right")?.length,
  });
  const sideColumns = Math.floor(viewport.columns * PLUGIN_SIDE_FRACTION);
  return (
    <Stack direction="column" className="col grow min-h-0 overflow-clip">
      {region("top")}
      <Stack direction="row" className="row grow min-h-0 overflow-clip">
        {region("left")?.length ? (
          <Stack
            direction="column"
            style={{ layout: { width: { kind: "cells", value: sideColumns } } }}
          >
            {region("left")}
          </Stack>
        ) : null}
        <Stack direction="column" className="col grow min-w-0 overflow-clip">
          {region("main-replacement")?.length ? region("main-replacement") : host(hostViewport)}
        </Stack>
        {region("right")?.length ? (
          <Stack
            direction="column"
            style={{ layout: { width: { kind: "cells", value: sideColumns } } }}
          >
            {region("right")}
          </Stack>
        ) : null}
      </Stack>
      {region("bottom")}
    </Stack>
  );
}

/** Wraps a native host in the selected plugin layout; for sources that are not React yet. */
export function renderPluginLayout(
  snapshot: ContributionSnapshot | undefined,
  host: UIElement | ((viewport: UIViewport) => UIElement),
  viewport: UIViewport = { columns: 80, rows: 24 },
): UIElement {
  const renderHost = (hostViewport: UIViewport) =>
    typeof host === "function" ? host(hostViewport) : host;
  const hosted: Record<string, UIElement> = {};
  const layout = pluginLayoutFrame(snapshot, viewport, (hostViewport) => {
    hosted["host-layout"] = renderHost(hostViewport);
    return <view id="host-layout" />;
  });
  return layout ? renderReactLayout(layout, hosted) : renderHost(viewport);
}
