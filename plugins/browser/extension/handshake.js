/**
 * The extension's half of the mutual proof. Neither side sends the pairing token: each shows that it
 * holds `sha256(token)` by signing both sides' fresh nonces, so a program that merely took the relay's
 * port learns nothing and is obeyed in nothing. The relay's half is in `src/relay.ts`.
 */
export const PROTOCOL = "sypi-relay.v2";

const HEX32 = /^[0-9a-f]{64}$/;
const utf8 = new TextEncoder();
const hex = (bytes) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Send `hello` first; `answer(challenge)` resolves the reply, or `undefined` when the peer failed. */
export async function handshake(token) {
  const key = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest("SHA-256", utf8.encode(token)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const a = hex(crypto.getRandomValues(new Uint8Array(32)));
  let used = false;
  return {
    hello: { a },
    async answer(challenge) {
      const { b, proof } = challenge ?? {};
      if (used || !HEX32.test(b) || !HEX32.test(proof)) return undefined;
      used = true;
      const line = (role) => utf8.encode(`${PROTOCOL}|${role}|${a}|${b}`);
      const signature = Uint8Array.from(proof.match(/../g), (byte) => parseInt(byte, 16));
      if (!(await crypto.subtle.verify("HMAC", key, signature, line("relay")))) return undefined;
      return { proof: hex(await crypto.subtle.sign("HMAC", key, line("extension"))) };
    },
  };
}
