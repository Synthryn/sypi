import { expect, it } from "vitest";
import { permissionRequest } from "../../../../../apps/sypi/src/acp/permission.ts";
import { allowedAfter, EDIT, mount } from "./harness.tsx";

const UNSHOWN = "What it changes cannot be shown.";
const request = {
  type: "approval_request",
  approvalId: "a1",
  tool: "edit",
  arguments: "path: big.txt",
  scope: "",
  prompt: "",
  unshown: UNSHOWN,
} as const;

it.each([
  ["a tall window", {}, 40],
  ["Minimal", { ui: { mode: "minimal" } }, 40],
] as const)("the card says that a change cannot be shown (%s)", async (_name, config, rows) => {
  const t = await mount(config, rows, 100);
  try {
    await t.ask("a1", { ...EDIT, unshown: UNSHOWN });
    expect(t.view.frame()).toContain(UNSHOWN);
  } finally {
    await t.view.unmount();
  }
});

it("allows it on a short window only once that was on screen", async () => {
  const t = await mount({ approvals: { smoothScroll: false } }, 14, 100);
  try {
    await t.ask("a1", { ...EDIT, unshown: UNSHOWN });
    expect(await allowedAfter(t, [UNSHOWN])).toBe(true);
  } finally {
    await t.view.unmount();
  }
});

it("tells the editor that a change cannot be shown, also where it draws its own diff", () => {
  const plain = permissionRequest("s", "c", request, undefined, false);
  expect(JSON.stringify(plain.toolCall["content"])).toContain(UNSHOWN);
  const drawn = permissionRequest("s", "c", request, undefined, true);
  expect(drawn.toolCall["content"]).toBeUndefined();
  expect(drawn.toolCall["title"]).toBe(`edit: ${UNSHOWN}`);
});
