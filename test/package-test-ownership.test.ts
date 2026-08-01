import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PACKAGE_TESTS: Readonly<Record<string, string>> = {
  "test/core/paths.test.ts": "packages/coding-agent/test/core-paths.test.ts",
  "test/core/abort.test.ts": "packages/coding-agent/test/abort.test.ts",
  "test/core/audit.test.ts": "packages/coding-agent/test/audit.test.ts",
  "test/core/benchmark-runs.test.ts": "packages/coding-agent/test/benchmark-runs.test.ts",
  "test/core/board.test.ts": "packages/coding-agent/test/board.test.ts",
  "test/core/bounder.test.ts": "packages/coding-agent/test/bounder.test.ts",
  "test/core/card.test.ts": "packages/coding-agent/test/card.test.ts",
  "test/core/catalog.test.ts": "packages/coding-agent/test/catalog.test.ts",
  "test/core/checkpoint.test.ts": "packages/coding-agent/test/checkpoint.test.ts",
  "test/core/credentials.test.ts": "packages/coding-agent/test/credentials.test.ts",
  "test/core/gate.test.ts": "packages/coding-agent/test/gate.test.ts",
  "test/core/identity-witness.test.ts": "packages/coding-agent/test/identity-witness.test.ts",
  "test/core/llm-child.test.ts": "packages/coding-agent/test/llm-child.test.ts",
  "test/core/markdown.test.ts": "packages/coding-agent/test/markdown.test.ts",
  "test/core/multiplexer.test.ts": "packages/coding-agent/test/multiplexer.test.ts",
  "test/core/natives-nodepty.test.ts": "packages/coding-agent/test/natives-nodepty.test.ts",
  "test/core/oauth-code.test.ts": "packages/coding-agent/test/oauth-code.test.ts",
  "test/core/oauth-device.test.ts": "packages/coding-agent/test/oauth-device.test.ts",
  "test/core/perm-client.test.ts": "packages/coding-agent/test/perm-client.test.ts",
  "test/core/picker.test.ts": "packages/coding-agent/test/picker.test.ts",
  "test/core/profile-config.test.ts": "packages/coding-agent/test/profile-config.test.ts",
  "test/core/profile.test.ts": "packages/coding-agent/test/profile.test.ts",
  "test/core/prompt-dump.test.ts": "packages/coding-agent/test/prompt-dump.test.ts",
  "test/core/prompt.test.ts": "packages/coding-agent/test/prompt.test.ts",
  "test/core/provider-auth.test.ts": "packages/coding-agent/test/provider-auth.test.ts",
  "test/core/review.test.ts": "packages/coding-agent/test/review.test.ts",
  "test/core/rtk.test.ts": "packages/coding-agent/test/rtk.test.ts",
  "test/core/sandbox.test.ts": "packages/coding-agent/test/sandbox.test.ts",
  "test/core/secrets.test.ts": "packages/coding-agent/test/secrets.test.ts",
  "test/core/session-usage.test.ts": "packages/coding-agent/test/session-usage-core.test.ts",
  "test/core/sqlite-storage.test.ts": "packages/coding-agent/test/sqlite-storage.test.ts",
  "test/core/state.test.ts": "packages/coding-agent/test/state.test.ts",
  "test/core/style.test.ts": "packages/coding-agent/test/style.test.ts",
  "test/core/subagents-authority.test.ts": "packages/coding-agent/test/subagents-authority.test.ts",
  "test/core/subagents-handoff.test.ts": "packages/coding-agent/test/subagents-handoff.test.ts",
  "test/core/subagents-stream.test.ts": "packages/coding-agent/test/subagents-stream.test.ts",
  "test/core/usage-ledger.test.ts": "packages/coding-agent/test/usage-ledger.test.ts",
  "test/core/usage.test.ts": "packages/coding-agent/test/usage.test.ts",
  "test/core/width.test.ts": "packages/coding-agent/test/width.test.ts",
  "test/core/tui-component.test.ts": "packages/tui/test/vitest/core-tui-component.test.ts",
  "test/core/tui-layout.test.ts": "packages/tui/test/vitest/core-tui-layout.test.ts",
  "test/core/tui-segment.test.ts": "packages/tui/test/vitest/core-tui-segment.test.ts",
  "test/core/tui-span.test.ts": "packages/tui/test/vitest/core-tui-span.test.ts",
  "test/core/tui-table.test.ts": "packages/tui/test/vitest/core-tui-table.test.ts",
  "test/core/event-pipeline.test.ts": "packages/tui/test/vitest/event-pipeline.test.ts",
  "test/core/narrow-width.test.ts": "packages/tui/test/vitest/narrow-width.test.ts",
  "test/core/shell-overlay.test.ts": "packages/tui/test/vitest/shell-overlay.test.ts",
  "test/core/shell-router.test.ts": "packages/tui/test/vitest/shell-router.test.ts",
  "test/core/shell-surface.test.ts": "packages/tui/test/vitest/shell-surface.test.ts",
  "test/core/toolcard.test.ts": "packages/tui/test/vitest/toolcard.test.ts",
  "test/core/tui-activity.test.ts": "packages/tui/test/vitest/tui-activity.test.ts",
  "test/core/tui-board.test.ts": "packages/tui/test/vitest/tui-board.test.ts",
  "test/core/tui-card.test.ts": "packages/tui/test/vitest/tui-card.test.ts",
  "test/core/tui-density.test.ts": "packages/tui/test/vitest/tui-density.test.ts",
  "test/core/tui-diff.test.ts": "packages/tui/test/vitest/tui-diff.test.ts",
  "test/core/tui-escape.test.ts": "packages/tui/test/vitest/tui-escape.test.ts",
  "test/core/tui-event.test.ts": "packages/tui/test/vitest/tui-event.test.ts",
  "test/core/tui-focus.test.ts": "packages/tui/test/vitest/tui-focus.test.ts",
  "test/core/tui-form.test.ts": "packages/tui/test/vitest/tui-form.test.ts",
  "test/core/tui-frame.test.ts": "packages/tui/test/vitest/tui-frame.test.ts",
  "test/core/tui-intro.test.ts": "packages/tui/test/vitest/tui-intro.test.ts",
  "test/core/tui-keyvalue.test.ts": "packages/tui/test/vitest/tui-keyvalue.test.ts",
  "test/core/tui-legend.test.ts": "packages/tui/test/vitest/tui-legend.test.ts",
  "test/core/tui-meter.test.ts": "packages/tui/test/vitest/tui-meter.test.ts",
  "test/core/tui-motion.test.ts": "packages/tui/test/vitest/tui-motion.test.ts",
  "test/core/tui-mouse.test.ts": "packages/tui/test/vitest/tui-mouse.test.ts",
  "test/core/tui-progress.test.ts": "packages/tui/test/vitest/tui-progress.test.ts",
  "test/core/tui-scroll.test.ts": "packages/tui/test/vitest/tui-scroll.test.ts",
  "test/core/tui-tabs.test.ts": "packages/tui/test/vitest/tui-tabs.test.ts",
} as const;

const CROSS_PACKAGE_TESTS = [
  "test/boundaries.test.ts",
  "test/package-test-ownership.test.ts",
  "test/root-dependency-owners.test.ts",
] as const;

describe("package test ownership", () => {
  it.each(Object.entries(PACKAGE_TESTS))(
    "keeps %s under its package-owned runner at %s",
    (rootPath, packagePath) => {
      expect(existsSync(join(ROOT, rootPath)), `${rootPath} belongs to ${packagePath}`).toBe(false);
      expect(existsSync(join(ROOT, packagePath)), `${packagePath} must own ${rootPath}`).toBe(true);
    },
  );

  it.each(CROSS_PACKAGE_TESTS)("keeps %s in root cross-package suite", (path) => {
    expect(existsSync(join(ROOT, path)), `${path} verifies workspace boundaries`).toBe(true);
  });
});
