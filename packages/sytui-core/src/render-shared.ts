import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractResult,
  type SceneNode,
} from "@sytui/spec";

export const SYNTHETIC_ROOT_ID = "sytui-surface-root";

export function textForNode(node: SceneNode): string {
  switch (node.props.kind) {
    case "custom-surface":
      return node.props.alt;
    case "input":
      return node.props.value === "" ? node.props.placeholder : node.props.value;
    case "text":
      return node.props.text;
    case "view":
      return "";
    case "overlay":
    case "portal":
    case "scroll-area":
      return "";
  }
}

/** Single-line inputs consume pasted line breaks as visible spaces. */
export function inputDisplayText(node: SceneNode): string {
  if (node.props.kind !== "input") return textForNode(node);
  const value = node.props.value === "" ? node.props.placeholder : node.props.value;
  return node.props.multiline ? value : value.replace(/[\r\n]/gu, " ");
}

export function renderFailure(cause: unknown): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a complete scene that can be laid out and composed into a CellFrame"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the scene layout, text, and viewport values and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
