/**
 * Parses JSON that may have been cut off by the host's response cap. A complete document parses
 * normally. Otherwise containers are returned with everything that was fully read; a scalar or
 * key that was cut mid-way is dropped, never guessed.
 */
export function parseLenient(text: string): { value: unknown; complete: boolean } {
  try {
    return { value: JSON.parse(text), complete: true };
  } catch {
    // fall through to the prefix reader
  }
  const cut = new Error("cut");
  let at = 0;
  const skip = () => {
    while (at < text.length && " \n\r\t".includes(text.charAt(at))) at++;
  };
  const string = (): string => {
    const start = at++;
    while (at < text.length) {
      const char = text.charAt(at++);
      if (char === "\\") at++;
      else if (char === '"') return JSON.parse(text.slice(start, at)) as string;
    }
    throw cut;
  };
  const scalar = (): unknown => {
    const start = at;
    while (at < text.length && !",]} \n\r\t".includes(text.charAt(at))) at++;
    // A token that runs to the end may be a partial number.
    if (at >= text.length) throw cut;
    return JSON.parse(text.slice(start, at));
  };
  const value = (): unknown => {
    skip();
    if (at >= text.length) throw cut;
    const char = text.charAt(at);
    if (char === '"') return string();
    if (char === "{") return object();
    if (char === "[") return array();
    return scalar();
  };
  const object = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    at++;
    try {
      for (;;) {
        skip();
        if (text.charAt(at) === "}") break;
        if (text.charAt(at) === ",") {
          at++;
          continue;
        }
        if (text.charAt(at) !== '"') throw cut;
        const key = string();
        skip();
        if (text.charAt(at++) !== ":") throw cut;
        out[key] = value();
      }
      at++;
    } catch (error) {
      if (error !== cut) throw error;
    }
    return out;
  };
  const array = (): unknown[] => {
    const out: unknown[] = [];
    at++;
    try {
      for (;;) {
        skip();
        if (text.charAt(at) === "]") break;
        if (text.charAt(at) === ",") {
          at++;
          continue;
        }
        out.push(value());
      }
      at++;
    } catch (error) {
      if (error !== cut) throw error;
    }
    return out;
  };
  try {
    return { value: value(), complete: false };
  } catch (error) {
    if (error !== cut) throw error;
    return { value: undefined, complete: false };
  }
}
