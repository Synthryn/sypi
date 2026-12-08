import { expect, it } from "vitest";
import { completeWord } from "../../../../../apps/sypi/src/features/composer/word-complete.ts";

const vocabulary = "3 refactor reflect review";

it("completes the word being typed at the end of the draft to the best match", () => {
  expect(completeWord("ref", vocabulary)).toBe("refactor");
  expect(completeWord("please refl", vocabulary)).toBe("reflect");
  expect(completeWord("run\nrev", vocabulary)).toBe("review");
});

it("completes nothing for a short prefix, a finished word, an unknown prefix or no vocabulary", () => {
  expect(completeWord("re", vocabulary)).toBeUndefined();
  expect(completeWord("refactor", vocabulary)).toBeUndefined();
  expect(completeWord("ref ", vocabulary)).toBeUndefined();
  expect(completeWord("xyz", vocabulary)).toBeUndefined();
  expect(completeWord("ref", "")).toBeUndefined();
  expect(completeWord("2ref", vocabulary)).toBeUndefined();
});

it("honours the shortest prefix the package offers", () => {
  expect(completeWord("re", "2 refactor")).toBe("refactor");
});
