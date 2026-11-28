import { expect, it } from "vitest";
import { parseToast, withOrigin } from "./parse.ts";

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
