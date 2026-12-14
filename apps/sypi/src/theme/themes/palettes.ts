import type { ThemeSpec } from "../tokens.ts";

/**
 * The built-in palettes beyond the hand-authored core: `id|Name|` then the eight authored roles
 * (canvas surface raised ink subtle border accent focus, hex without `#`), then optional
 * `role=hex` pairs for roles the palette states itself instead of leaving to the derivation. The
 * rest of a theme derives from these. Recreations follow each project's published colours.
 */
const DARK = [
  "github-dark|GitHub Dark|0d1117 1e232a 2c3037 e6edf3 abafb7 e6edf31a 2875ec 58a6ff",
  "nord|Nord|2e3440 3b4252 454e60 ffffff d5dbe5 eceff41a 88c0d0 89a7c5",
  "catppuccin-mocha|Catppuccin Mocha|181825 272736 333445 d5ddf6 afb5ce cdd6f41a cba6f7 89b4fa",
  "tokyo-night|Tokyo Night|1a1b26 262a3d 32374a dce1f9 afb8dd c0caf51a 7aa2f7 bb9af7",
  "gruvbox-dark|Gruvbox Dark|1d2021 2d2d2d 3d3937 f0e4c4 c8bba4 ebdbb21a fe8019 83a598",
  "rose-pine|Rosé Pine|191724 282636 343342 e0def4 b6b4c7 e0def41a c4a7e7 9ccfd8",
  "dracula|Dracula|21222c 2e303b 393c4a f8f8f2 bcbfd3 f8f8f21a bd93f9 ff79c6",
  "solarized-dark|Solarized Dark|002b36 0a3945 104652 edf0f0 bec7c7 586e75 3392d5 2ea39a",
  "one-dark|One Dark|21252b 2e323a 3a3e45 ebedf0 bec3cd abb2bf1a 61afef c678dd",
  "kanagawa-wave|Kanagawa Wave|1a1a22 292931 353541 e3dfc8 b8b8b0 dcd7ba1a 7e9cd8 957fb8",
  "everforest-dark|Everforest Dark|232a2e 2f373d 384348 f4f1eb c2c9c0 d3c6aa1a a7c080 7fbbb3 danger=ffb4b6",
  "ayu-mirage|Ayu Mirage|1c212b 2a2f3a 353b4a e8e7e3 bfbeb9 cccac21a ffcc66 73d0ff",
  "monokai|Monokai|1e1f1c 2c2d27 3e3d32 f8f8f2 c4c1ad f8f8f21a f9377d 66d9ef",
  "nightfox|Nightfox|131a24 202a36 2a3747 dedfdf acb8cb cdcecf1a 719cd6 9d79d6",
  "material-palenight|Material Palenight|1c1f2b 292d3e 34394e e1e4f2 b6bbd8 c0c6e41a c792ea 82aaff",
  "obsidian|Obsidian|0e0e10 212123 2f2f31 ececf1 aeaeb8 ececf11a 915af0 c4b5fd",
  "plum-dusk|Plum Dusk|17101f 282034 372c46 eadff5 bba9cf eadff51a c084fc e9d5ff",
  "high-contrast-dark|High Contrast Dark|000000 191919 282828 ffffff e0e0e0 8a8a8a ffd33d 00e5ff",
  "catppuccin-macchiato|Catppuccin Macchiato|1e2030 2d3045 393d54 d3dbf8 b8c0e0 cad3f51a c6a0f6 8aadf4",
  "catppuccin-frappe|Catppuccin Frappé|292c3c 383b4e 444862 d0d9fa b5bfe2 c6d0f51a ca9ee6 8caaee",
  "tokyo-night-storm|Tokyo Night Storm|1f2335 2b3048 373d58 dce1f9 afb8dd c0caf51a 7aa2f7 bb9af7",
  "rose-pine-moon|Rosé Pine Moon|232136 2f2c46 3b3754 e0def4 b6b4c7 e0def41a c4a7e7 9ccfd8",
  "kanagawa-dragon|Kanagawa Dragon|181616 282727 393836 dcdcd5 b4b4aa c5c9c51a 8ba4b0 a292a3",
  "github-dark-dimmed|GitHub Dark Dimmed|1c2128 2a3038 363d46 d1dbe5 a8b3be adbac71a 5687d4 539bf5",
  "monokai-pro|Monokai Pro|221f22 2d2a2e 3b373c fcfcfa c1c0c0 fcfcfa1a ffd866 ab9df2",
  "ayu-dark|Ayu Dark|0b0e14 1a1f29 2a303c e6e1cf b3b1ad bfbdb61a e6b450 59c2ff",
  "material|Material|1e272c 2b383e 3a4c55 eeffff b0bec5 eeffff1a 80cbc4 82aaff selected=27474d",
  "night-owl|Night Owl|011627 0b2942 163a59 d6deeb a8b6c8 d6deeb1a 82aaff c792ea",
  "poimandres|Poimandres|1b1e28 262a37 323746 e4f0fb a6accd a6accd1a 5de4c7 add7ff",
  "synthwave-84|Synthwave '84|241b2f 2f2840 3b3350 ffffff c8c0d8 ffffff1a ff7edb 36f9f6",
  "colorblind-safe-dark|Colorblind Safe Dark|101418 1f252a 2a323a e8eef4 a5b3c0 e8eef41a 56b4e9 f0e442 success=78b8e7 danger=eb9e7a warning=f0e442 info=dba1c1",
];

const LIGHT = [
  "github-light|GitHub Light|d4d8dd e9ebed ffffff 1f2328 454c55 1f23281f 0969da 0969da",
  "catppuccin-latte|Catppuccin Latte|d5d8e1 e9ebf0 ffffff 2f3141 484b5e 4c4f691f 8839ef 1e66f5",
  "tokyo-night-day|Tokyo Night Day|bfc5d4 d5d6dd e9e9ed 1f2335 373e5e 343b581f 2769c4 8047ca",
  "gruvbox-light|Gruvbox Light|daceaa ebe1bb f9f5d7 2c2928 4c443e 3c38361f af3a03 076678",
  "rose-pine-dawn|Rosé Pine Dawn|dbd2d1 ebe5e3 fffaf3 2f2c41 4a475e 5752791f 7d6a9a 286983",
  "solarized-light|Solarized Light|d0d1c2 e5e3d2 fdf6e3 06303a 37494f 0736421f 1f6fa8 1f72ac",
  "one-light|One Light|d8d8da ebebec ffffff 2f3137 484b52 383a421f 3b6fe0 a626a4",
  "kanagawa-lotus|Kanagawa Lotus|d5cea9 e7e1b7 f9f4d0 282841 434350 43436c1f 4d699b 624c83",
  "everforest-light|Everforest Light|d6d5c4 ede7d7 fffbef 272f33 3f4a4e 46545b1f 667a00 2e769e",
  "mono-light|Monochrome Light|d8d8d8 ebebeb ffffff 1a1a1a 4b4b4b 1a1a1a1f 262626 595959",
  "harbor|Harbor|ccd6e0 e3e9ef ffffff 17222e 394a5d 17222e1f c2570c 1d5f94",
  "indigo-paper|Indigo Paper|d7d7e9 eaeaf6 ffffff 1c1b3a 47457b 1c1b3a1f 3730a3 a3217a",
  "high-contrast-light|High Contrast Light|d8d8d8 ebebeb ffffff 000000 3a3a3a 595959 0000cc 0000ee",
  "daylight|Daylight|d4d8df e9ebef ffffff 1b2433 404c60 1b24331f 2563eb 3370d4",
  "sand-dune|Sand Dune|ddd3c4 ede6d8 fffaf0 33291c 544837 33291c1f b45309 a95d05",
  "mint-cream|Mint Cream|d0dad4 e6ece9 ffffff 17261d 3b5142 17261d1f 0f766e 0e8174",
  "lavender-mist|Lavender Mist|dad7e3 edeaf1 ffffff 231c35 51476c 231c351f 6d28d9 8356e7",
  "rose-quartz|Rose Quartz|e2d5d8 f0e9eb ffffff 2e1a20 62414a 2e1a201f be185d dd1c47",
  "sky-glass|Sky Glass|cfdae3 e6ecf1 ffffff 12283a 324e61 12283a1f 0369a1 0a7aac",
  "lagoon|Lagoon|c4dddf dfeeef ffffff 0e2a2e 2a5156 0e2a2e1f 0e7490 b45309",
  "citrus|Citrus|dcd8c6 edebe0 ffffff 2c2a12 4f4c23 2c2a121f a16207 9a6903",
  "high-contrast-cream|High Contrast Cream|ded7a9 ede9d0 fffdf0 000000 262626 4d4d4d 7a0000 0033cc",
  "colorblind-safe-light|Colorblind Safe Light|d5d8dc eaebee ffffff 14202b 404d5b 14202b1f 005a9e bb5300 success=004f7c danger=823300 warning=5c4a00 info=7b3063",
  "dayfox|Dayfox|d6ccc2 e9e2db faf8f5 3d2b5a 643f61 3d2b5a1f 2848a9 6e33ce",
  "ayu-light|Ayu Light|d9dadb eceeef ffffff 2f3337 52575c 5c61661f b25f00 1f6fb5",
  "material-lighter|Material Lighter|dcdcdc eeeeee ffffff 263238 455a64 2632381f 00707a 3e5f9e",
  "light-owl|Light Owl|d9d9de ececef ffffff 403f53 4b4a5e 403f531f 3b63b8 994cc3",
  "monokai-pro-light|Monokai Pro Light|ddd3d0 eee6e3 fffaf8 29242a 5b5357 29242a1f c8325f 7058be",
  "dracula-alucard|Dracula Alucard|d9d0b9 ebe5d0 fffbeb 1f1f1f 4f4a37 1f1f1f1f 644ac9 a3144d",
  "apricot|Apricot|e8d5c6 f5e9de ffffff 2e1d12 624432 2e1d121f c2410c 0e7490",
];

function spec(row: string, scheme: "dark" | "light"): ThemeSpec {
  const [id = "", name = "", palette = ""] = row.split("|");
  const [canvas, surface, raised, ink, subtle, border, accent, focus, ...extra] =
    palette.split(" ");
  const authored = { canvas, surface, raised, ink, subtle, border, accent, focus };
  const colors: Record<string, string> = { mist: scheme === "dark" ? "#ffffff0d" : `#${ink}0d` };
  for (const [role, hex] of Object.entries(authored)) colors[role] = `#${hex}`;
  for (const pair of extra) {
    const [role = "", hex = ""] = pair.split("=");
    colors[role] = `#${hex}`;
  }
  return { id, name, scheme, colors };
}

/** The palette themes, parsed on first use so a start that never lists themes pays for none of them. */
export const paletteThemes = (): ThemeSpec[] => [
  ...DARK.map((row) => spec(row, "dark")),
  ...LIGHT.map((row) => spec(row, "light")),
];
