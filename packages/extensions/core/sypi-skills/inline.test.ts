import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  InputEventResult,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { AutocompleteProvider } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  createInlineSkillAutocompleteProvider,
  getInlineSkillNames,
  referencedInlineSkills,
  registerInlineSkillIdentifier,
} from "./inline.ts";

const commands = [
  { name: "skill:review", source: "skill" as const, description: "review changes" },
  { name: "skill:review-my", source: "skill" as const, description: "review my changes" },
  { name: "skill:review", source: "skill" as const },
  { name: "deploy", source: "extension" as const },
];

function apiForCommands(): ExtensionAPI {
  return { getCommands: () => commands } as unknown as ExtensionAPI;
}

function fallbackAutocomplete(): AutocompleteProvider {
  return {
    async getSuggestions() {
      return { prefix: "#", items: [{ value: "#fallback", label: "#fallback" }] };
    },
    applyCompletion(lines, cursorLine, cursorCol) {
      return { lines, cursorLine, cursorCol };
    },
    shouldTriggerFileCompletion: () => true,
  };
}

describe("inline skill discovery", () => {
  it("returns distinct skill names and excludes other commands", () => {
    expect(getInlineSkillNames(apiForCommands())).toEqual(["review", "review-my"]);
  });

  it("requires complete known aliases", () => {
    expect(
      referencedInlineSkills(
        "Use $review, then $review again; skip $reviewing and $unknown.",
        new Set(["review"]),
      ),
    ).toEqual(["review"]);
  });
});

describe("inline skill input", () => {
  it("routes one known alias through the native skill command", async () => {
    let handler:
      | ((event: InputEvent, ctx: ExtensionContext) => Promise<InputEventResult | void>)
      | undefined;
    const api = {
      ...apiForCommands(),
      on(event: string, candidate: typeof handler): void {
        if (event === "input") handler = candidate;
      },
    } as unknown as ExtensionAPI;
    registerInlineSkillIdentifier(api);

    const result = await handler?.(
      { type: "input", text: "Use $review to inspect this", source: "interactive" },
      {} as ExtensionContext,
    );
    expect(result).toEqual({
      action: "transform",
      text: "/skill:review Use $review to inspect this",
    });
  });

  it("leaves unknown, multi-skill, slash, and extension input unchanged", async () => {
    let handler:
      | ((event: InputEvent, ctx: ExtensionContext) => Promise<InputEventResult | void>)
      | undefined;
    const api = {
      ...apiForCommands(),
      on(event: string, candidate: typeof handler): void {
        if (event === "input") handler = candidate;
      },
    } as unknown as ExtensionAPI;
    registerInlineSkillIdentifier(api);
    const input = (text: string, source: InputEvent["source"] = "interactive") =>
      handler?.({ type: "input", text, source }, {} as ExtensionContext);

    expect(await input("Use $unknown")).toEqual({ action: "continue" });
    expect(await input("Use $review and $review-my")).toEqual({ action: "continue" });
    expect(await input("/model $review")).toEqual({ action: "continue" });
    expect(await input("Use $review", "extension")).toEqual({ action: "continue" });
  });
});

describe("inline skill autocomplete", () => {
  it("suggests loaded skills after a dollar sign and delegates unrelated text", async () => {
    const provider = createInlineSkillAutocompleteProvider(
      apiForCommands(),
      fallbackAutocomplete(),
    );
    await expect(
      provider.getSuggestions(["Use $rev"], 0, 8, { signal: new AbortController().signal }),
    ).resolves.toEqual({
      prefix: "$rev",
      items: [
        { value: "$review", label: "$review", description: "review changes" },
        { value: "$review-my", label: "$review-my", description: "review my changes" },
      ],
    });
    await expect(
      provider.getSuggestions(["/model $rev"], 0, 11, { signal: new AbortController().signal }),
    ).resolves.toEqual({ prefix: "#", items: [{ value: "#fallback", label: "#fallback" }] });
  });
});
