/** An object that always speaks for whatever `get` returns now; `own` replaces named members. */
export function follow<T extends object>(get: () => T, own: Partial<T> = {}): T {
  return new Proxy({} as T, {
    get(_target, key) {
      if (Object.hasOwn(own, key)) return Reflect.get(own, key);
      const current = get();
      const value: unknown = Reflect.get(current, key);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}

/** Who listens for one kind of news, and how they are told. */
export function listeners<A extends unknown[]>(): {
  readonly fire: (...args: A) => void;
  readonly on: (listener: (...args: A) => void) => () => void;
} {
  const all = new Set<(...args: A) => void>();
  return {
    fire: (...args) => {
      for (const listener of all) listener(...args);
    },
    on: (listener) => {
      all.add(listener);
      return () => void all.delete(listener);
    },
  };
}
