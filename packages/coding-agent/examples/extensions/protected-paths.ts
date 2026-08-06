/**
 * Protected Paths Extension
 *
 * Blocks write and edit operations to protected paths.
 * Useful for preventing accidental modifications to sensitive files.
 */

import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";

export default function (api: ExtensionAPI) {
  const protectedPaths = [".env", ".git/", "node_modules/"];

  api.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "write" && event.toolName !== "edit") {
      return undefined;
    }

    const path =
      typeof event.input === "object" &&
      event.input !== null &&
      "path" in event.input &&
      typeof event.input.path === "string"
        ? event.input.path
        : undefined;
    if (path === undefined) return undefined;
    const isProtected = protectedPaths.some((p) => path.includes(p));

    if (isProtected) {
      if (ctx.hasUI) {
        ctx.ui.notify(`Blocked write to protected path: ${path}`, "warning");
      }
      return { block: true, reason: `Path "${path}" is protected` };
    }

    return undefined;
  });
}
