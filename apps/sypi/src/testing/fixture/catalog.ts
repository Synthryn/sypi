import type {
  ExtensionBundle,
  ExtensionDetails,
  ExtensionOffer,
} from "../../runtime/extensions.ts";
import type { FixtureScript } from "./runtime.ts";

const IDS = ["notes", "browser", "search"] as const;

/** A package that asks for one capability, so its review has something to list. */
const details = (id: string): ExtensionDetails => ({
  id,
  name: `${id[0]?.toUpperCase() ?? ""}${id.slice(1)} tools`,
  version: "1.0.0",
  description: `${id} things`,
  permissions: { mode: "required", capabilities: [`${id}.use`] },
  program: undefined,
  files: ["plugin-manifest.json"],
  commands: [{ name: id, description: `Run ${id}` }],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
});

const offers: readonly ExtensionOffer[] = IDS.map((id) => ({
  id,
  version: "1.0.0",
  description: `${id} things`,
}));

const bundles: readonly ExtensionBundle[] = [
  {
    id: "coding",
    title: "Coding",
    icon: "code",
    description: "Everyday software work",
    plugins: ["notes", "search"],
  },
  {
    id: "web",
    title: "Web",
    icon: "web",
    description: "Search and fetch",
    plugins: ["browser", "search"],
  },
];

/** A catalog of three packages and two bundles, so the extension manager has offers and a Bundles tab. */
export const catalog: FixtureScript = {
  catalog: {
    packages: Object.fromEntries(IDS.map((id) => [`catalog:${id}`, details(id)])),
    offers,
    bundles,
  },
  async run(turn) {
    turn.begin("What can I add?");
    await turn.say("assistant-1", "assistant", "Open the extension manager to review packages.");
  },
};
