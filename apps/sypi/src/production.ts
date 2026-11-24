// Imported first by `main.ts`: React and its reconciler load their production builds (a development
// build checks every render and is several times slower) unless the environment already chose.
process.env["NODE_ENV"] ??= "production";
