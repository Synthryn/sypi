export function getSyPiUserAgent(version: string): string {
  const bunVersion = process.versions["bun"];
  const runtime = bunVersion === undefined ? `node/${process.version}` : `bun/${bunVersion}`;
  return `sypi/${version} (${process.platform}; ${runtime}; ${process.arch})`;
}
