import type { Context, Engine } from "./engine.ts";
import { mysql } from "./mysql.ts";
import { postgres } from "./postgres.ts";
import { sqlite } from "./sqlite.ts";

/** The engine for a connection's kind. */
export function open(context: Context): Engine {
  switch (context.connection.kind) {
    case "sqlite":
      return sqlite(context);
    case "postgres":
      return postgres(context);
    case "mysql":
      return mysql(context);
  }
}
