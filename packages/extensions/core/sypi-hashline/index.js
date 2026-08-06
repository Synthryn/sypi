import { createHashlineToolDefinition } from "@synthryn/sypi-coding-agent/extension-api";

/** Register host-owned content-hash edits without receiving write authority. */
export default function hashlineExtension(api) {
  api.registerTool(createHashlineToolDefinition());
}
