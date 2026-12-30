import type {
  PluginManifest,
  PluginMachineUse,
} from "../../../protocol/src/schemas/plugin-manifest.ts";

const HEADINGS: Readonly<Record<keyof PluginMachineUse, string>> = {
  programs: "Starts programs",
  network: "Connects to hosts directly",
  listen: "Listens for connections",
  workspaceWrites: "Writes into the workspace itself",
  outsideWrites: "Writes outside the workspace",
  reads: "Reads from this computer",
  environment: "Takes environment variables",
};

/**
 * What the package says it does on this computer, in plain words, for the review before installing.
 * It is the author's statement, and only `plugins.sandbox` holds a package to it.
 */
export function machineUseLines(manifest: PluginManifest): readonly string[] {
  const use = manifest.machineUse ?? {};
  const declared = (Object.keys(HEADINGS) as (keyof PluginMachineUse)[]).flatMap((key) => {
    const values = use[key];
    return values?.length ? [`${HEADINGS[key]}: ${values.join(", ")}`] : [];
  });
  return [
    ...(declared.length === 0 ? ["Declares no direct use of this computer"] : declared),
    "This list is the author's statement; only plugins.sandbox holds a package to it, by kind of access",
    "A tool marked read-only can still ask before it runs",
  ];
}
