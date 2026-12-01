// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd(); // npm test runs from the repository root
const SHARED = path.join(ROOT, "src", "shared");
const HUB = path.join(ROOT, "src", "hub");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [full] : [];
  });
}

/** Every module specifier in a file: static imports and re-exports, `import type`, `import()` and `require()`. */
function specifiers(source: string): string[] {
  const found: string[] = [];
  const patterns = [
    /\b(?:import|export)\s[^;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g
  ];
  for (const pattern of patterns) for (const match of source.matchAll(pattern)) found.push(match[1]);
  return found;
}

test("src/shared imports nothing from src/hub", () => {
  const files = sourceFiles(SHARED);
  assert.ok(files.length > 50, "found the shared sources");
  const offenders: string[] = [];
  for (const file of files) {
    for (const specifier of specifiers(fs.readFileSync(file, "utf8"))) {
      if (!specifier.startsWith(".")) continue;
      const target = path.resolve(path.dirname(file), specifier);
      if (target === HUB || target.startsWith(HUB + path.sep))
        offenders.push(`${path.relative(ROOT, file)} imports ${specifier}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "Shared code runs in satellites with no hub; move the hub code it needs into src/shared"
  );
});

test("the layering check sees each import form", () => {
  const source = [
    'import a from "../hub/A";',
    'import type { B } from "../hub/B";',
    'export { C } from "../hub/C";',
    'import "../hub/D";',
    'const e = await import("../hub/E");',
    'const f = require("../hub/F");',
    "import {\n  G,\n  H\n} from '../hub/G';"
  ].join("\n");
  assert.deepEqual(specifiers(source).sort(), [
    "../hub/A",
    "../hub/B",
    "../hub/C",
    "../hub/D",
    "../hub/E",
    "../hub/F",
    "../hub/G"
  ]);
});
