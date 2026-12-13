import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  FileRef,
  ImagePart,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/actions/catalog.ts";
import { mount, type Mounted } from "../composer/harness.tsx";
import {
  COMPOSER_SEND,
  withMentions,
} from "../../../../../apps/sypi/src/features/composer/index.ts";
import { withImages } from "../../../../../apps/sypi/src/features/images/index.tsx";
import type { ReceiveFiles } from "../../../../../apps/sypi/src/features/images/intake.ts";
import { receiveSink } from "../../../../../apps/sypi/src/features/images/receive.ts";

const board = (receipt: Awaited<ReturnType<ReceiveFiles>>) => () => Promise.resolve(receipt);

const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

let dir = "";
let shot = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sypi-images-"));
  shot = join(dir, "my shot.png");
  writeFileSync(shot, samplePng(160, 100));
  writeFileSync(join(dir, "notes.png"), "this is text, not a picture");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Sent {
  readonly text: string;
  readonly attachments: readonly FileRef[] | undefined;
  readonly images: readonly ImagePart[] | undefined;
}

/** A runtime control that records what it was asked to send. */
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

/** Waits (real time: a pasted path is read from disk) until the running text shows `text`. */
async function shows(mounted: Mounted, text: string): Promise<void> {
  for (
    let attempt = 0;
    attempt < 100 && !plain(mounted.view.frame()).includes(text);
    attempt += 1
  ) {
    await new Promise((done) => setTimeout(done, 20));
    await mounted.settle();
  }
  expect(plain(mounted.view.frame())).toContain(text);
}

const sees = () => Promise.resolve({ model: "Vision", vision: true });
const mystery = () => Promise.resolve({ model: "Mystery", vision: null });

/** A terminal that does not speak the clipboard protocol. */
const unsupportedTerminal: ReceiveFiles = () =>
  Promise.resolve({ ok: false, code: "SYTUI_CLIPBOARD_UNSUPPORTED", message: "no" });

const escaped = (path: string): string => path.replaceAll(" ", "\\ ");

describe("attaching images", () => {
  it("pasting an image path attaches it with a chip, and the prompt sends the image", async () => {
    const m = await mount({}, { images: {} });
    try {
      m.client.switchSession("s1");
      await m.view.user.keyboard(`look: ${paste(escaped(shot))}`);
      await shows(m, "my shot.png 160x100");
      expect(m.view.frame()).toContain("my shot.png 160x100");
      expect(m.view.frame()).not.toContain(shot);

      const { control, sent } = recorder();
      const wired = withImages(control, {
        client: m.client,
        config: m.configStore,
        intake: m.intake as NonNullable<typeof m.intake>,
        model: sees,
      });
      m.actions.provide({
        id: COMPOSER_SEND,
        title: "Send",
        run: (text) => wired.send(text ?? ""),
      });
      await m.view.user.keyboard("\r");
      await m.settle();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toBe("look:");
      expect(sent[0]?.images).toEqual([
        {
          name: "my shot.png",
          mimeType: "image/png",
          data: samplePng(160, 100).toString("base64"),
        },
      ]);
      // Sent images are no longer drafts.
      expect(m.view.frame()).not.toContain("my shot.png");
    } finally {
      await m.view.unmount();
    }
  });

  it("a path that is not on this machine says so, and over SSH explains the upload gap", async () => {
    const missing = "/Users/me/Desktop/screenshot.png";
    const local = await mount({}, { images: {} });
    const remote = await mount({}, { images: { remoteHost: () => "devbox" } });
    try {
      await local.view.user.keyboard(paste(missing));
      await shows(local, "does not exist on this machine.");
      expect(plain(local.view.frame())).toContain(`${missing} does not exist on this machine.`);
      await remote.view.user.keyboard(paste(missing));
      await shows(remote, "is not on devbox");
      const frame = plain(remote.view.frame());
      expect(frame).toContain("is not on devbox");
      expect(frame).toContain("scp");
      // Nothing was attached: the pasted path stays in the draft as typed.
      expect(remote.intake?.drafts.get()).toEqual({});
      expect(frame).toContain("screenshot.png");
    } finally {
      await local.view.unmount();
      await remote.view.unmount();
    }
  });

  it("a file dropped over SSH arrives as bytes from the terminal and attaches", async () => {
    const asked: string[] = [];
    receiveSink.current = (pasted) => {
      asked.push(pasted);
      return Promise.resolve({
        ok: true,
        source: "clipboard",
        files: [{ kind: "bytes", mime: "image/png", bytes: samplePng(40, 30) }],
      });
    };
    const remote = await mount({}, { images: { remoteHost: () => "devbox" } });
    try {
      await remote.view.user.keyboard(`look: ${paste("/Users/me/Desktop/screenshot.png")}`);
      await remote.settle();
      expect(asked).toEqual(["/Users/me/Desktop/screenshot.png"]);
      expect(plain(remote.view.frame())).toContain("screenshot.png 40x30");
      expect(plain(remote.view.frame())).not.toContain("/Users/me/Desktop");
    } finally {
      receiveSink.current = undefined;
      await remote.view.unmount();
    }
  });

  it("Ctrl+V runs Paste image: the clipboard's image attaches, and an empty clipboard says so", async () => {
    receiveSink.current = board({
      ok: true,
      source: "clipboard",
      files: [{ kind: "bytes", mime: "image/png", bytes: samplePng(40, 30) }],
    });
    const m = await mount({}, { images: {} });
    try {
      expect(buildCatalog(m.actions.list()).byKey("ctrl+v")?.id).toBe("composer.pasteImage");
      m.client.switchSession("s1");
      await m.settle();
      await m.actions.run("composer.pasteImage");
      await new Promise((r) => setTimeout(r, 300));
      await m.settle();
      expect(plain(m.view.frame())).toContain("clipboard-1.png 40x30");
    } finally {
      await m.view.unmount();
    }
    receiveSink.current = board({ ok: false, code: "SYTUI_CLIPBOARD_EMPTY", message: "empty" });
    const empty = await mount({}, { images: {} });
    try {
      empty.client.switchSession("s1");
      await empty.settle();
      await empty.actions.run("composer.pasteImage");
      await new Promise((r) => setTimeout(r, 300));
      await empty.settle();
      expect(plain(empty.view.frame())).toContain("No image on the clipboard");
    } finally {
      receiveSink.current = undefined;
      await empty.view.unmount();
    }
  });

  it("over SSH a terminal that sends nothing leaves the path in the draft with the scp hint", async () => {
    receiveSink.current = unsupportedTerminal;
    const remote = await mount({}, { images: { remoteHost: () => "devbox" } });
    try {
      await remote.view.user.keyboard(paste("/Users/me/Desktop/screenshot.png"));
      await remote.settle();
      expect(plain(remote.view.frame())).toContain("did not send the file");
      expect(remote.intake?.drafts.get()).toEqual({});
    } finally {
      receiveSink.current = undefined;
      await remote.view.unmount();
    }
  });

  it("a local session never asks the terminal for a file", async () => {
    const asked: string[] = [];
    receiveSink.current = (pasted) => {
      asked.push(pasted);
      return Promise.resolve({ ok: true, source: "text", files: [] });
    };
    const local = await mount({}, { images: {} });
    try {
      await local.view.user.keyboard(paste(shot));
      await shows(local, "my shot.png 160x100");
      expect(asked).toEqual([]);
      expect(local.view.frame()).toContain("my shot.png 160x100");
    } finally {
      receiveSink.current = undefined;
      await local.view.unmount();
    }
  });

  it("a file with an image name that is not an image is refused", async () => {
    const m = await mount({}, { images: {} });
    try {
      await m.view.user.keyboard(paste(join(dir, "notes.png")));
      await shows(m, "notes.png is not a readable image.");
      expect(plain(m.view.frame())).toContain("notes.png is not a readable image.");
    } finally {
      await m.view.unmount();
    }
  });

  it("settings decide: the chip label, whether paths attach, and how many images a prompt takes", async () => {
    const chip = await mount({ images: { chip: "[img {name}]" } }, { images: {} });
    const off = await mount({ images: { attachOnPaste: false } }, { images: {} });
    const one = await mount({ images: { maxPerPrompt: 1 } }, { images: {} });
    try {
      await chip.view.user.keyboard(paste(shot));
      await shows(chip, "[img my shot.png]");
      expect(chip.view.frame()).toContain("[img my shot.png]");

      await off.view.user.keyboard(paste(escaped(shot)));
      await off.settle();
      expect(off.view.frame()).not.toContain("[img");
      expect(off.intake?.drafts.get()).toEqual({});

      await one.view.user.keyboard(paste(`${escaped(shot)} ${escaped(shot)}`));
      await shows(one, "A prompt takes at most 1 images.");
      expect(plain(one.view.frame())).toContain("A prompt takes at most 1 images.");
    } finally {
      await chip.view.unmount();
      await off.view.unmount();
      await one.view.unmount();
    }
  });

  it("bytes from any other source (an upload, the clipboard) attach under the same limits", async () => {
    const m = await mount({ images: { autoResize: false, maxBytes: 2000 } }, { images: {} });
    try {
      m.client.switchSession("s1");
      expect((await m.intake?.attachBytes("s1", "pasted.png", samplePng(8, 8)))?.ok).toBe(true);
      expect(await m.intake?.attachBytes("s1", "big.png", samplePng(160, 100))).toMatchObject({
        ok: false,
        reason: expect.stringContaining("big.png is 29.8 KiB; the limit is 2.0 KiB."),
      });
      expect(await m.intake?.attachBytes("s1", "x.png", Buffer.from("text"))).toMatchObject({
        ok: false,
      });
      await m.settle();
      expect(m.view.frame()).toContain("pasted.png 8x8");
    } finally {
      await m.view.unmount();
    }
  });

  it("the chip's remove button detaches the image", async () => {
    const m = await mount({}, { images: {} });
    try {
      m.client.switchSession("s1");
      await m.view.user.keyboard(paste(shot));
      await shows(m, "my shot.png 160x100");
      expect(m.view.frame()).toContain("my shot.png 160x100");
      await m.view.user.press(m.view.getByRole("button", { name: "x" }));
      await m.settle();
      expect(m.view.frame()).not.toContain("my shot.png");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("sending images", () => {
  async function attached(settings: Record<string, Record<string, unknown>> = {}) {
    const m = await mount(settings, { images: {} });
    m.client.switchSession("s1");
    await m.view.user.keyboard(paste(shot));
    await shows(m, "my shot.png 160x100");
    const inner = recorder();
    const wire = (model: () => Promise<{ model: string; vision: boolean | null } | undefined>) =>
      withImages(inner.control, {
        client: m.client,
        config: m.configStore,
        intake: m.intake as NonNullable<typeof m.intake>,
        model,
      });
    return { m, inner, wire };
  }

  it("a model without vision refuses the prompt with the reason and keeps the images", async () => {
    const { m, inner, wire } = await attached();
    try {
      const result = await wire(() => Promise.resolve({ model: "Text-only", vision: false })).send(
        "hi",
      );
      expect(result).toEqual({
        ok: false,
        reason:
          "Text-only does not read images. Pick a model with vision (/model) or remove the images.",
      });
      expect(inner.sent).toEqual([]);
      expect(m.intake?.drafts.get()["s1"]).toHaveLength(1);
    } finally {
      await m.view.unmount();
    }
  });

  it("an unknown vision answer follows the setting", async () => {
    const send = await attached();
    const refuse = await attached({ images: { unknownVision: "refuse" } });
    try {
      expect((await send.wire(mystery).send("hi")).ok).toBe(true);
      expect((await refuse.wire(mystery).send("hi")).ok).toBe(false);
    } finally {
      await send.m.view.unmount();
      await refuse.m.view.unmount();
    }
  });

  it("blocked images refuse the prompt even for a vision model and stay attached", async () => {
    const { m, inner, wire } = await attached({ images: { block: true } });
    try {
      const result = await wire(() => Promise.resolve({ model: "Seer", vision: true })).send("hi");
      expect(result.ok).toBe(false);
      expect(inner.sent).toEqual([]);
      expect(m.intake?.drafts.get()["s1"]).toHaveLength(1);
    } finally {
      await m.view.unmount();
    }
  });

  it("an @ mention of an image file attaches it as an image, not as text", async () => {
    const { m, inner, wire } = await attached();
    try {
      m.intake?.clear("s1");
      const control = withMentions(
        wire(() => Promise.resolve({ model: "V", vision: true })),
        {
          config: m.configStore,
          workspace: dir,
          sources: { paths: () => Promise.resolve(["my shot.png", "notes.txt"]) },
          ...(m.intake === undefined ? {} : { intake: m.intake }),
        },
      );
      await control.send('see @"my shot.png" and @notes.txt');
      expect(inner.sent[0]?.attachments).toEqual([{ path: "notes.txt" }]);
      expect(inner.sent[0]?.images?.map((image) => image.name)).toEqual(["my shot.png"]);
    } finally {
      await m.view.unmount();
    }
  });
});
