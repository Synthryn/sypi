import { boolSetting } from "../registry.ts";

const UI = { tab: "Agents", group: "Editor server (sypi acp)" } as const;

/** Off, `sypi acp` refuses to start. It runs only when an editor launches it; on by default so that works. */
export const acpEnabled = boolSetting({
  id: "acp.enabled",
  default: true,
  description:
    "Allow `sypi acp`, which runs SyPi as an Agent Client Protocol server on stdin/stdout so an editor can drive it. Approvals still come from SyPi's own gate.",
  hot: false,
  ui: { ...UI, label: "Allow the editor server" },
});

export const acpEditorFiles = boolSetting({
  id: "acp.editorFiles",
  default: true,
  description:
    "When the editor offers to read files, read the files a prompt links through it (so unsaved edits are seen) instead of from disk. Only files inside the workspace are read either way.",
  hot: false,
  ui: { ...UI, label: "Read linked files through the editor" },
});

export const acpThoughts = boolSetting({
  id: "acp.thoughts",
  default: true,
  description: "Send the model's reasoning to the editor as thought updates.",
  hot: false,
  ui: { ...UI, label: "Send reasoning to the editor" },
});

export const ACP_SETTINGS = [acpEnabled, acpEditorFiles, acpThoughts] as const;
