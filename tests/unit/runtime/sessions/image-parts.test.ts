import { expect, it } from "vitest";
import {
  imageBlock,
  imageKey,
  imageParts,
  MAX_IMAGE_DATA_CHARS,
  parsePromptImages,
  userContent,
  userImages,
} from "../../../../packages/runtime/src/sessions/image-parts.ts";
import { messagesHistory } from "../../../../packages/runtime/src/context/request-native-history.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/journal.ts";
import { captureChatCompletionsOptions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions-options.ts";
import { serializeChatCompletionsRequestBody } from "../../../../packages/runtime/src/providers/_dialects/chat-completions-body.ts";
import {
  displayText,
  shownText,
  withContext,
} from "../../../../packages/runtime/src/sessions/user-context.ts";

const image = { name: 'shot "1".png', mimeType: "image/png", data: "iVBORw0KGgo=" };
const stored = withContext("What is in this?", [imageBlock(image)]);

it("a submitted image reaches each provider as an image part, text first", () => {
  const split = userImages(stored);
  expect(split?.images).toEqual([image]);
  expect(split?.text).toContain("What is in this?");
  expect(split?.text).not.toContain(image.data);

  const shapes = (format: Parameters<typeof userContent>[1]) =>
    userContent(stored, format, () => "plain") as Record<string, unknown>[];
  expect(shapes(imageParts.chat)[1]).toEqual({
    type: "image_url",
    image_url: { url: `data:image/png;base64,${image.data}` },
  });
  expect(shapes(imageParts.messages)[1]).toMatchObject({
    type: "image",
    source: { type: "base64", media_type: "image/png", data: image.data },
  });
  expect(shapes(imageParts.responses)[1]).toMatchObject({ type: "input_image" });
  expect(shapes(imageParts.generateContent)[1]).toEqual({
    inlineData: { mimeType: "image/png", data: image.data },
  });
  expect(shapes(imageParts.bedrock)[1]).toEqual({
    image: { format: "png", source: { bytes: image.data } },
  });
});

it("a prompt without images stays plain text and the transcript never shows the bytes", () => {
  expect(userContent("hello", imageParts.chat, () => "plain")).toBe("plain");
  expect(displayText(stored)).toBe("What is in this?");
});

it("refuses images that are not base64 pictures or do not fit one frame", () => {
  expect(parsePromptImages([image])).toMatchObject({ ok: true });
  expect(parsePromptImages([{ ...image, mimeType: "image/svg+xml" }])).toMatchObject({ ok: false });
  expect(parsePromptImages([{ ...image, data: "<script>" }])).toMatchObject({ ok: false });
  expect(parsePromptImages([{ ...image, extra: 1 }])).toMatchObject({ ok: false });
  const big = { ...image, data: "A".repeat(MAX_IMAGE_DATA_CHARS + 4) };
  expect(parsePromptImages([big])).toEqual({ ok: false, reason: "the images are too large" });
});

it("the transcript shows an attached image by name, never its bytes", () => {
  expect(shownText(stored)).toBe('What is in this?\n\n▣ shot "1".png');
  expect(shownText("plain")).toBe("plain");
});

it("a chat-completions body takes a user message with image parts", () => {
  const options = captureChatCompletionsOptions({ service: "openai" }, "gpt-5");
  const content = userContent(stored, imageParts.chat, () => "plain");
  expect(() =>
    serializeChatCompletionsRequestBody(
      { messages: [{ role: "user", content }] },
      "gpt-5",
      options,
    ),
  ).not.toThrow();
  expect(() =>
    serializeChatCompletionsRequestBody(
      {
        messages: [
          { role: "user", content: [{ type: "image_url", image_url: { url: "http://x" } }] },
        ],
      },
      "gpt-5",
      options,
    ),
  ).toThrow("supports only");
});

it("withholding sends no image data to any provider and names each image left out", () => {
  const all = Object.values(imageParts).map((format) =>
    JSON.stringify(userContent(stored, format, () => "plain", { withhold: true })),
  );
  // responses, messages, bedrock, generateContent and chat.
  expect(all).toHaveLength(5);
  for (const body of all) {
    expect(body).not.toContain(image.data);
    expect(body).toContain("[image not sent: shot &quot;1&quot;.png]");
  }
});

it("an image with a provider file id goes by reference, the rest inline", () => {
  const other = { ...image, name: "b.png", data: "AAAA" };
  const two = withContext("two", [imageBlock(image), imageBlock(other)]);
  const files = new Map([[imageKey(image), "file_abc"]]);
  const parts = userContent(two, imageParts.messages, () => "plain", {
    withhold: false,
    files,
  }) as Record<string, unknown>[];
  expect(parts[1]).toEqual({ type: "image", source: { type: "file", file_id: "file_abc" } });
  expect(parts[2]).toMatchObject({ source: { type: "base64", data: "AAAA" } });
});

it("a Messages request built with images withheld carries no image data, with file ids carries only the id", () => {
  const record = {
    kind: "user-message",
    content: { text: stored },
  } as unknown as ConversationRecord;
  const body = (delivery?: Parameters<typeof messagesHistory>[4]) =>
    JSON.stringify(messagesHistory([record], "messages", "account", undefined, delivery));
  expect(body()).toContain(image.data);
  expect(body({ withhold: true })).not.toContain(image.data);
  const referenced = body({ withhold: false, files: new Map([[imageKey(image), "file_abc"]]) });
  expect(referenced).not.toContain(image.data);
  expect(referenced).toContain('"file_id":"file_abc"');
});
