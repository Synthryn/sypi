/** @jsxImportSource @sytui/react */
import { Fragment, type ReactNode } from "react";
import {
  Button,
  Input,
  Panel,
  RichText,
  Stack,
  Table,
  Text,
  type UIActionContext,
} from "@sytui/react";
import { TextInputController } from "sytui/ui";
import { createReactView, type ReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import type { ContributionDelivery } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import {
  matchPublicAction,
  type PublicActionValue,
  type PublicClientNode,
  type PublicParams,
  type PublicViewBinding,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

export interface PortableContributionView {
  readonly source: ReactView<null>;
  readonly dispose: () => void;
}

/** One attachment-bound delivery. Replacement/disconnection must dispose the previous view. */
export function createPortableContributionView(options: {
  readonly delivery: ContributionDelivery;
  readonly attachmentId: string;
  readonly binding: PublicViewBinding | null;
  readonly dispatch: (action: PublicParams<"client.view.action">) => Promise<unknown>;
}): PortableContributionView {
  const delivery = structuredClone(options.delivery);
  const binding = structuredClone(options.binding);
  const controllers: Record<string, TextInputController> = {};
  const consumed = new Set<string>();
  const localIds = new Map<string, string>();
  let disposed = false;
  let status = "";
  if (delivery.kind !== "notification") {
    function collect(node: PublicClientNode): void {
      if (node.kind === "input") {
        const controller = new TextInputController({
          value: node.value,
          maxLength: node.maxBytes,
        });
        controllers[node.nodeId] = controller;
      }
      if (node.kind === "group") node.children.forEach(collect);
    }
    collect(delivery.view.root);
  }
  function control(
    nodeId: string,
    label: string,
    value: () => PublicActionValue,
    optionId = "",
  ): ReactNode {
    const key = JSON.stringify([nodeId, optionId]);
    let localId = localIds.get(key);
    if (!localId) {
      localId = allocateNodeId();
      localIds.set(key, localId);
    }
    const commandId = `plugin.view.${localId}`;
    const handle = binding?.actions.find((item) => item.nodeId === nodeId)?.handle;
    const act = async (context: UIActionContext): Promise<void> => {
      if (
        disposed ||
        context.commandId !== commandId ||
        (context.inputRoute !== "keyboard" && context.inputRoute !== "pointer") ||
        !handle ||
        consumed.has(handle.actionId) ||
        delivery.kind === "notification" ||
        !binding
      )
        return;
      const request: PublicParams<"client.view.action"> = {
        attachmentId: options.attachmentId,
        target: delivery.view.target,
        execution: delivery.view.execution,
        scope: delivery.view.scope,
        nodeId,
        ...handle,
        value: value(),
      };
      try {
        matchPublicAction(request, options.attachmentId, delivery.view, binding);
      } catch {
        status = "Action unavailable; refresh the contribution";
        app.invalidate();
        return;
      }
      consumed.add(handle.actionId);
      status = "Action sent; awaiting a replacement view";
      app.invalidate();
      try {
        await options.dispatch(request);
      } catch {
        if (!disposed)
          status = "Action outcome unknown; await a refreshed view before acting again";
      }
      if (!disposed) app.invalidate();
    };
    return (
      <Fragment key={localId}>
        <Button
          id={localId}
          commandId={commandId}
          label={label}
          disabled={disposed || !handle || consumed.has(handle.actionId)}
          style={{ layout: { height: { kind: "cells", value: 1 }, padding: 0 } }}
        >
          {label}
        </Button>
        <OwnedAction
          key={`${handle?.actionId ?? ""}:${commandId}`}
          commandId={commandId}
          onAction={act}
        />
      </Fragment>
    );
  }
  function renderNode(node: PublicClientNode, columns: number): ReactNode {
    switch (node.kind) {
      case "text":
        return (
          <RichText columns={columns} wrap blocks={[{ kind: "paragraph", text: node.text }]} />
        );
      case "group":
        return (
          <Panel label={node.label} className="col min-w-0">
            {node.children.map((child) => renderNode(child, Math.max(1, columns - 2)))}
          </Panel>
        );
      case "button":
        return control(node.nodeId, node.label, () => ({ kind: "press" }));
      case "choice":
        return (
          <Stack direction="column" gap={0}>
            <Text text={node.label} />
            {node.options.map((option) =>
              control(
                node.nodeId,
                `${option.id === node.selectedId ? "Selected: " : ""}${option.label}`,
                () => ({ kind: "choice", optionId: option.id }),
                option.id,
              ),
            )}
          </Stack>
        );
      case "input": {
        const controller = controllers[node.nodeId];
        if (!controller) throw new Error("Missing portable field controller");
        return (
          <Stack direction="column" gap={0}>
            <Input label={node.label} controller={controller} disabled={disposed} />
            {control(node.nodeId, `Apply ${node.label}`, () => ({
              kind: "input",
              text: controller.snapshot.value,
            }))}
          </Stack>
        );
      }
    }
  }
  const app = createReactView({
    initialState: null,
    controllers,
    render: (_state, context) => {
      if (disposed) return <></>;
      const columns = Math.max(1, context.viewport.columns - 2);
      return (
        <Stack direction="column" gap={0}>
          <Text
            text={`${delivery.kind === "notification" ? delivery.key.packageId : delivery.view.scope.pluginId} · plugin`}
          />
          <Text text="── Plugin content ──" />
          <Panel label="Plugin content" className="col min-w-0">
            {delivery.kind === "notification" ? (
              <RichText
                columns={columns}
                wrap
                blocks={[{ kind: "paragraph", text: `${delivery.severity}: ${delivery.text}` }]}
              />
            ) : (
              <Stack direction="column" gap={0}>
                {delivery.view.rich?.kind === "table" ? (
                  <Table
                    label="Plugin table"
                    viewportColumns={columns}
                    columns={delivery.view.rich.columns.map((label, index) => ({
                      id: String(index),
                      label,
                    }))}
                    rows={delivery.view.rich.rows.map((cells, index) => ({
                      id: String(index),
                      cells,
                    }))}
                    navigation={false}
                  />
                ) : null}
                {renderNode(delivery.view.root, columns)}
              </Stack>
            )}
          </Panel>
          <Text text="── End plugin content ──" />
          {status ? <Text text={status} /> : null}
        </Stack>
      );
    },
  });
  return {
    source: app,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      app.dispose();
      Object.values(controllers).forEach((controller) => controller.dispose());
    },
  };
}
