/** Less-common profile field declarations kept separate from the main registry. */
import { Type } from "typebox";

const optBool = (description: string) => Type.Optional(Type.Boolean({ description }));
const optNum = (description: string) => Type.Optional(Type.Number({ description }));

export const PROFILE_TAIL_FIELDS = {
  digest: Type.Optional(
    Type.Object(
      {
        gitTimeoutMs: optNum("ceiling on one git query in ms (default 2000)"),
        maxShown: optNum("commits the recap lists before folding the rest (default 10)"),
        subjectMax: optNum("characters of a commit subject shown before truncation (default 72)"),
      },
      { description: "since-last-session commit recap (sypi-digest)" },
    ),
  ),
  goal: Type.Optional(
    Type.Object(
      {
        maxContinuations: optNum(
          "continuations before a never-cleared goal stops re-engaging (default 50)",
        ),
        maxOutputTokens: optNum(
          "output tokens since goal-write before re-engagement stops (default 400000)",
        ),
      },
      { description: "goal continuation backstops (sypi-goal)" },
    ),
  ),
  astEdit: Type.Optional(
    Type.Object(
      { sgTimeoutMs: optNum("ceiling in ms on one ast-grep run (default 120000)") },
      { description: "structural search and rewrite (sypi-ast-edit)" },
    ),
  ),
  view: Type.Optional(
    Type.Object(
      { maxMdFiles: optNum("markdown files the /md picker lists at most (default 500)") },
      { description: "inline markdown rendering (sypi-view)" },
    ),
  ),
  promptGuidelines: Type.Optional(
    Type.Array(
      Type.Object(
        {
          text: Type.String({
            minLength: 1,
            description: "guideline text injected into the prompt",
          }),
          enabled: Type.Optional(
            Type.Boolean({ description: "include this guideline (default true)" }),
          ),
        },
        { description: "one custom prompt guideline" },
      ),
      {
        description:
          "custom prompt guidelines; when present (even empty) they replace the built-in set; absent = the built-in guidelines",
      },
    ),
  ),
  promptDocs: optBool("point the model at the bundled documentation (default off)"),
} as const;
