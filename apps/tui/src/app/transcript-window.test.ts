import { expect, it } from "vitest";
import type { RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { boundTranscript } from "./transcript-window.ts";

const entry = (id: string): RuntimeTranscriptEntry => ({
  id,
  kind: id.startsWith("plugin-") ? "tool" : "user",
  status: "completed",
  title: id,
  content: id,
});

it("a full conversation window cannot evict saved publications, and the reverse", () => {
  const saved = Array.from({ length: 32 }, (_, index) => entry(`plugin-${index}`));
  const conversation = Array.from({ length: 40 }, (_, index) => entry(`user-${index}`));
  const bounded = boundTranscript([...saved, ...conversation]);
  expect(bounded.filter((item) => item.id.startsWith("plugin-")).map((item) => item.id)).toEqual(
    saved.map((item) => item.id),
  );
  expect(bounded.filter((item) => item.id.startsWith("user-")).map((item) => item.id)).toEqual(
    conversation.slice(-32).map((item) => item.id),
  );
  const crowded = boundTranscript([
    ...Array.from({ length: 40 }, (_, index) => entry(`plugin-${index}`)),
    entry("user-latest"),
  ]);
  expect(crowded.at(-1)?.id).toBe("user-latest");
  expect(crowded).toHaveLength(33);
});
