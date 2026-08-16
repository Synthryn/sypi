/** Memory profile field declaration kept separate from the main registry. */
import { Type } from "typebox";

const optBool = (description: string) => Type.Optional(Type.Boolean({ description }));
const optNum = (description: string) => Type.Optional(Type.Number({ description }));
const optStr = (description: string) => Type.Optional(Type.String({ description }));

export const PROFILE_MEMORY_FIELD = Type.Optional(
  Type.Object(
    {
      aggressiveness: Type.Optional(
        Type.Union(
          [Type.Literal("low"), Type.Literal("default"), Type.Literal("high"), Type.Literal("max")],
          {
            description:
              "memory policy: low, default, high, or max; explicit memory switches override the selected level",
          },
        ),
      ),
      reSearch: optBool("re-run memory search after a compaction"),
      autoCapture: optBool("grow the store from transcript facts"),
      dream: optBool("gated consolidation pass over the store"),
      localEmbedder: Type.Optional(
        Type.Union(
          [
            Type.Boolean(),
            Type.Object({
              module: optStr("module id of the embedder to import"),
              footprintMb: optNum("resident footprint to budget for, in MiB"),
            }),
          ],
          {
            description:
              "offline local embedder: true for the defaults, or the module and footprint to use; absent or too large for free memory falls back to fastembed",
          },
        ),
      ),
    },
    { description: "memory tunables (sypi-memory)" },
  ),
);
