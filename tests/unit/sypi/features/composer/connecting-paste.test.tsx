import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  memoryOf,
  type ComposerMemory,
} from "../../../../../apps/sypi/src/features/composer/model.ts";
import { adoptSession, CONNECTING_SESSION } from "../../../../../apps/sypi/src/runtime/pending.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { localImageSource } from "../../../../../apps/sypi/src/features/images/index.tsx";
import { createHarIntake } from "../../../../../apps/sypi/src/features/har/index.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mount } from "./harness.tsx";

const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sypi-connecting-paste-"));
  writeFileSync(join(dir, "shot.png"), samplePng(80, 50));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a paste made against the connecting stand-in", () => {
  it("a HAR pasted for the stand-in after adoption lands on the session that replaced it", async () => {
    const hars = createHarIntake({ config: createStore(testConfig({})) });
    hars.move(CONNECTING_SESSION, "real");
    await hars.paste(CONNECTING_SESSION, dir, join(dir, "trace.har"));
    expect(hars.drafts.get()["real"]?.map((har) => har.name)).toEqual(["trace.har"]);
    expect(hars.drafts.get()[CONNECTING_SESSION]).toBeUndefined();
  });

  it("a finished picture load strips the session it was pasted into, not the one open by then", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const m = await mount(
      {},
      {
        images: {
          source: {
            read: async (file, maxBytes) => {
              await gate;
              return await localImageSource.read(file, maxBytes);
            },
          },
        },
        workspace: dir,
      },
    );
    try {
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      const path = join(dir, "shot.png");
      await m.view.user.keyboard(paste(path));
      adoptSession(m.client, "real", [m.intake as NonNullable<typeof m.intake>]);
      m.client.setDraft("other", `keep ${path}`);
      m.client.switchSession("other");
      await m.settle();
      release();
      for (let i = 0; i < 100 && m.intake?.drafts.get()["real"] === undefined; i += 1) {
        await new Promise((done) => setTimeout(done, 20));
        await m.settle();
      }
      expect(m.intake?.drafts.get()["real"]?.length).toBe(1);
      expect(selectDraft(m.client.get(), "other")).toBe(`keep ${path}`);
    } finally {
      await m.view.unmount();
    }
  });
});

describe("composer memory", () => {
  it("only a real session takes over what was made while connecting", () => {
    const memory: ComposerMemory = new Map();
    const connecting = memoryOf(memory, CONNECTING_SESSION);
    expect(memoryOf(memory, "")).not.toBe(connecting);
    expect(memoryOf(memory, "real")).toBe(connecting);
  });
});
