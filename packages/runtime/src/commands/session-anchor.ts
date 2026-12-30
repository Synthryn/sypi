// POSIX reserves a live session leader's PID/PGID. Keep this anchor alive after the
// plugin exits; only the final group KILL releases it. Never signal after it exits.
export const SESSION_ANCHOR = `
const {spawn} = require("node:child_process");
process.on("SIGTERM", () => {});
// The runtime closing the channel means it died: take the whole group down with the anchor.
process.on("disconnect", () => {
  try { process.kill(-process.pid, "SIGKILL"); } catch {}
  process.exit(1);
});
process.once("message", message => {
  if (!message || message.type !== "sypi.anchor.bootstrap" ||
      !message.env || typeof message.env !== "object" || Array.isArray(message.env) ||
      !Object.values(message.env).every(value => typeof value === "string")) {
    process.exit(1);
  }
  const env = message.env;
  const child = spawn(process.argv[1], process.argv.slice(2), {
    stdio: [0, 1, 2, ...(message.fd3 ? ["pipe"] : [])], env,
    ...(message.quoted && {
      windowsVerbatimArguments: true, argv0: '"' + process.argv[1] + '"'
    })
  });
  if (message.fd3 && child.pid !== undefined) {
    child.stdio[3].on("error", () => {});
    child.stdio[3].end(Buffer.from(message.fd3, "base64"));
  }
  child.on("error", error => process.send({error: error.message}));
  child.on("exit", (code, signal) => process.send({code, signal}));
});
`;
