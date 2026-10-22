import { prepareProfileEditor } from "./editor.tsx";

export async function prepareReactSurfaces(): Promise<void> {
  await prepareProfileEditor();
}
