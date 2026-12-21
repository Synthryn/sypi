import { expect, it } from "vitest";
import {
  encodedToolResult,
  toolResponse,
  toolResultContent,
} from "../../../../packages/runtime/src/context/request-opaque.ts";
import { imageParts } from "../../../../packages/runtime/src/sessions/image-parts.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/journal.ts";

const DATA = "iVBORw0KGgo=";
const record = (content: unknown): ConversationRecord =>
  ({ kind: "tool-result", effectId: "c", content }) as unknown as ConversationRecord;
const image = record({
  status: "completed",
  operation: "read-image",
  path: "shot.png",
  mimeType: "image/png",
  bytes: 8,
  data: DATA,
});

it("sends an image a read returned as an image part, never as base64 text", () => {
  const content = toolResultContent(image, imageParts.messages, undefined);
  expect(Array.isArray(content)).toBe(true);
  const serialized = JSON.stringify(content);
  expect(serialized).toContain('"type":"image"');
  // The base64 appears once, in the image part, and not in the text part.
  expect(serialized.split(DATA)).toHaveLength(2);
});

it("tells the model the image was not sent when images are withheld or the dialect cannot carry one", () => {
  const withheld = toolResultContent(image, imageParts.messages, { withhold: true });
  expect(typeof withheld).toBe("string");
  expect(withheld).toContain("withholds images");
  expect(withheld).not.toContain(DATA);
  expect(encodedToolResult(image)).toContain("cannot receive images");
  expect(JSON.stringify(toolResponse(image))).not.toContain(DATA);
});

it("leaves every other tool result as its plain JSON text", () => {
  const read = record({ status: "completed", operation: "read", text: "hi" });
  expect(toolResultContent(read, imageParts.messages, undefined)).toBe(encodedToolResult(read));
  expect(encodedToolResult(read)).toBe(JSON.stringify(read.content));
});

it("sends each PDF page image as its own image part, keeping the text and dropping the base64 from the JSON", () => {
  const pdf = record({
    status: "completed",
    operation: "read-pdf",
    path: "a.pdf",
    text: "--- page 1 ---\nhello",
    images: [
      { page: 1, mimeType: "image/png", data: DATA },
      { page: 3, mimeType: "image/png", data: DATA },
    ],
  });
  const content = toolResultContent(pdf, imageParts.messages, undefined);
  const serialized = JSON.stringify(content);
  expect(serialized.match(/"type":"image"/gu)).toHaveLength(2);
  expect(serialized).toContain("hello");
  expect(serialized.split(DATA)).toHaveLength(3);
  expect(toolResultContent(pdf, imageParts.messages, { withhold: true })).not.toContain(DATA);
});
