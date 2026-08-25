import type { AuthContext, CredentialStore } from "@synthryn/sypi-ai";
import { ModelRegistry } from "../src/core/model-registry.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

const runtimes = new WeakMap<ModelRegistry, ModelRuntime>();

/** Prevent ambient provider credentials from changing source-mode test models. */
export const credentiallessAuthContext: AuthContext = {
  env: async () => undefined,
  fileExists: async () => false,
};

function wrap(runtime: ModelRuntime): ModelRegistry {
  const registry = new ModelRegistry(runtime);
  runtimes.set(registry, runtime);
  return registry;
}

export async function createModelRegistry(
  credentials: CredentialStore,
  modelsPath?: string,
  authContext?: AuthContext,
): Promise<ModelRegistry> {
  return wrap(
    await ModelRuntime.create({ credentials, modelsPath, allowModelNetwork: false, authContext }),
  );
}

export async function createInMemoryModelRegistry(
  credentials: CredentialStore,
  authContext?: AuthContext,
): Promise<ModelRegistry> {
  return wrap(
    await ModelRuntime.create({
      credentials,
      modelsPath: null,
      allowModelNetwork: false,
      authContext,
    }),
  );
}

export function getModelRuntime(modelRegistry: ModelRegistry): ModelRuntime {
  const runtime = runtimes.get(modelRegistry);
  if (!runtime) throw new Error("ModelRegistry was not created by the test helper");
  return runtime;
}
