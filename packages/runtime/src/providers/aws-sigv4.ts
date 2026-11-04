import { createHash, createHmac } from "node:crypto";

export interface AwsKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}

export interface AwsSignInput {
  readonly method: string;
  readonly url: URL;
  /** Mutated: signing adds x-amz-date, x-amz-security-token and authorization. */
  readonly headers: Headers;
  readonly body: string | Uint8Array;
  readonly region: string;
  readonly service: string;
  readonly keys: AwsKeys;
  readonly now: Date;
  /** Bedrock accepts, and signs, x-amz-content-sha256; the AWS test-suite vectors omit it. */
  readonly contentSha256Header?: boolean;
}

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) =>
  createHmac("sha256", key).update(value).digest();
const rfc3986 = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** AWS Signature Version 4 for a single-chunk request; returns the authorization header value. */
export function signAwsRequest(input: AwsSignInput): string {
  const stamp = input.now.toISOString().replace(/[-:]|\.\d{3}/gu, "");
  const date = stamp.slice(0, 8);
  const payloadHash = sha256(input.body);
  const headers = input.headers;
  headers.delete("authorization");
  headers.set("x-amz-date", stamp);
  if (input.keys.sessionToken !== undefined)
    headers.set("x-amz-security-token", input.keys.sessionToken);
  if (input.contentSha256Header !== false) headers.set("x-amz-content-sha256", payloadHash);
  const signed = new Map<string, string>([["host", input.url.host]]);
  for (const [name, value] of headers)
    if (name !== "host" && name !== "authorization")
      signed.set(name.toLowerCase(), value.trim().replace(/\s+/gu, " "));
  const names = [...signed.keys()].toSorted();
  // Non-S3 services double-encode: the path as sent is encoded once more per segment.
  const path = input.url.pathname
    .split("/")
    .map((segment) => rfc3986(segment))
    .join("/");
  const query = [...input.url.searchParams]
    .map(([key, value]) => [rfc3986(key), rfc3986(value)] as const)
    .toSorted((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const canonical = [
    input.method.toUpperCase(),
    path,
    query,
    names.map((name) => `${name}:${signed.get(name)}\n`).join(""),
    names.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${date}/${input.region}/${input.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.keys.secretAccessKey}`, date), input.region), input.service),
    "aws4_request",
  );
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${input.keys.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
  headers.set("authorization", authorization);
  return authorization;
}
