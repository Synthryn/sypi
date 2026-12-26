import { isIP } from "node:net";
import { gzipSync } from "node:zlib";
import type { PluginHostEffectSpec } from "../../../../protocol/src/plugin-host-contract.ts";
import { checkedNetworkAddress } from "../../network-address.ts";
import { EffectRefusal } from "../effects.ts";

/**
 * The host's own destination for reading public web pages: https GET, no credentials, consent per
 * exact origin. The `:` keeps it apart from every destination a person can create.
 */
export const PUBLIC_WEB_DESTINATION = "host:public-web";
export const PUBLIC_WEB_REVISION = "1";
/**
 * Most of one public page the host downloads. The model reads it in pages of at most 32 KiB, so
 * this bounds a whole document at about 64k tokens, a third of a 200k context.
 */
export const PUBLIC_WEB_BYTES = 256 * 1024;

type NetworkEffect = Extract<PluginHostEffectSpec, { kind: "network.request" }>;

/**
 * The address a public-web request would be sent to, or a refusal. Consent and transport both use
 * it, so what a person is asked about is what is sent.
 */
export function publicWebUrl(effect: NetworkEffect): URL {
  let url: URL;
  try {
    url = new URL(effect.url ?? "");
  } catch {
    throw new EffectRefusal("not-authorized");
  }
  if (
    effect.destinationRevision !== PUBLIC_WEB_REVISION ||
    effect.method !== "GET" ||
    effect.body !== "" ||
    effect.bodyFile !== undefined ||
    effect.saveTo !== undefined ||
    Object.keys(effect.headers).some((name) => name.toLowerCase() !== "accept") ||
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    Buffer.byteLength(url.href) > 4096
  )
    throw new EffectRefusal("not-authorized");
  // A literal non-public address is refused before anyone is asked about it.
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const family = isIP(host);
  if (family)
    try {
      checkedNetworkAddress([{ address: host, family }], {
        allowPrivateAddresses: false,
        loopbackOnly: false,
        loopbackDevelopment: false,
      });
    } catch {
      throw new EffectRefusal("not-authorized");
    }
  return url;
}

/** A page too large for one host frame crosses it gzipped; `limit` is the frame's room for it. */
export function packedBody(
  body: string,
  limit: number,
): { body: string; bodyEncoding: "gzip-base64"; cut: boolean } {
  let text = body;
  for (;;) {
    const packed = gzipSync(text).toString("base64");
    if (packed.length <= limit)
      return { body: packed, bodyEncoding: "gzip-base64", cut: text !== body };
    text = text.slice(0, Math.floor((text.length * limit * 0.95) / packed.length));
    // Never end on half of a surrogate pair.
    if (/[\ud800-\udbff]$/u.test(text)) text = text.slice(0, -1);
  }
}
