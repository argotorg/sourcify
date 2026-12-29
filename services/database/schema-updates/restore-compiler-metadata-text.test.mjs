import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRow } from "./restore-compiler-metadata-text.mjs";

// The output of solc for a small contract with special characters in its NatSpec.
const fixtures = JSON.parse(
  readFileSync(
    new URL("./restore-compiler-metadata-text.fixtures.json", import.meta.url),
    "utf8",
  ),
);

for (const { name, version, compilerText, runtimeBytecode } of fixtures) {
  test(`restores the compiler's text: ${name}`, () => {
    // What the server stored before #3108
    const storedText = JSON.stringify(JSON.parse(compilerText));
    const result = checkRow(storedText, runtimeBytecode, version);
    if (storedText === compilerText) {
      assert.deepEqual(result, { reason: "alreadyMatches" });
    } else {
      assert.deepEqual(result, { escapedText: compilerText });
    }
    // A second run changes nothing
    assert.deepEqual(checkRow(compilerText, runtimeBytecode, version), {
      reason: "alreadyMatches",
    });
  });
}

test("leaves a row unchanged when the escaped text does not give the hash in the bytecode", () => {
  const [{ version, compilerText }, other] = fixtures;
  const storedText = JSON.stringify(JSON.parse(compilerText));
  assert.deepEqual(checkRow(storedText, other.runtimeBytecode, version), {
    reason: "noMatchAfterEscape",
  });
  assert.deepEqual(checkRow(storedText, null, version), {
    reason: "noBytecode",
  });
});
