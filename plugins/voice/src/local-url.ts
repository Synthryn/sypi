const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/u;

/**
 * A local speech server's address, or the sentence that refuses it. Only this machine is allowed
 * (`localhost`, `127.x.x.x`, `[::1]`), so no audio or text ever leaves the device through it.
 */
export function localEngineUrl(
  value: string,
): { readonly url: URL } | { readonly problem: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return {
      problem: `${value} is not a web address (use something like http://127.0.0.1:8080/v1).`,
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { problem: `${value} must start with http:// or https://.` };
  if (url.username !== "" || url.password !== "")
    return { problem: "A speech server address must not carry a user name or password." };
  if (!LOOPBACK.test(url.hostname))
    return {
      problem: `${url.hostname} is not on this machine. Voice conversation only talks to localhost, 127.x.x.x or [::1]; nothing is sent off the device.`,
    };
  return { url };
}

/** `base` with `path` added, keeping whatever path the server address already has. */
export const endpoint = (base: URL, path: string): URL =>
  new URL(`${base.origin}${base.pathname.replace(/\/+$/u, "")}/${path}`);
