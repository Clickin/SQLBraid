import assert from "node:assert/strict";
import { test } from "vitest";
import { sqlDeclaration, SqlFileError } from "../packages/vite/src/sql-module.js";

test("seeded SQL file fuzz: UTF-8 mappings and nested directive ranges", () => {
  let seed = 0x71b4a1d;
  function pick<T>(choices: readonly T[]): T {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return choices[Math.floor((seed / 2 ** 32) * choices.length)]!;
  }
  for (let run = 0; run < 2000; run++) {
    const prefix = Array.from({ length: pick([1, 3, 9]) }, () =>
      pick(["한글", "🧵", "`", "\\", "é", "e\u0301", "\r\n", " "]),
    ).join("");
    const name = pick(["id", "user_2", "_", "constructor", "__proto__"]);
    const type = pick(["", ": number", ": string | null", ": Uint8Array", ": Date"]);
    const depth = pick([1, 2, 3, 6, 7, 9]);
    const opening = "/*@braid if ${enabled}*/";
    const before = `SELECT '${prefix}', \${${name}${type}} `;
    const body = before + opening.repeat(depth) + `, \${${name}} `;
    const sql = body + "/*@braid end*/".repeat(depth);
    const { text, mappings } = sqlDeclaration(sql);
    const expected = [name, ...Array(depth).fill("enabled"), name];
    assert.equal(mappings.length, expected.length, sql);
    const bytes = Buffer.from(sql);
    let previousEnd = 0;
    for (const [i, [virtual, width, offset, length]] of mappings.entries()) {
      assert.ok(virtual >= previousEnd, sql);
      assert.equal(text.slice(virtual, virtual + width), expected[i], sql);
      assert.equal(bytes.subarray(offset, offset + length).toString(), expected[i], sql);
      previousEnd = virtual + width;
    }
    const closed = pick([0, depth - 1]);
    const start = before.length + (depth - closed - 1) * opening.length;
    assert.throws(
      () => sqlDeclaration(body + "/*@braid end*/".repeat(closed)),
      (error) => error instanceof SqlFileError && error.start === start && error.end === start + opening.length,
      sql,
    );
    assert.throws(
      () => sqlDeclaration(before + "${" + name + pick([".x", "()", " + 1", ": any", "[0]"]) + "}"),
      SqlFileError,
      sql,
    );
  }
});
