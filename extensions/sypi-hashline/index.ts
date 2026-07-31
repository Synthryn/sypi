import {
  createHashlineToolDefinition,
  type ExtensionAPI,
  lineHash,
} from "@synthryn/sypi-coding-agent";

export { lineHash };

export default function (pi: ExtensionAPI): void {
  pi.registerTool(createHashlineToolDefinition());
}
