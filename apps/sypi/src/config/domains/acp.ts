import { boolSetting, choiceSetting } from "../registry.ts";

const UI = { tab: "Agents", group: "Editor server (sypi --acp)" } as const;

/** Off, `sypi --acp` refuses to start. It runs only when an editor launches it; on by default so that works. */
export const acpEnabled = boolSetting({
  id: "acp.enabled",
  default: true,
  description:
    "Allow `sypi --acp`, which runs SyPi as an Agent Client Protocol server on stdin/stdout so an editor can drive it. Approvals still come from SyPi's own gate.",
  hot: false,
  ui: { ...UI, label: "Allow the editor server" },
});

export const acpEditorFiles = boolSetting({
  id: "acp.editorFiles",
  default: true,
  description:
    "When the editor offers to read files, read the files a prompt links through it (so unsaved edits are seen) instead of from disk. Only files inside the workspace are read either way.",
  hot: false,
  ui: { ...UI, label: "Read files via the editor" },
});

export const acpThoughts = boolSetting({
  id: "acp.thoughts",
  default: true,
  description: "Send the model's reasoning to the editor as thought updates.",
  hot: false,
  ui: { ...UI, label: "Send reasoning to the editor" },
});

export const acpEditorWrites = boolSetting({
  id: "acp.editorWrites",
  default: true,
  description:
    "When the editor offers to write files, show the files SyPi writes or edits in it: after the runtime has written a file (behind its own approval), the new text is sent to the editor so an open buffer matches. A buffer holding unsaved edits of its own is not overwritten, but text typed in the instant between SyPi's last check and the write can still be lost. Needs the editor to offer reading files too.",
  hot: false,
  ui: { ...UI, label: "Update editor buffers after writes" },
});

export const acpAskQuestions = boolSetting({
  id: "acp.askQuestions",
  default: true,
  description:
    "Put the questions the agent asks to the editor as choices you pick (single choice; multiple choice one option at a time). Dismissing one skips it. Off, or for free-text questions, they are answered as skipped. Choices are sent as permission requests (allow_once), so an editor set to auto-approve permissions will pick for you: turn this off there.",
  hot: false,
  ui: { ...UI, label: "Ask the agent's questions in the editor" },
});

export const acpMcpPassthrough = choiceSetting({
  id: "acp.mcpPassthrough",
  default: "off",
  options: ["off", "remote", "all"] as const,
  description:
    "Connect the MCP servers an editor lists when it opens a session, for that session only (never saved to the profile). remote: http and sse servers. all: also stdio servers, each started only after you allow its exact command and arguments in the editor. Tool calls still ask for MCP consent.",
  hot: false,
  ui: { ...UI, label: "MCP servers from the editor" },
});

export const ACP_SETTINGS = [
  acpEnabled,
  acpEditorFiles,
  acpThoughts,
  acpEditorWrites,
  acpAskQuestions,
  acpMcpPassthrough,
] as const;
