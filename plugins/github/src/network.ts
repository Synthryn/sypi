import type { PluginHostEffectSpec, PluginHostMethodMap } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { GithubError, queryString, type HttpRequest, type HttpResponse } from "./http.ts";
import { record } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const USER_AGENT = "sypi-github";

/** Sends one request through a network destination the user created and consented to. */
export async function sendViaDestination(
  call: Request,
  instanceId: string,
  occurrenceId: string,
  config: Configuration,
  request: HttpRequest,
): Promise<HttpResponse> {
  const url = new URL(`${config.baseUrl}${request.path}${queryString(request.query)}`).href;
  const target =
    request.method === "GET"
      ? config.read
      : config.writes.find((entry) => new URL(entry.url).href === url);
  if (!target)
    throw new GithubError(
      `No POST destination is configured for ${url}. Create a POST destination for exactly this URL and list it under "writes" in the package settings.`,
    );
  const effect: PluginHostEffectSpec = {
    kind: "network.request",
    destinationId: target.destinationId,
    destinationRevision: target.destinationRevision,
    method: request.method,
    url,
    headers: {
      Accept: request.accept,
      "User-Agent": USER_AGENT,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(request.method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: request.body,
  };
  const admitted = await call("host.effect.admit", {
    instanceId,
    occurrenceId,
    remainingMs: 10000,
    effect,
  });
  const result = await call("host.effect.execute", {
    instanceId,
    occurrenceId,
    actionId: admitted.actionId,
    actionRevision: admitted.actionRevision,
    remainingMs: admitted.remainingMs,
  });
  const post = request.method === "POST";
  if (result.status !== "completed")
    throw new GithubError(
      `Network ${result.status}${result.status === "failed" && post ? "; the request may have been delivered, check GitHub before retrying" : ""}`,
      post && (result.status === "failed" || result.status === "unknown") ? "unknown" : "none",
    );
  const value = record(result.value);
  const status = value["statusCode"];
  if (typeof status !== "number")
    throw new GithubError("Invalid network response", post ? "unknown" : "none");
  return {
    status,
    body: typeof value["body"] === "string" ? value["body"] : "",
    truncated: value["truncated"] === true,
    ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
  };
}
