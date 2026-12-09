import { isRecord } from "../../config/files.ts";

export interface LocalServer {
  readonly name: string;
  /** The full chat route to enter in the Custom endpoint sign-in. */
  readonly endpoint: string;
  readonly models: readonly string[];
}

/** The default loopback ports of the three common local servers, each with its model-list route. */
const PROBES = [
  { name: "Ollama", port: 11434, list: "/api/tags" },
  { name: "LM Studio", port: 1234, list: "/v1/models" },
  { name: "llama.cpp", port: 8080, list: "/v1/models" },
] as const;

/** Model names of an Ollama `/api/tags` body or an OpenAI `/v1/models` body; empty for anything else. */
export function parseModelList(body: unknown): string[] {
  if (!isRecord(body)) return [];
  const items = Array.isArray(body["models"]) ? body["models"] : body["data"];
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (!isRecord(item)) return [];
    const name = typeof item["id"] === "string" ? item["id"] : item["name"];
    return typeof name === "string" && name !== "" ? [name] : [];
  });
}

/** Probes 127.0.0.1 only, one request per default port; a server that does not answer is left out. */
export async function detectLocalServers(
  fetcher: typeof fetch = fetch,
  timeoutMs = 1_500,
): Promise<LocalServer[]> {
  const found = await Promise.all(
    PROBES.map(async (probe): Promise<LocalServer | undefined> => {
      try {
        const response = await fetcher(`http://127.0.0.1:${probe.port}${probe.list}`, {
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) return undefined;
        const models = parseModelList(await response.json());
        return {
          name: probe.name,
          endpoint: `http://127.0.0.1:${probe.port}/v1/chat/completions`,
          models,
        };
      } catch {
        return undefined;
      }
    }),
  );
  return found.filter((server): server is LocalServer => server !== undefined);
}

/** What the settings or models UI shows after a scan. */
export function describeLocalServers(servers: readonly LocalServer[]): string {
  if (servers.length === 0)
    return "No local model server found on 127.0.0.1 (Ollama 11434, LM Studio 1234, llama.cpp 8080).";
  return [
    ...servers.map(
      (s) =>
        `${s.name} at ${s.endpoint}: ${s.models.length === 0 ? "no models listed" : s.models.slice(0, 8).join(", ")}`,
    ),
    "Sign in with the Custom endpoint provider using that address, then bind a role to its model and list the role in modelRoles.localRoles.",
  ].join("\n");
}
