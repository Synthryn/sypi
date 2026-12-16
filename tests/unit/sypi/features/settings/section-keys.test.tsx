import { describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { pluginSettingsFeature } from "../../../../../apps/sypi/src/features/plugin-settings/index.tsx";
import { mountSettings } from "./harness.tsx";

const SLACK: ExtensionDetails = {
  id: "slack",
  name: "slack",
  displayName: "Slack",
  version: "0.1.0",
  description: "Slack",
  origin: "local:slack",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
  settings: [
    { id: "senders", kind: "text", label: "Members who may message the app" },
    { id: "approvers", kind: "text", label: "Members who may answer approvals" },
  ],
};

describe("a field in a settings panel", () => {
  it("leaves PageDown to the page, which scrolls on past the panel", async () => {
    const extensions = inMemoryExtensions({ "/slack": SLACK });
    const review = await extensions.review({ kind: "path", path: "/slack" });
    if (!review.ok) throw new Error("the fixture package did not review");
    await extensions.install(review.review.token);
    const editor = inMemoryProfileEditor({
      profiles: [{ id: "main", name: "Main", body: {} }],
      active: "main",
    });
    const m = await mountSettings({}, [pluginSettingsFeature({ extensions, editor })], {
      columns: 150,
      rows: 29,
      still: true,
    });
    await m.open("extensions.showCatalog");
    await m.settle();
    await m.view.user.press(m.view.getByRole("textbox", { name: /may message the app/u }));
    await m.keys("U123");
    expect(m.frame()).toContain("U123");
    await m.keys("{PageDown}");
    await m.settle();
    // A page further down, the form's own top has scrolled away.
    expect(m.frame()).not.toContain("Members who may message the app");
  });
});
