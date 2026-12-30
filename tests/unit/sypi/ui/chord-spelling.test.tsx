import { describe, expect, it } from "vitest";
import { formatChord } from "../../../../apps/sypi/src/actions/chord-text.ts";
import { keyHints } from "../../../../apps/sypi/src/features/library/hint-keys.ts";
import { HintLine } from "../../../../apps/sypi/src/features/hint-line.tsx";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { mountKit } from "./testing.tsx";

describe("one spelling of a key", () => {
  it("capitalises every stroke of a sequence", () => {
    expect(formatChord("ctrl+x ctrl+e")).toBe("Ctrl+X Ctrl+E");
    expect(formatChord("f9 pagedown")).toBe("F9 PgDn");
  });

  it("holds in a hint line however its text wrote the key", async () => {
    const { view } = await mountKit(<HintLine hints="alt+p preview  ctrl+t pin" />);
    expect(view.frame()).toContain("Alt+P preview");
    expect(view.frame()).toContain("Ctrl+T pin");
    await view.unmount();
  });

  it("shows the library's keys as they are set, and drops an unbound one", () => {
    const { library } = testConfig({ library: { keyPin: "ctrl+y", keyArchive: "" } });
    const line = keyHints(library.hints, library);
    expect(line).toContain("Ctrl+Y pin");
    expect(line).toContain("Alt+P preview");
    expect(line).not.toContain("archive");
    expect(line).not.toContain("{");
  });
});
