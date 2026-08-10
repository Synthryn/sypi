export interface ExtensionAction {
  readonly id: string;
  readonly available?: boolean;
}

export interface ExtensionModule {
  readonly id: string;
  readonly title: string;
  readonly action?: ExtensionAction;
  readonly data: { readonly items?: readonly { readonly label?: string }[] };
}

export function extensionInvocation(
  module: ExtensionModule,
  action: ExtensionAction | undefined,
  input: unknown,
): { readonly module: string; readonly action: string; readonly input: unknown };
export function normalizeExtensionModules(manifest: unknown): readonly ExtensionModule[];
export function orderExtensionModules<T extends { readonly id: string }>(
  modules: readonly T[],
  preferences: { readonly pinned?: ReadonlySet<string>; readonly order?: readonly string[] },
): readonly T[];
export function createExtensionViews(options: Record<string, unknown>): unknown;
