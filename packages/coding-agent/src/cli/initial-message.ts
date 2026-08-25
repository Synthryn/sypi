import type { ImageContent } from "@synthryn/sypi-ai";
import type { Args } from "./args.ts";

export interface InitialMessageInput {
  parsed: Args;
  fileText?: string;
  fileImages?: ImageContent[];
  stdinContent?: string;
}

export interface InitialMessageResult {
  initialMessage?: string;
  initialImages?: ImageContent[];
  /**
   * `parsed.messages` minus the one consumed into `initialMessage`. The caller
   * must pass this on rather than `parsed.messages`, which is left untouched.
   */
  remainingMessages: string[];
}

/**
 * Combine stdin content, @file text, and the first CLI message into a single
 * initial prompt for non-interactive mode.
 */
export function buildInitialMessage({
  parsed,
  fileText,
  fileImages,
  stdinContent,
}: InitialMessageInput): InitialMessageResult {
  const parts: string[] = [];
  if (stdinContent !== undefined) {
    parts.push(stdinContent);
  }
  if (fileText) {
    parts.push(fileText);
  }

  const [first, ...remainingMessages] = parsed.messages;
  if (first !== undefined) parts.push(first);

  const initialMessage = parts.length > 0 ? parts.join("") : undefined;
  const initialImages = fileImages && fileImages.length > 0 ? fileImages : undefined;
  return {
    remainingMessages,
    ...(initialMessage === undefined ? {} : { initialMessage }),
    ...(initialImages === undefined ? {} : { initialImages }),
  };
}
