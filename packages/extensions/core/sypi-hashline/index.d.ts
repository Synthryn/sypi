export interface HashlineExtensionAPI {
  registerTool(definition: unknown): void;
}

/** Register host-owned content-hash edits without receiving write authority. */
export default function hashlineExtension(api: HashlineExtensionAPI): void;
