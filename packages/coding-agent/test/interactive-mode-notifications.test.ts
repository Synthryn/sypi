import { describe, expect, test, vi } from "vitest";
import { RuntimeLog } from "../src/core/runtime-log.ts";
import type { NotificationLevel } from "../src/modes/interactive/components/notification-center.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

interface NoticeGatewayHost {
  readonly runtimeHost: { readonly runtimeLog: RuntimeLog };
  readonly notificationCenter: {
    publish(level: NotificationLevel, message: string): void;
  };
  publishNotice(level: NotificationLevel, source: string, message: string, detail?: string): void;
}

const interactivePrototype = InteractiveMode.prototype as unknown as {
  publishNotice(
    this: NoticeGatewayHost,
    level: NotificationLevel,
    source: string,
    message: string,
    detail?: string,
  ): void;
  showStatus(this: NoticeGatewayHost, message: string): void;
  showError(this: NoticeGatewayHost, message: string): void;
  showWarning(this: NoticeGatewayHost, message: string): void;
  showExtensionNotify(this: NoticeGatewayHost, message: string, level?: NotificationLevel): void;
  showExtensionError(
    this: NoticeGatewayHost,
    extensionPath: string,
    event: string,
    error: string,
    stack?: string,
  ): void;
};

function createHost(): {
  readonly host: NoticeGatewayHost;
  readonly publish: ReturnType<typeof vi.fn<(level: NotificationLevel, message: string) => void>>;
  readonly runtimeLog: RuntimeLog;
} {
  const publish = vi.fn<(level: NotificationLevel, message: string) => void>();
  const runtimeLog = new RuntimeLog({ now: () => 42 });
  const host: NoticeGatewayHost = {
    runtimeHost: { runtimeLog },
    notificationCenter: { publish },
    publishNotice(level, source, message, detail): void {
      interactivePrototype.publishNotice.call(host, level, source, message, detail);
    },
  };
  return { host, publish, runtimeLog };
}

describe("InteractiveMode notification gateways", () => {
  test("routes routine notices without requiring a transcript", () => {
    const { host, publish, runtimeLog } = createHost();

    interactivePrototype.showStatus.call(host, "session saved");
    interactivePrototype.showWarning.call(host, "model fallback active");
    interactivePrototype.showError.call(host, "reload failed");

    expect(publish.mock.calls).toEqual([
      ["info", "session saved"],
      ["warning", "model fallback active"],
      ["error", "reload failed"],
    ]);
    expect(runtimeLog.snapshot()).toMatchObject([
      { level: "info", source: "interactive", message: "session saved" },
      { level: "warning", source: "interactive", message: "model fallback active" },
      { level: "error", source: "interactive", message: "reload failed" },
    ]);
    expect(host).not.toHaveProperty("chatContainer");
  });

  test("preserves extension notification severity", () => {
    const { host, publish, runtimeLog } = createHost();

    interactivePrototype.showExtensionNotify.call(host, "ready");
    interactivePrototype.showExtensionNotify.call(host, "needs attention", "warning");

    expect(publish.mock.calls).toEqual([
      ["info", "ready"],
      ["warning", "needs attention"],
    ]);
    expect(runtimeLog.snapshot()).toMatchObject([
      { level: "info", source: "extension", message: "ready" },
      { level: "warning", source: "extension", message: "needs attention" },
    ]);
  });

  test("keeps extension paths and stacks out of the passive notice", () => {
    const { host, publish, runtimeLog } = createHost();
    const stack = "Error: hook failed\n    at activate (/tmp/extension.ts:4:2)";

    interactivePrototype.showExtensionError.call(
      host,
      "/tmp/extension.ts",
      "tool_call",
      "hook failed",
      stack,
    );

    expect(publish).toHaveBeenCalledWith("error", "extension: hook failed");
    expect(runtimeLog.snapshot()).toMatchObject([
      {
        level: "error",
        source: "extension:tool_call",
        message: "extension: hook failed",
        detail: `/tmp/extension.ts\n${stack}`,
      },
    ]);
  });
});
