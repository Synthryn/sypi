import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { failureText } from "../../../../../apps/sypi/src/features/transcript/failure.ts";
import { provenance } from "../../../../../apps/sypi/src/features/memory/model.ts";

const SPECIAL = "cost $$5 and $& stay";

describe("text put into a template", () => {
  it("keeps dollar sequences of a failure reason", () => {
    const t = testConfig().failures;
    expect(failureText(t, { reason: SPECIAL, text: "", ranTools: false })).toContain(SPECIAL);
  });

  it("keeps dollar sequences of a memory's source and place", () => {
    const config = testConfig().memory;
    const line = provenance(
      { id: "1", text: "x", source: SPECIAL, where: "/tmp/$&" },
      config,
      0,
      "24h",
    );
    expect(line).toContain(SPECIAL);
    expect(line).toContain("/tmp/$&");
  });
});
