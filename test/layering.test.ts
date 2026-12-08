// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import type * as TypeScript from "typescript";

const ROOT = process.cwd(); // npm test runs from the repository root
// Loaded at run time: the test runner bundles this file, and TypeScript cannot be bundled
const ts: typeof TypeScript = createRequire(path.join(ROOT, "package.json"))("typescript");
const SHARED = path.join(ROOT, "src", "shared");
const HUB = path.join(ROOT, "src", "hub");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.([cm]?[jt]s|[jt]sx)$/.test(entry.name) ? [full] : [];
  });
}

/**
 * Every module specifier in a file: static imports and re-exports, `import type`, `import x = require()`, `import()`
 * (also in type positions) and `require()`. The TypeScript parser skips comments and strings, so a comment that
 * mentions an import is not one, and a comment inside an import is no hiding place.
 */
function specifiers(source: string, fileName = "probe.ts"): string[] {
  const found: string[] = [];
  // The file name picks the parser, so JSX files parse as JSX
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const literal = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) found.push(node.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) literal(node.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) literal(node.argument.literal);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    )
      literal(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("src/shared imports nothing from src/hub", () => {
  const files = sourceFiles(SHARED);
  assert.ok(files.length > 50, "found the shared sources");
  const offenders: string[] = [];
  for (const file of files) {
    for (const specifier of specifiers(fs.readFileSync(file, "utf8"), file)) {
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
    "import {\n  G,\n  H\n} from '../hub/G';",
    'const i = await import(/* Timing stays lazy. */ "../hub/I");',
    'import J = require("../hub/J");',
    'type K = import("../hub/K").K;',
    'const l = require(\n  // keep\n  "../hub/L"\n);'
  ].join("\n");
  assert.deepEqual(specifiers(source).sort(), [
    "../hub/A",
    "../hub/B",
    "../hub/C",
    "../hub/D",
    "../hub/E",
    "../hub/F",
    "../hub/G",
    "../hub/I",
    "../hub/J",
    "../hub/K",
    "../hub/L"
  ]);
});

test("the layering check ignores comments and strings that mention an import", () => {
  const source = [
    '// Example only: import "../hub/LapService";',
    '/* import x from "../hub/Block"; */',
    "/** const y = require('../hub/Doc'); */",
    "const text = 'import z from \"../hub/String\"';",
    'export const a = 1; // import("../hub/Tail")'
  ].join("\n");
  assert.deepEqual(specifiers(source), []);
});
