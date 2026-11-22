import type { SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("onboarding", "Interface", "Onboarding profile steps", {
  starterTitle: ["Starter title", "Choose a starter", "Heading of the starter step."],
  starterBody: [
    "Starter text",
    "A starter profile asks for a small set of permissions. Nothing is granted until you confirm it on the next steps.",
    "Body of the starter step.",
  ],
  starterNoneLabel: ["No starter label", "No starter", "Name of the choice that starts blank."],
  starterNoneSummary: [
    "No starter text",
    "Keep the profile you have; permissions are asked for as they come up.",
    "Summary of the blank choice.",
  ],
  starterGeneralLabel: ["General starter label", "General", "Name of the General starter."],
  starterGeneralSummary: [
    "General starter text",
    "Everyday work: read and edit files in the workspace, run common commands.",
    "Summary of the General starter.",
  ],
  starterReviewLabel: ["Review starter label", "Review", "Name of the Review starter."],
  starterReviewSummary: [
    "Review starter text",
    "Reading only: look through the workspace without changing it.",
    "Summary of the Review starter.",
  ],
  starterPlanningLabel: ["Planning starter label", "Planning", "Name of the Planning starter."],
  starterPlanningSummary: [
    "Planning starter text",
    "Read the workspace and write plans and notes.",
    "Summary of the Planning starter.",
  ],
  starterName: [
    "Starter profile name",
    "{starter}",
    "Name of the profile a starter creates; {starter} is the starter's name.",
  ],
  starterCreated: [
    "Starter created text",
    "Created {name}",
    "Shown after a starter made its profile; {name} is it.",
  ],
  grantsTitle: ["Grants title", "Permissions", "Heading of the grants step."],
  grantsBody: [
    "Grants text",
    "What the agent may do without asking, before you use it.",
    "Body of the grants step.",
  ],
  grantsStarter: [
    "Starter line",
    "Starter {starter}",
    "Names the starter being offered; {starter} is its name.",
  ],
  grantsRequested: ["Requested heading", "Requested", "Heading over what the starter would grant."],
  grantsRisk: [
    "Risk line",
    "Risk: {risk}",
    "The runtime's risk text for the starter; {risk} is it.",
  ],
  grantsNone: [
    "No effective grants text",
    "Effective local grants: none until you confirm.",
    "Says nothing is granted yet.",
  ],
  grantsEffective: ["Effective heading", "Effective grants", "Heading over the grants in effect."],
  grantsNoStarter: [
    "No starter offered text",
    "No starter grants requested. Review permissions later in Profiles.",
    "Shown when no starter was chosen.",
  ],
  grantsConfirm: [
    "Confirm starter button",
    "Confirm starter grants (c)",
    "Grants what the starter lists.",
  ],
  grantsConfirmed: [
    "Starter confirmed text",
    "Starter grants confirmed. Review or revoke them in Profiles.",
    "Shown after confirming a starter.",
  ],
  importTitle: ["Import title", "Bring your settings", "Heading of the import step."],
  importBody: [
    "Import text",
    "Optional: name an instruction file, MCP settings file or skills folder. You see what it would create before anything is written; MCP servers arrive disabled.",
    "Body of the import step.",
  ],
  importPlaceholder: [
    "Import path hint",
    "path of the file or folder",
    "Hint in the field that names what to import.",
  ],
  importPreview: ["Preview button", "Preview import", "Reads the file without creating anything."],
  importConfirm: [
    "Import confirm button",
    "Confirm import",
    "Creates the profile the preview describes.",
  ],
  importCancel: ["Import cancel button", "Cancel import", "Drops the preview."],
  importNothing: ["Preview note", "Nothing committed", "Says the preview created nothing."],
  importTaken: ["Taken heading", "Taken", "Heading over what the import takes."],
  importLeft: ["Left out heading", "Not imported", "Heading over what the import leaves out."],
  importSecrets: [
    "Credentials heading",
    "Credentials (never imported)",
    "Heading over credentials the file mentions.",
  ],
  importServers: [
    "Servers heading",
    "MCP servers (added disabled)",
    "Heading over the servers the import adds.",
  ],
  importDone: [
    "Imported text",
    "Imported {name}; its MCP servers stay disabled until you enable them.",
    "Shown after an import; {name} is the profile.",
  ],
  importCancelled: ["Import cancelled text", "Import cancelled", "Shown after dropping a preview."],
  importName: ["Imported profile name", "Imported", "Name of the profile an import creates."],
});

export const ONBOARDING_PROFILE_SETTINGS = labels.list;
export type OnboardingProfileText = ReturnType<typeof labels.read>;
export const onboardingProfileText = (
  get: <T>(definition: SettingDefinition<T>) => T,
): OnboardingProfileText => labels.read(get);
