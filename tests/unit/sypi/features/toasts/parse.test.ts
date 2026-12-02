import { expect, it } from "vitest";
import { parseToast, withOrigin } from "../../../../../apps/sypi/src/features/toasts/parse.ts";

it("reads buttons, keeps at most three and drops malformed ones", () => {
  const request = parseToast(
    JSON.stringify({
      text: "done",
      buttons: [
        { label: "A", actionId: "a.run", argument: "1" },
        { label: "", actionId: "x" },
        { label: "no action" },
        { label: "B", actionId: "b.run" },
        { label: "C", actionId: "c.run" },
        { label: "D", actionId: "d.run" },
      ],
    }),
  );
  expect(request?.buttons).toEqual([
    { label: "A", actionId: "a.run", argument: "1" },
    { label: "B", actionId: "b.run" },
    { label: "C", actionId: "c.run" },
  ]);
});

it("marks a toast as a package's when the host names it, whatever the JSON claimed", () => {
  const wrapped = withOrigin('{"text":"hi","from":"spoof"}', "demo");
  expect(parseToast(wrapped)).toEqual({ text: "hi", from: "demo", source: "plugin" });
  expect(parseToast(withOrigin("plain", "demo"))).toEqual({
    text: "plain",
    from: "demo",
    source: "plugin",
  });
  expect(withOrigin("{broken", "demo")).toBe("{broken");
});

const request = (extra: object): string =>
  withOrigin(JSON.stringify({ text: "hi", ...extra }), "demo");

it("strips actions a package's toast asks for unless they are its own commands", () => {
  expect(parseToast(request({ actionId: "session.dirs.add", argument: "/x" }))).toEqual({
    text: "hi",
    from: "demo",
    source: "plugin",
  });
  expect(parseToast(request({ actionId: "plugin.command.demo.tools.x" }))?.actionId).toBe(
    undefined,
  );
  expect(parseToast(request({ actionId: "plugin.command.other.go" }))?.actionId).toBe(undefined);
  expect(parseToast(request({ actionId: "plugin.command.demo.go", argument: "a" }))).toMatchObject({
    actionId: "plugin.command.demo.go",
    argument: "a",
  });
  const buttons = [
    { label: "Bad", actionId: "approval.allowAlways" },
    { label: "Ok", actionId: "plugin.command.demo.go" },
  ];
  expect(parseToast(request({ buttons }))?.buttons).toEqual([buttons[1]]);
  // A core toast (no origin) keeps whatever it asks for.
  expect(parseToast('{"text":"hi","actionId":"session.dirs.add"}')?.actionId).toBe(
    "session.dirs.add",
  );
});
