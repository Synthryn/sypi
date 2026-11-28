import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const MIT = `MIT License

Copyright (c) 2020 Alice Example

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction. The above copyright notice and this permission notice
shall be included in all copies or substantial portions of the Software.
`;
export const BSD3 = `Copyright (c) 2015, Bob Example
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met. Neither the name of the copyright holder nor the
names of its contributors may be used to endorse or promote products derived from this software.
`;
export const GPL3 = `GNU GENERAL PUBLIC LICENSE
Version 3, 29 June 2007
`;

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

const put = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const npm = (root: string, base: string, pkg: Record<string, unknown>, license = "") => {
  put(root, `${base}/package.json`, JSON.stringify(pkg));
  if (license !== "") put(root, `${base}/LICENSE`, license);
};
const metadata = (lines: string[]) =>
  `Metadata-Version: 2.1\n${lines.join("\n")}\n\nDescription body\n`;

export interface Fixture {
  readonly root: string;
  readonly cargo: string;
  readonly gomod: string;
}

/** A workspace with installed dependencies of every ecosystem, and the cargo and Go caches. */
export function workspace(): Fixture {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-licenses-")));
  boxes.push(root);
  put(
    root,
    "package.json",
    JSON.stringify({
      name: "app",
      dependencies: { "mit-pkg": "1", "gpl-pkg": "1" },
      devDependencies: { dual: "1" },
    }),
  );
  const modules = "node_modules";
  npm(root, `${modules}/mit-pkg`, { name: "mit-pkg", version: "1.0.0", license: "MIT" }, MIT);
  npm(root, `${modules}/@scope/apache`, {
    name: "@scope/apache",
    version: "2.1.0",
    license: { type: "Apache-2.0" },
  });
  npm(root, `${modules}/old-array`, {
    name: "old-array",
    version: "0.3.0",
    licenses: [{ type: "MIT" }, { type: "Apache-2.0" }],
  });
  npm(root, `${modules}/gpl-pkg`, { name: "gpl-pkg", version: "3.0.0", license: "GPL-3.0" }, GPL3);
  npm(root, `${modules}/dual`, {
    name: "dual",
    version: "1.2.3",
    license: "(MIT OR GPL-3.0-only)",
  });
  npm(root, `${modules}/no-field`, { name: "no-field", version: "1.0.0" }, BSD3);
  npm(
    root,
    `${modules}/see-license`,
    { name: "see-license", version: "1.0.0", license: "SEE LICENSE IN LICENSE" },
    MIT,
  );
  npm(root, `${modules}/weird`, {
    name: "weird",
    version: "1.0.0",
    license: "Custom Corp License",
  });
  npm(root, `${modules}/none`, { name: "none", version: "1.0.0" });
  npm(root, `${modules}/outer`, { name: "outer", version: "1.0.0", license: "MIT" }, MIT);
  npm(root, `${modules}/outer/node_modules/inner`, {
    name: "inner",
    version: "0.1.0",
    license: "ISC",
  });
  // pnpm keeps the package in its store and links it; the workspace's own package is linked too.
  npm(root, `${modules}/.pnpm/pnpm-dep@1.0.0/node_modules/pnpm-dep`, {
    name: "pnpm-dep",
    version: "1.0.0",
    license: "BSD-2-Clause",
  });
  symlinkSync(
    join(root, `${modules}/.pnpm/pnpm-dep@1.0.0/node_modules/pnpm-dep`),
    join(root, `${modules}/pnpm-dep`),
  );
  npm(root, "packages/my-lib", { name: "my-lib", version: "9.9.9", license: "MIT" });
  symlinkSync(join(root, "packages/my-lib"), join(root, `${modules}/my-lib`));
  // A nested workspace with its own installed packages.
  npm(root, "apps/web/node_modules/web-only", {
    name: "web-only",
    version: "1.0.0",
    license: "MIT",
  });

  const site = ".venv/lib/python3.12/site-packages";
  put(root, "requirements.txt", "requests==2.31.0\n# comment\n");
  put(
    root,
    `${site}/requests-2.31.0.dist-info/METADATA`,
    metadata(["Name: requests", "Version: 2.31.0", "License-Expression: Apache-2.0"]),
  );
  put(
    root,
    `${site}/Flask-3.0.0.dist-info/METADATA`,
    metadata([
      "Name: Flask",
      "Version: 3.0.0",
      "Classifier: License :: OSI Approved :: BSD License",
    ]),
  );
  put(root, `${site}/Flask-3.0.0.dist-info/licenses/LICENSE.rst`, BSD3);
  put(
    root,
    `${site}/old_pkg-1.0.egg-info/PKG-INFO`,
    metadata(["Name: old_pkg", "Version: 1.0", "License: GPL-2.0+"]),
  );
  put(
    root,
    `${site}/classy-1.0.dist-info/METADATA`,
    metadata([
      "Name: classy",
      "Version: 1.0",
      "Classifier: License :: OSI Approved :: MIT License",
      "Classifier: License :: OSI Approved :: Apache Software License",
    ]),
  );

  const cargo = join(root, "cargo-home");
  put(
    root,
    "Cargo.lock",
    [
      "version = 3",
      '[[package]]\nname = "app"\nversion = "0.1.0"',
      '[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"',
      '[[package]]\nname = "missing"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"',
      '[[package]]\nname = "gplcrate"\nversion = "2.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"',
      "",
    ].join("\n\n"),
  );
  put(root, "Cargo.toml", '[package]\nname = "app"\n\n[dependencies]\nserde = "1"\n');
  const index = "cargo-home/registry/src/index.crates.io-1";
  put(
    root,
    `${index}/serde-1.0.0/Cargo.toml`,
    '[package]\nname = "serde"\nversion = "1.0.0"\nlicense = "MIT/Apache-2.0"\n\n[dependencies]\n',
  );
  put(root, `${index}/serde-1.0.0/LICENSE-MIT`, MIT);
  put(
    root,
    `${index}/gplcrate-2.0.0/Cargo.toml`,
    '[package]\nname = "gplcrate"\nversion = "2.0.0"\nlicense-file = "COPYING"\n',
  );
  put(root, `${index}/gplcrate-2.0.0/COPYING`, GPL3);

  const gomod = join(root, "gomod");
  put(
    root,
    "go.mod",
    "module example.com/app\n\nrequire (\n\tgithub.com/BurntSushi/toml v1.3.2\n\tgolang.org/x/text v0.3.0 // indirect\n)\n",
  );
  put(
    root,
    "go.sum",
    [
      "github.com/BurntSushi/toml v1.3.2 h1:abc=",
      "github.com/BurntSushi/toml v1.3.2/go.mod h1:def=",
      "golang.org/x/text v0.3.0 h1:abc=",
      "example.org/gone v1.0.0 h1:abc=",
      "",
    ].join("\n"),
  );
  put(root, "gomod/github.com/!burnt!sushi/toml@v1.3.2/LICENSE", MIT);
  put(root, "gomod/golang.org/x/text@v0.3.0/LICENSE", BSD3);
  return { root, cargo, gomod };
}

/** Settings that point the scan at the fixture's caches. */
export const caches = (box: Fixture) => ({ cargoHome: box.cargo, goModCache: box.gomod });

/** More installed npm packages, so an export needs several writes. */
export function pad(box: Fixture, count: number) {
  for (let at = 0; at < count; at++)
    npm(box.root, `node_modules/padding-package-${at}`, {
      name: `padding-package-${at}`,
      version: "1.0.0",
      license: "MIT",
    });
}
