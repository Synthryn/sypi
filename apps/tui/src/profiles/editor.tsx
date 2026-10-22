import type * as Editor from "./editor-react.tsx";

export type {
  ProfileEditorIdentity,
  ProfileAppearancePreview,
  ProfileEditorPeer,
} from "./editor-react.tsx";

let implementation: typeof Editor | undefined;
let preparation: Promise<void> | undefined;

/** Full loads React only when the profile editor is first opened. */
export function prepareProfileEditor(): Promise<void> {
  return (preparation ??= import("./editor-react.tsx").then((module) => {
    implementation = module;
    return;
  }));
}

export function createProfileEditor(...args: Parameters<typeof Editor.createProfileEditor>) {
  if (!implementation) throw new Error("Await prepareProfileEditor() before opening profiles");
  return implementation.createProfileEditor(...args);
}
