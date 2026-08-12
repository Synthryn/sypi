import { getKeybindings } from "@synthryn/sypi-tui";
import {
  firstRunProviderAuthorizations,
  type FirstRunProvider,
  type FirstRunProviderModel,
} from "../../../core/first-run-provider-route.ts";
import type { SetupScene } from "./first-time-setup-constants.ts";

export interface FirstRunExtension {
  readonly name: string;
  readonly summary: string;
  readonly source: string;
  readonly requirements: readonly string[];
}

export type SearchScene = "providers" | "models" | "extensions";

export function searchableSetupScene(scene: SetupScene): SearchScene | undefined {
  if (scene === "providers" || scene === "models" || scene === "extensions") return scene;
  return undefined;
}

const SEARCH_INPUT = new RegExp(
  `^[^${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]+$`,
  "u",
);

export function matchesSearch(value: string, query: string): boolean {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term !== "");
  if (terms.length === 0) return true;
  const haystack = value.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function filterFirstRunProviders(
  providers: readonly FirstRunProvider[],
  query: string,
): FirstRunProvider[] {
  return providers.filter((provider) =>
    matchesSearch(
      [
        provider.id,
        provider.name,
        provider.authorization ?? "",
        firstRunProviderAuthorizations(provider).join(" "),
      ].join(" "),
      query,
    ),
  );
}

export function filterFirstRunModels(
  models: readonly FirstRunProviderModel[],
  query: string,
): FirstRunProviderModel[] {
  return models.filter((model) => matchesSearch(`${model.provider}/${model.model}`, query));
}

export function filterFirstRunExtensions(
  extensions: readonly FirstRunExtension[],
  query: string,
): FirstRunExtension[] {
  return extensions.filter((extension) =>
    matchesSearch(`${extension.name} ${extension.summary}`, query),
  );
}

export function firstRunExtensionLabel(extension: FirstRunExtension, selected: boolean): string {
  const marker = selected ? "[x]" : "[ ]";
  const requirements =
    extension.requirements.length === 0 ? "" : ` · requires ${extension.requirements.join(", ")}`;
  return `${marker} ${extension.name}${requirements}`;
}

export function firstRunExtensionRequirements(extension: FirstRunExtension): string {
  return extension.requirements.length === 0
    ? "no declared external requirements"
    : `requires ${extension.requirements.join(", ")}`;
}

export class FirstTimeSetupSearch {
  private providerQuery = "";
  private modelQuery = "";
  private extensionQuery = "";
  private activeScene: SearchScene | undefined;

  query(scene: SearchScene): string {
    switch (scene) {
      case "providers":
        return this.providerQuery;
      case "models":
        return this.modelQuery;
      case "extensions":
        return this.extensionQuery;
    }
  }

  isActive(scene: SearchScene): boolean {
    return this.activeScene === scene;
  }

  reset(scene: SearchScene): void {
    this.activeScene = undefined;
    this.setQueryValue(scene, "");
  }

  handleInput(
    keyData: string,
    cancel: boolean,
    scene: SearchScene | undefined,
    apply: (scene: SearchScene) => void,
    requestRender: () => void,
  ): boolean {
    if (scene === undefined) return false;
    if (this.activeScene === scene) {
      if (cancel) {
        this.activeScene = undefined;
        this.setQuery(scene, "", apply, requestRender);
        return true;
      }
      const keybindings = getKeybindings();
      if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
        this.activeScene = undefined;
        requestRender();
        return false;
      }
      if (keyData === "\b" || keyData === "\u007f") {
        this.setQuery(
          scene,
          Array.from(this.query(scene)).slice(0, -1).join(""),
          apply,
          requestRender,
        );
        return true;
      }
      if (SEARCH_INPUT.test(keyData)) {
        this.setQuery(scene, `${this.query(scene)}${keyData}`, apply, requestRender);
        return true;
      }
      return true;
    }
    if (keyData === "/") {
      this.activeScene = scene;
      requestRender();
      return true;
    }
    return false;
  }

  private setQuery(
    scene: SearchScene,
    query: string,
    apply: (scene: SearchScene) => void,
    requestRender: () => void,
  ): void {
    this.setQueryValue(scene, query);
    apply(scene);
    requestRender();
  }

  private setQueryValue(scene: SearchScene, query: string): void {
    switch (scene) {
      case "providers":
        this.providerQuery = query;
        break;
      case "models":
        this.modelQuery = query;
        break;
      case "extensions":
        this.extensionQuery = query;
        break;
    }
  }
}
