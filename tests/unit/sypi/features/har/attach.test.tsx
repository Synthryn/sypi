import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  FileRef,
  ImagePart,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { mount } from "../composer/harness.tsx";
import {
  COMPOSER_SEND,
  withMentions,
} from "../../../../../apps/sypi/src/features/composer/index.ts";
import { withHars } from "../../../../../apps/sypi/src/features/har/index.tsx";

const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sypi-har-attach-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Sent {
  readonly text: string;
  readonly attachments: readonly FileRef[] | undefined;
  readonly images: readonly ImagePart[] | undefined;
}

function recorder(): { control: RuntimeControl; sent: Sent[] } {
  const sent: Sent[] = [];
  const control = {
    send: (text: string, attachments?: readonly FileRef[], images?: readonly ImagePart[]) => {
      sent.push({ text, attachments, images });
      return Promise.resolve({ ok: true as const });
    },
  } as unknown as RuntimeControl;
  return { control, sent };
}

/** The frame as running text: borders dropped, wrapped lines joined. */
const plain = (frame: string): string =>
  frame.replace(/[\u2502\u256d\u256e\u2570\u256f\u2500]/gu, " ").replace(/\s+/gu, " ");
const open = (settings: Record<string, Record<string, unknown>> = {}) =>
  mount(settings, { hars: true, workspace: dir });

describe("attaching HAR files", () => {
  it("pasting a .har path attaches it as a chip instead of inserting the path", async () => {
    const m = await open();
    try {
      m.client.switchSession("s1");
      await m.view.user.keyboard(`why slow: ${paste(join(dir, "net", "trace.har"))}`);
      await m.settle();
      expect(plain(m.view.frame())).toContain("trace.har (HAR)");
      expect(m.view.frame()).not.toContain(join(dir, "net"));
      expect(plain(m.view.frame())).toContain("why slow:");
    } finally {
      await m.view.unmount();
    }
  });

  it("sends the capture as a workspace attachment, not as text, then forgets it", async () => {
    const m = await open();
    try {
      m.client.switchSession("s1");
      await m.view.user.keyboard(`go ${paste(join(dir, "net", "trace.har"))}`);
      await m.settle();
      const { control, sent } = recorder();
      const wired = withHars(control, {
        client: m.client,
        intake: m.hars as NonNullable<typeof m.hars>,
      });
      m.actions.provide({
        id: COMPOSER_SEND,
        title: "Send",
        run: (text) => wired.send(text ?? ""),
      });
      await m.view.user.keyboard("\r");
      await m.settle();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toBe("go");
      expect(sent[0]?.attachments).toEqual([{ path: "net/trace.har" }]);
      expect(plain(m.view.frame())).not.toContain("trace.har (HAR)");
    } finally {
      await m.view.unmount();
    }
  });

  it("an @ mention of a .har file is an attachment like any other file", async () => {
    const { control, sent } = recorder();
    const m = await open();
    try {
      const wired = withMentions(control, {
        config: m.configStore,
        workspace: dir,
        sources: { paths: () => Promise.resolve(["net/trace.har"]) },
      });
      await wired.send("look at @net/trace.har");
      expect(sent[0]?.attachments).toEqual([{ path: "net/trace.har" }]);
    } finally {
      await m.view.unmount();
    }
  });

  it("refuses a path outside the workspace and keeps it as typed", async () => {
    const m = await open();
    try {
      m.client.switchSession("s1");
      await m.view.user.keyboard(paste("/elsewhere/trace.har"));
      await m.settle();
      expect(plain(m.view.frame())).toContain("is not inside the workspace, so the runtime");
      expect(plain(m.view.frame())).not.toContain("(HAR)");
    } finally {
      await m.view.unmount();
    }
  });

  it("follows the settings: chip label, attach on paste, and files per prompt", async () => {
    const labelled = await open({ har: { chip: "capture {name}" } });
    try {
      labelled.client.switchSession("s1");
      await labelled.view.user.keyboard(paste(join(dir, "a.har")));
      await labelled.settle();
      expect(plain(labelled.view.frame())).toContain("capture a.har");
    } finally {
      await labelled.view.unmount();
    }

    const off = await open({ har: { attachOnPaste: false } });
    try {
      off.client.switchSession("s1");
      await off.view.user.keyboard(paste(join(dir, "a.har")));
      await off.settle();
      expect(plain(off.view.frame())).not.toContain("(HAR)");
      expect(plain(off.view.frame())).toContain("a.har");
    } finally {
      await off.view.unmount();
    }

    const capped = await open({ har: { maxPerPrompt: 1 } });
    try {
      capped.client.switchSession("s1");
      await capped.view.user.keyboard(paste(join(dir, "a.har")));
      await capped.view.user.keyboard(paste(join(dir, "b.har")));
      await capped.settle();
      expect(plain(capped.view.frame())).toContain("At most 1 HAR files");
    } finally {
      await capped.view.unmount();
    }
  });
});
