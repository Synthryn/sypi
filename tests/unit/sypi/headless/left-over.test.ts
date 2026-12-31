import { afterEach, expect, it } from "vitest";
import { leftPrivateNotice } from "../../../../apps/sypi/src/features/private/left-over.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { start } from "./harness.ts";
import { open, privateWindow } from "./launch-fixture.ts";

const LEFT = "Private sessions left over in this folder: ";
const closing: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const window of closing.splice(0)) await window.close();
});

/** What a window's start says about private sessions left over. */
async function said(runtime: Awaited<ReturnType<typeof start>>, ...flags: string[]) {
  const window = await open(runtime, ...flags);
  closing.push(window);
  const line = (await window.launch()).split("\n").find((text) => text.includes(LEFT));
  return { window, line };
}

it("says how many private sessions were left behind, until they are deleted", async () => {
  const runtime = await start();
  // Closed without erasing, as a killed window: two with messages and one never used.
  for (const text of ["a secret", "another", undefined])
    await (await privateWindow(runtime, text)).close();
  const { window, line } = await said(runtime);
  expect(line).toContain(`${LEFT}2.`);
  expect((await said(runtime, "--private")).line).toContain(`${LEFT}2.`);
  await closing.pop()?.close();
  for (const row of await window.listed()) {
    expect(row.private).toBe(true);
    expect(await window.control.library?.remove?.(row)).toMatchObject({ ok: true });
  }
  expect((await said(runtime)).line).toBeUndefined();
});

it("counts none while an open private window may still erase it", async () => {
  const runtime = await start();
  const hidden = await privateWindow(runtime, "a secret");
  await hidden.control.newSession?.(); // it erases the first one too
  expect((await said(runtime)).line).toBeUndefined();
  expect(await hidden.erase()).toMatchObject({ kept: false });
  await hidden.close();
  expect((await said(runtime)).line).toBeUndefined();
});

it("counts none that a window shows", async () => {
  const runtime = await start();
  const left = await privateWindow(runtime, "a secret");
  await left.close();
  const { window } = await said(runtime);
  expect(await window.control.library?.resume?.({ id: left.id(), title: null })).toMatchObject({
    ok: true,
  });
  expect((await said(runtime)).line).toBeUndefined();
});

it.each([
  { runtime: "cannot tell", leftPrivate: () => Promise.reject(new Error("method not found")) },
  { runtime: "has none left", leftPrivate: () => Promise.resolve(0) },
])("says nothing when the runtime $runtime", async ({ leftPrivate }) => {
  const control = { library: { leftPrivate } } as unknown as Parameters<
    typeof leftPrivateNotice
  >[0];
  expect(await leftPrivateNotice(control, testConfig())).toBeUndefined();
});
