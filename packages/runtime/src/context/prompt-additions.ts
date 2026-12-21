export const PERSONALITIES = ["default", "concise", "friendly", "direct", "custom"] as const;
export type Personality = (typeof PERSONALITIES)[number];

export const MAX_APPENDED_INSTRUCTIONS = 4_000;

const SENTENCES: Record<Personality, string> = {
  default: "",
  concise: "Keep replies short and to the point.",
  friendly: "Keep a warm, friendly tone.",
  direct: "Be direct: say what matters plainly, without preamble.",
  custom: "",
};

const SVG_INVITATION =
  "To show a diagram or chart, you may reply with a fenced ```svg block holding one self-contained <svg> (no scripts, links or external files); it is drawn as a picture for the user.";

let additions = { personality: "default" as Personality, custom: "", append: "", svg: false };

/** The style sentence and the user's own text that follow the instructions of every request. Set once at start. */
export function configurePromptAdditions(input: {
  readonly personality?: Personality;
  /** The style text `custom` personality adds, in the user's words. */
  readonly personalityText?: string;
  readonly append?: string;
  readonly inviteSvg?: boolean;
}): void {
  additions = {
    personality: input.personality ?? "default",
    custom: input.personalityText ?? "",
    append: input.append ?? "",
    svg: input.inviteSvg ?? false,
  };
}

/** `base` untouched, then the personality sentence, then the appended text; the base is never replaced or cut. */
export function withPromptAdditions(base: string): string {
  return [
    base,
    additions.personality === "custom" ? additions.custom : SENTENCES[additions.personality],
    additions.svg ? SVG_INVITATION : "",
    additions.append,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
