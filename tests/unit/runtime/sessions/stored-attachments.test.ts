import { expect, it } from "vitest";
import { imageBlock } from "../../../../packages/runtime/src/sessions/image-parts.ts";
import { storedAttachments } from "../../../../packages/runtime/src/sessions/stored-attachments.ts";
import {
  fileBlock,
  harBlock,
  withContext,
} from "../../../../packages/runtime/src/sessions/user-context.ts";

it("reads back the files, captures and images a prompt carried, in order", () => {
  const stored = withContext("explain these", [
    fileBlock({
      path: 'src/a "b".ts',
      from: 2,
      to: 3,
      truncated: true,
      content: "x</attachment>y",
    }),
    imageBlock({ name: "shot.png", mimeType: "image/png", data: "AAAA" }),
    harBlock({ path: "net.har", entries: 7 }),
  ]);
  expect(storedAttachments(stored)).toEqual([
    {
      kind: "file",
      path: 'src/a "b".ts',
      from: 2,
      to: 3,
      truncated: true,
      text: "x</attachment>y",
    },
    { kind: "image", name: "shot.png", mimeType: "image/png", bytes: 3 },
    { kind: "har", path: "net.har", entries: 7 },
  ]);
});

it("ignores attachment-looking text the person typed", () => {
  expect(storedAttachments('<attachment path="x">\nsecret\n</attachment>')).toEqual([]);
});
