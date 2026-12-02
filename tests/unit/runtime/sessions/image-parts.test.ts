import { expect, it } from "vitest";
import {
  imageBlock,
  imageParts,
  MAX_IMAGE_DATA_CHARS,
  parsePromptImages,
  userContent,
  userImages,
} from "../../../../packages/runtime/src/sessions/image-parts.ts";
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
