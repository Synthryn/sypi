export interface ExtensionAction {
  readonly id: string;
  readonly label: string;
  readonly method: string;
  readonly description: string;
  readonly available: boolean;
  readonly reason: string;
  readonly [key: string]: unknown;
}

export interface ExtensionView {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly reason: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export interface ExtensionResource {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly kind: "commands" | "tools";
}

export interface ExtensionModule {
  readonly id: string;
  readonly extensionId: string;
  readonly extensionLabel: string;
  readonly title: string;
  readonly description: string;
  readonly kind: "core" | "extension";
  readonly status: "available" | "degraded" | "unavailable";
  readonly enabled: boolean;
  readonly available: boolean;
  readonly reason: string;
  readonly features: readonly string[];
  readonly actions: readonly ExtensionAction[];
  readonly views: readonly ExtensionView[];
  readonly resources: readonly ExtensionResource[];
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export interface ExtensionInvocation {
  readonly module: string;
  readonly action: string;
  readonly input?: unknown;
}

export interface ExtensionPreferences {
  readonly pinned?: ReadonlySet<string>;
  readonly order?: readonly string[];
}

export interface ExtensionViewsOptions {
  readonly mount: Element;
  readonly onAction?: (invocation: ExtensionInvocation) => void | Promise<unknown>;
  readonly storage?: Storage;
  readonly storageKey?: string;
}

export interface ExtensionViewsController {
  update(manifest: unknown): void;
  destroy(): void;
}

export function extensionInvocation(
  module: Pick<ExtensionModule, "extensionId" | "id">,
  action: ExtensionAction | undefined,
  input?: unknown,
): ExtensionInvocation | undefined;
export function normalizeExtensionModules(manifest: unknown): readonly ExtensionModule[];
export function orderExtensionModules<T extends { readonly id: string; readonly title: string }>(
  modules: readonly T[],
  preferences?: ExtensionPreferences,
): readonly T[];
export function createExtensionViews(options: ExtensionViewsOptions): ExtensionViewsController;
