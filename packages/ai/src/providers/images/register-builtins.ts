import type { generateImages as generateImagesOpenRouterFunction } from "../../api/openrouter-images.ts";
import { registerImagesApiProvider } from "../../images-api-registry.ts";
import type {
  AssistantImages,
  ImagesContext,
  ImagesFunction,
  ImagesModel,
  ImagesOptions,
} from "../../types.ts";

interface OpenRouterImagesProviderModule {
  generateImages: typeof generateImagesOpenRouterFunction;
}

let openRouterImagesProviderModulePromise: Promise<OpenRouterImagesProviderModule> | undefined;

/** Both a failed module load and a failed generation land here. */
function createImagesErrorResult(
  model: ImagesModel<"openrouter-images">,
  error: unknown,
): AssistantImages {
  return {
    api: model.api,
    provider: model.provider,
    model: model.id,
    output: [],
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
}

function loadOpenRouterImagesProviderModule(): Promise<OpenRouterImagesProviderModule> {
  openRouterImagesProviderModulePromise ||= import("../../api/openrouter-images.ts").then(
    (module) => module as OpenRouterImagesProviderModule,
  );
  return openRouterImagesProviderModulePromise;
}

export const generateImagesOpenRouter: ImagesFunction<"openrouter-images", ImagesOptions> = async (
  model: ImagesModel<"openrouter-images">,
  context: ImagesContext,
  options?: ImagesOptions,
) => {
  try {
    const module = await loadOpenRouterImagesProviderModule();
    return await module.generateImages(model, context, options);
  } catch (error) {
    return createImagesErrorResult(model, error);
  }
};

export function registerBuiltInImagesApiProviders(): void {
  registerImagesApiProvider({
    api: "openrouter-images",
    generateImages: generateImagesOpenRouter,
  });
}

registerBuiltInImagesApiProviders();
