import {
  imageKey,
  userImages,
  type ImageDelivery,
  type PromptImage,
} from "../../sessions/image-parts.ts";

export const FILES_ENDPOINT = "https://api.anthropic.com/v1/files";
/** Beta that enables the Files API; a Messages request that references a file carries it too. */
export const FILES_BETA = "files-api-2025-04-14";
const FILE_ID = /^file_[A-Za-z0-9_-]{1,128}$/u;

/**
 * The Anthropic account behind a transport, as the runtime registers it. Only a transport with an
 * entry may upload: any other account's key must never be sent to Anthropic's file store. A run
 * wraps the account's transport afresh, so the wrapper is registered with the same scope.
 */
export const uploadScopes = new WeakMap<typeof fetch, string>();

/** Marks `wrapped` as `account`'s transport too, so a per-run wrapper keeps the account's uploads. */
export function sharingUploadScope(account: typeof fetch, wrapped: typeof fetch): typeof fetch {
  const scope = uploadScopes.get(account);
  if (scope !== undefined) uploadScopes.set(wrapped, scope);
  return wrapped;
}

/** File ids by image content, per account scope; an id is never offered to another account. */
const held = new Map<string, Map<string, string>>();

/** Uploads `image` to the provider's file store; `undefined` when it is refused or unreachable. */
async function upload(
  image: PromptImage,
  fetcher: typeof fetch,
  apiKey: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  try {
    const form = new FormData();
    form.set(
      "file",
      new Blob([Buffer.from(image.data, "base64")], { type: image.mimeType }),
      image.name,
    );
    const response = await fetcher(FILES_ENDPOINT, {
      method: "POST",
      headers: {
        "anthropic-version": "2023-06-01",
        "anthropic-beta": FILES_BETA,
        "x-api-key": apiKey,
      },
      body: form,
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const id: unknown = ((await response.json()) as { id?: unknown }).id;
    return typeof id === "string" && FILE_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How the images in `texts` reach the model under the profile's `imageInput`. Provider files are an
 * Anthropic account feature: any other request keeps its images inline, and so does an image whose
 * upload fails, so a refused upload never loses the picture.
 */
export async function imageDelivery(
  mode: "inline" | "provider-files" | "withhold",
  texts: readonly string[],
  request: {
    readonly provider: string;
    readonly fetcher: typeof fetch | undefined;
    readonly apiKey: string;
    readonly signal: AbortSignal | undefined;
  },
): Promise<ImageDelivery | undefined> {
  if (mode === "withhold") return { withhold: true };
  const { fetcher } = request;
  if (mode === "inline" || request.provider !== "messages" || fetcher === undefined)
    return undefined;
  const scope = uploadScopes.get(fetcher);
  if (scope === undefined) return undefined;
  const files = held.get(scope) ?? new Map<string, string>();
  held.set(scope, files);
  for (const text of texts) {
    for (const image of userImages(text)?.images ?? []) {
      const key = imageKey(image);
      if (files.has(key)) continue;
      const id = await upload(image, fetcher, request.apiKey, request.signal);
      if (id !== undefined) files.set(key, id);
    }
  }
  return { withhold: false, files };
}

/** Whether a serialized Messages body references an uploaded file and so needs the Files beta. */
export const referencesFile = (body: string): boolean => body.includes('"type":"file","file_id"');
