import { describe, expect, it } from "vitest";
import { instructionPreviewControl } from "../../../../apps/sypi/src/runtime/instructions.ts";

describe("instruction preview control", () => {
  it("is absent without peer support and unavailable without a profile", async () => {
    expect(instructionPreviewControl({}, () => "p")).toBeUndefined();
    const control = instructionPreviewControl(
      { previewInstructions: () => Promise.resolve({ status: "ready" }) },
      () => undefined,
    );
    expect(await control?.()).toEqual({ status: "unavailable" });
  });

  it("previews the named profile, else the active one, and reduces the answer", async () => {
    const asked: string[] = [];
    const control = instructionPreviewControl(
      {
        previewInstructions: (id: string) => {
          asked.push(id);
          return Promise.resolve({
            status: "ready",
            instructions: `for ${id}`,
            settingsRevision: 4,
            skillCount: 1,
            sources: [{ kind: "profile-instructions", id: "i1" }],
            revisions: [
              { profileId: id, status: "available", revision: "r9" },
              { profileId: "gone", status: "deleted" },
            ],
          });
        },
      },
      () => "active",
    );
    expect(await control?.()).toMatchObject({ status: "ready", text: "for active" });
    const next = await control?.("next");
    expect(asked).toEqual(["active", "next"]);
    expect(next).toEqual({
      status: "ready",
      text: "for next",
      settingsRevision: 4,
      skillCount: 1,
      sources: [{ kind: "profile-instructions", id: "i1" }],
      revisions: [
        { profileId: "next", status: "available", revision: "r9" },
        { profileId: "gone", status: "deleted", revision: undefined },
      ],
    });
  });

  it("reports an unavailable preview", async () => {
    const control = instructionPreviewControl(
      { previewInstructions: () => Promise.resolve({ status: "unavailable" }) },
      () => "p",
    );
    expect(await control?.()).toEqual({ status: "unavailable" });
  });
});
