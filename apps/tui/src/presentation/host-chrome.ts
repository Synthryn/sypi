/** Portable plugin nodes cannot request paint; inverse bold is reserved for host chrome. */
export const HOST_CHROME_STYLE = {
  paint: { foreground: "cyan", emphasis: ["inverse", "bold"] as const },
};
