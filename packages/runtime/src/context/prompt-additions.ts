export const PERSONALITIES = ["default", "concise", "friendly", "direct"] as const;
export type Personality = (typeof PERSONALITIES)[number];

export const MAX_APPENDED_INSTRUCTIONS = 4_000;

const SENTENCES: Record<Personality, string> = {
  default: "",
  concise: "Keep replies short and to the point.",
  friendly: "Keep a warm, friendly tone.",
  direct: "Be direct: say what matters plainly, without preamble.",
};

let additions = { personality: "default" as Personality, append: "" };

/** The style sentence and the user's own text that follow the instructions of every request. Set once at start. */
export function configurePromptAdditions(input: {
  readonly personality?: Personality;
  readonly append?: string;
}): void {
  additions = { personality: input.personality ?? "default", append: input.append ?? "" };
}

/** `base` untouched, then the personality sentence, then the appended text; the base is never replaced or cut. */
export function withPromptAdditions(base: string): string {
  return [base, SENTENCES[additions.personality], additions.append]
    .filter((part) => part !== "")
    .join("\n\n");
}
