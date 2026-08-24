import {
  approvalActionId,
  type ApprovalQueueController,
  type ApprovalRequest,
  type ApprovalRequestSnapshot,
  type ApprovalRisk,
} from "@sytui/controllers";
import { View as NativeView, type UICommonProps, type UIElement, type UIKey } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { Button, Text } from "./controls.ts";
import { EmptyState } from "./states.ts";

export interface ApprovalQueueProps extends UICommonProps {
  readonly controller?: ApprovalQueueController;
  readonly requests?: readonly ApprovalRequest[];
  readonly label?: string;
  readonly emptyLabel?: string;
  readonly maxVisible?: number;
  readonly approveCommandId?: string;
  readonly rejectCommandId?: string;
  readonly deferCommandId?: string;
}

export const ApprovalQueue: CatalogueComponent<ApprovalQueueProps> = (
  props: ApprovalQueueProps,
): UIElement => {
  const {
    children,
    controller,
    requests: suppliedRequests,
    label = "pending approvals",
    emptyLabel = "no approvals pending",
    maxVisible = 64,
    approveCommandId = "approval.approve",
    rejectCommandId = "approval.reject",
    deferCommandId = "approval.defer",
    ...rest
  } = props;
  const requests = controller?.snapshot.pending ?? suppliedRequests ?? [];
  const visible = requests.slice(0, boundedMaximum(maxVisible));
  const omitted = Math.max(0, requests.length - visible.length);
  const content =
    visible.length === 0
      ? [EmptyState({ label: emptyLabel })]
      : visible.map((request, index) =>
          approvalRow(request, rest.id, index, approveCommandId, rejectCommandId, deferCommandId),
        );
  if (omitted > 0) {
    content.push(
      Text({
        text: `+${String(omitted)} more approvals; increase maxVisible to review them`,
        tone: "muted",
      }),
    );
  }
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: { ...rest.style, layout: { ...rest.style?.layout, direction: "column" } },
      semantics: {
        ...rest.semantics,
        role: "list",
        name: rest.semantics?.name ?? label,
        value: `${String(requests.length)} pending approvals`,
      },
    }),
  );
};

function approvalRow(
  request: ApprovalRequest | ApprovalRequestSnapshot,
  ownerId: UIKey | undefined,
  index: number,
  approveCommandId: string,
  rejectCommandId: string,
  deferCommandId: string,
): UIElement {
  const title = boundedText(request.title, "approval");
  const risk = request.risk === undefined ? "" : ` · ${riskLabel(request.risk)}`;
  const description =
    request.description === undefined ? undefined : boundedText(request.description, "");
  const children: UIElement[] = [
    Text({
      text: `${title}${risk}`,
      tone: request.risk === "critical" || request.risk === "high" ? "danger" : "default",
    }),
    ...(description === undefined ? [] : [Text({ text: description, tone: "muted" })]),
    ...(request.details === undefined
      ? []
      : [Text({ text: boundedText(request.details, "details"), tone: "default" })]),
    Button({
      id: scopedNodeId(ownerId, "approval-approve", request.id, index),
      label: "approve",
      commandId: approveCommandId,
      bindings: [
        createActionBinding({
          actionId: isApprovalSnapshot(request)
            ? boundedActionId(approvalActionId(request, "approved"))
            : boundedActionId(approvalActionId(viewRequest(request), "approved")),
          commandId: approveCommandId,
          title: `approve ${title}`,
          keyboardRoutes: [{ keys: ["Enter"] }],
        }),
      ],
      children: Text({ text: "approve", tone: "success" }),
    }),
    Button({
      id: scopedNodeId(ownerId, "approval-reject", request.id, index),
      label: "reject",
      commandId: rejectCommandId,
      bindings: [
        createActionBinding({
          actionId: isApprovalSnapshot(request)
            ? boundedActionId(approvalActionId(request, "rejected"))
            : boundedActionId(approvalActionId(viewRequest(request), "rejected")),
          commandId: rejectCommandId,
          title: `reject ${title}`,
          keyboardRoutes: [{ keys: ["r"] }],
        }),
      ],
      children: Text({ text: "reject", tone: "danger" }),
    }),
    Button({
      id: scopedNodeId(ownerId, "approval-defer", request.id, index),
      label: "defer",
      commandId: deferCommandId,
      bindings: [
        createActionBinding({
          actionId: isApprovalSnapshot(request)
            ? boundedActionId(approvalActionId(request, "deferred"))
            : boundedActionId(approvalActionId(viewRequest(request), "deferred")),
          commandId: deferCommandId,
          title: `defer ${title}`,
          keyboardRoutes: [{ keys: ["d"] }],
        }),
      ],
      children: Text({ text: "defer", tone: "muted" }),
    }),
  ];
  return scopedView(
    {
      children,
      label: title,
      semantics: {
        role: "listitem",
        name: title,
        value: request.tool === undefined ? riskLabel(request.risk) : `${request.tool}${risk}`,
      },
      style: { layout: { direction: "column" } },
    },
    ownerId,
    "approval",
    request.id,
    index,
  );
}

function boundedMaximum(value: number): number {
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(256, value)) : 64;
}

function isApprovalSnapshot(
  request: ApprovalRequest | ApprovalRequestSnapshot,
): request is ApprovalRequestSnapshot {
  return typeof request.instanceToken === "string";
}

function viewRequest(request: ApprovalRequest | ApprovalRequestSnapshot): ApprovalRequestSnapshot {
  if (isApprovalSnapshot(request)) return request;
  return {
    ...request,
    instanceToken: `approval-view-${request.id}`,
  };
}

function boundedText(value: string, fallback: string): string {
  const trimmed = value.trim();
  return (trimmed.length === 0 ? fallback : trimmed).slice(0, 8_192);
}

function riskLabel(risk: ApprovalRisk | undefined): string {
  return risk === undefined ? "risk unspecified" : `${risk} risk`;
}

function boundedActionId(value: string): string {
  if (value.length <= 128) return value;
  if (/^(?:0|[1-9][0-9]*)$/u.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
