import { homedir } from "node:os";

/** The home folder as `~`, as a shell prompt writes it. */
const tilde = (folder: string): string => {
  const home = process.env["HOME"] ?? homedir();
  return folder === home || folder.startsWith(`${home}/`)
    ? `~${folder.slice(home.length)}`
    : folder;
};

/** A command's argument line as a shell line (`$ cmd`) or its folder (`in dir`). */
export const shellLine = (line: string): string =>
  line.startsWith("command: ")
    ? `$ ${line.slice(9)}`
    : line.startsWith("directory: ")
      ? `in ${tilde(line.slice(11))}`
      : line;
