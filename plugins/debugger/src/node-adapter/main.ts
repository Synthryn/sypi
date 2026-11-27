import { serve } from "./serve.ts";

const end = serve(process.stdin, process.stdout, () => process.exit(0));
// The plugin ends its adapters with SIGTERM; the debugged program goes down with them.
process.on("SIGTERM", end);
process.on("SIGINT", end);
