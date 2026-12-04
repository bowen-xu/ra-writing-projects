import {readdirSync, statSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import * as ts from "typescript";
import {describe, expect, it} from "vitest";
import {WRITING_STATEMENTS} from "./statement-specs.ts";

/** Core checks a statement's argument count when the statement runs, not when
 * a package is admitted. A handler that passes another number than its
 * declaration is therefore found here, at its call sites. */

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) return sources(full);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [full] : [];
  });
}

/** The number of elements of an argument list written out at the call site;
 * `null` when the arguments come from a variable. */
function argumentCount(call: ts.CallExpression, index: number): number | null {
  const argument = call.arguments[index];
  if (argument === undefined) return 0;
  return ts.isArrayLiteralExpression(argument) ? argument.elements.length : null;
}

describe("statement call sites", () => {
  const program = ts.createProgram(sources(sourceRoot), {noResolve: true, target: ts.ScriptTarget.ES2022});
  const declared = new Map(WRITING_STATEMENTS.map(statement => [statement.id, statement]));

  it("pass every statement as many arguments as it declares, with its declared access", () => {
    const problems: string[] = [];
    let checked = 0;
    for (const source of program.getSourceFiles()) {
      const location = (node: ts.Node): string =>
        `${path.relative(sourceRoot, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.text;
          const id = node.arguments[0];
          // `runtime.strings(id, args)` reads the first column of a read statement.
          const access = method === "strings" ? "read" : method === "read" || method === "write" ? method : null;
          if (access !== null && id !== undefined && ts.isStringLiteral(id)) {
            const statement = declared.get(id.text);
            const given = argumentCount(node, 1);
            checked += 1;
            if (statement === undefined) {
              problems.push(`${method}("${id.text}") is not declared, at ${location(node)}`);
            } else {
              if (statement.access !== access) problems.push(`${method}("${id.text}") is declared ${statement.access}, at ${location(node)}`);
              if (given !== null && given !== statement.parameters.length) {
                problems.push(`${method}("${id.text}", [${given}]) is declared with ${statement.parameters.length}, at ${location(node)}`);
              }
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });
});
