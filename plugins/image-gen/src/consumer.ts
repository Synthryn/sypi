import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginHostEffectSpec, PluginHostJson, PluginHostMethodMap } from "sypi/sdk/host";
import { configuration, SIZE, type Configuration, type Destination } from "./config.ts";
import { ensureFolder, mimeOf, saveNew, sniff, stemOf } from "./images.ts";
import { writeMultipart } from "./multipart.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
// The host validates these declarations against the reviewed manifest before registration.
export const declarations = manifest.tools;
export { configuration };

/** A failure that says whether the image request may already have reached the server. */
export class ImageError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "known" | "unknown",
  ) {
    super(message);
  }
}

type Args = { readonly [key: string]: PluginHostJson };
const KEYS = ["prompt", "size", "count", "reference"];
/** The reference picture is sent from disk; this bounds what the plugin reads to check it. */
const REFERENCE_BYTES = 16 * 1024 * 1024;
const NETWORK_MS = 120_000;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const HINT: Readonly<Record<number, string>> = {
  400: "the server rejected the request (check the model, size and responseFormat settings)",
  401: "the server refused the token; store a valid one for the destination's credential reference",
  403: "the token is not allowed to generate images",
  404: "the endpoint was not found; check the destination URL",
  429: "the server is rate limiting or out of quota",
};

function withheld(reason: string): string {
  if (reason === "response-body-limit")
    return "The image response is larger than the destination's maxFileBytes; raise it (at most 64 MiB)";
  if (reason === "credential-bearing response withheld")
    return "The host withholds credentialed responses; set returnCredentialedResponseBody: true on the destination";
  return `The host withheld the response (${reason})`;
}

export class ImageConsumer {
  constructor(
    readonly instanceId: string,
    private readonly request: Request,
    private readonly workspace: string | undefined,
  ) {}

  async invoke(
    occurrenceId: string,
    tool: string,
    input: PluginHostJson,
    config: Configuration,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    if (tool !== "image.generate") throw new ImageError("Unknown tool", "none");
    if (!this.workspace) throw new ImageError("Workspace unavailable", "none");
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new ImageError("Invalid input", "none");
    const args = input as Args;
    if (Object.keys(args).some((key) => !KEYS.includes(key)))
      throw new ImageError("Invalid input", "none");
    const prompt = args["prompt"];
    if (typeof prompt !== "string" || prompt.trim().length < 1 || prompt.length > 4000)
      throw new ImageError("Invalid prompt", "none");
    const size = args["size"] ?? config.size;
    if (typeof size !== "string" || !SIZE.test(size)) throw new ImageError("Invalid size", "none");
    const count = args["count"] ?? 1;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || count > 4)
      throw new ImageError("count must be 1 to 4", "none");
    const reference = args["reference"];
    if (reference !== undefined && (typeof reference !== "string" || reference.length > 1024))
      throw new ImageError("Invalid reference", "none");
    const destination = reference === undefined ? config.generations : config.edits;
    if (!destination)
      throw new ImageError(
        'A reference image needs an "edits" destination in the package settings',
        "none",
      );

    const directory = ensureFolder(this.workspace, config.folder);
    const spool = join(directory, `.image-gen-${randomUUID()}`);
    const upload = `${spool}.upload`;
    const response = `${spool}.response`;
    try {
      const effect = this.effect(config, destination, {
        prompt,
        size,
        count,
        reference,
        upload,
        response,
      });
      const bytes = await this.send(occurrenceId, effect, response, remainingMs);
      const stem = `${stemOf(prompt)}-${new Date().toISOString().replace(/\D/gu, "").slice(0, 14)}`;
      const paths = this.decode(bytes, directory, stem, count);
      return { paths, size, model: config.model };
    } catch (error) {
      // The server answered but made nothing: tell the model why instead of failing the run.
      if (error instanceof ImageError && error.effects === "known")
        return { paths: [], size, model: config.model, error: error.message.slice(0, 600) };
      throw error;
    } finally {
      rmSync(upload, { force: true });
      rmSync(response, { force: true });
    }
  }

  private effect(
    config: Configuration,
    destination: Destination,
    call: {
      prompt: string;
      size: string;
      count: number;
      reference: string | undefined;
      upload: string;
      response: string;
    },
  ): PluginHostEffectSpec {
    const base = {
      kind: "network.request" as const,
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      method: "POST" as const,
      saveTo: call.response,
    };
    const fields = {
      model: config.model,
      prompt: call.prompt,
      n: String(call.count),
      size: call.size,
      ...(config.responseFormat === "b64_json" ? { response_format: "b64_json" } : {}),
    };
    if (call.reference === undefined)
      return {
        ...base,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...fields, n: call.count }),
      };
    const file = this.referenceFile(call.reference);
    const { contentType } = writeMultipart(call.upload, fields, file);
    return {
      ...base,
      headers: { "Content-Type": contentType, Accept: "application/json" },
      body: "",
      bodyFile: call.upload,
    };
  }

  /** A picture inside the workspace, checked here so a refusal costs no request. */
  private referenceFile(path: string) {
    const root = realpathSync(this.workspace ?? ".");
    let real: string;
    try {
      real = realpathSync(resolve(root, path));
    } catch {
      throw new ImageError(`Reference image not found: ${path}`, "none");
    }
    const inside = relative(root, real);
    if (isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`))
      throw new ImageError("The reference image must be inside the workspace", "none");
    const stat = lstatSync(real);
    if (!stat.isFile() || stat.size > REFERENCE_BYTES)
      throw new ImageError("The reference image must be a file of at most 16 MiB", "none");
    const bytes = readFileSync(real);
    const format = sniff(bytes);
    if (!format) throw new ImageError("The reference image must be a PNG, JPEG or WebP", "none");
    return { name: "image", filename: basename(real), type: mimeOf(format), bytes };
  }

  /** One POST through the host; the response body lands in `response` and never travels in a frame. */
  private async send(
    occurrenceId: string,
    effect: PluginHostEffectSpec,
    response: string,
    remainingMs: number,
  ): Promise<Buffer> {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instanceId,
      occurrenceId,
      remainingMs: Math.max(1000, Math.min(NETWORK_MS, remainingMs - 5000)),
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new ImageError(`Image request ${result.status}; not retried`, result.effects);
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number") throw new ImageError("Invalid network response", "known");
    if (typeof value["bodyWithheld"] === "string")
      throw new ImageError(withheld(value["bodyWithheld"]), "known");
    if (status < 200 || status >= 300) {
      const body = typeof value["body"] === "string" ? value["body"] : "";
      throw new ImageError(
        `Image server answered HTTP ${status}: ${HINT[status] ?? serverMessage(body)}`,
        "known",
      );
    }
    if (typeof value["savedBytes"] !== "number")
      throw new ImageError("The image server sent no body", "known");
    return readFileSync(response);
  }

  private decode(body: Buffer, directory: string, stem: string, count: number): string[] {
    let data: unknown;
    try {
      data = record(JSON.parse(body.toString("utf8")))["data"];
    } catch {
      throw new ImageError("The image server did not answer with JSON", "known");
    }
    if (!Array.isArray(data) || data.length === 0)
      throw new ImageError("The image server returned no images", "known");
    const paths: string[] = [];
    for (const item of data.slice(0, count)) {
      const encoded = record(item)["b64_json"];
      if (typeof encoded !== "string")
        throw new ImageError(
          'The server returned a URL instead of image data; set responseFormat to "b64_json" or use a server that supports it',
          "known",
        );
      const bytes = Buffer.from(encoded, "base64");
      const format = sniff(bytes);
      if (!format) throw new ImageError("The server returned data that is not an image", "known");
      paths.push(saveNew(directory, stem, format === "jpeg" ? "jpg" : format, bytes));
    }
    return paths;
  }
}

/** The server's own error text, bounded, for a status without a stock hint. */
function serverMessage(body: string): string {
  try {
    const message = record(record(JSON.parse(body))["error"])["message"];
    if (typeof message === "string") return message.slice(0, 300);
  } catch {
    // A non-JSON body is shown as text below.
  }
  return body.slice(0, 300) || "no details";
}
