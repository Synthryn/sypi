/** A fake dev server: `listen=<port>` after `start-delay` ms; `crash` prints an error and exits; `quiet` prints no address. */
export const SERVER = `
import http from "node:http";
const arg = (name) => process.argv.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
if (process.argv.includes("crash")) {
  console.error("Error: Cannot find module 'vite'");
  process.exit(1);
}
const port = Number(arg("listen") ?? process.argv[process.argv.indexOf("--port") + 1]);
console.log("starting dev server");
setTimeout(() => {
  http.createServer((_, res) => res.end("<h1>hello</h1>")).listen(port, () => {
    if (!process.argv.includes("quiet")) console.log("  Local:   http://localhost:" + port + "/");
    console.error("warning: an Error went to stderr");
  });
}, Number(arg("start-delay") ?? 0));
setInterval(() => {}, 1000);
`;

/** A fake browser: records its arguments, writes a PNG of the window size to --screenshot, or fails if told to. */
export const ENGINE = (log: string, bytes: number) => `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (fs.existsSync(${JSON.stringify(log + ".fail")})) { console.error("boom: no display"); process.exit(3); }
const [w, h] = flag("--window-size").split(",").map(Number);
const head = Buffer.alloc(24);
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
head.writeUInt32BE(13, 8);
head.write("IHDR", 12, "latin1");
head.writeUInt32BE(w, 16);
head.writeUInt32BE(h, 20);
fs.writeFileSync(flag("--screenshot"), Buffer.concat([head, Buffer.alloc(${bytes})]));
`;
