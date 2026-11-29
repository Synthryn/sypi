const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;

/**
 * The address a package may ask the person's browser to open: https, or http on loopback, with no
 * user name or password. Both the host (`url.open`) and the client (`client:open:` buttons) apply it.
 */
export function parseOpenableUrl(text: string): URL | undefined {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.test(url.hostname));
  return secure && !url.username && !url.password ? url : undefined;
}
