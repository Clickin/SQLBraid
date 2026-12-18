import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { createServer } from "vite";
import { test } from "vitest";
import sqlbraid from "@sqlbraid/vite";
import type { RowQuery } from "@sqlbraid/core";

const root = resolve("tests/fixtures/sql-mapper");

test("TypeScript 7.1 checks SQL imports and shows SQL and TS errors together", () => {
  function check(project: string) {
    const result = spawnSync(
      process.execPath,
      [resolve("tests/node_modules/typescript7/bin/tsc"), "--noEmit", "--runExternalCode", "-p", project],
      { cwd: root, encoding: "utf8", timeout: 10000 },
    );
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  }
  const valid = check("tsconfig.json");
  assert.equal(valid.status, 0, valid.output);
  const invalid = check("errors.json");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.output, /invalid\.sql.*sqlbraid1001: Missing @braid end/);
  assert.match(invalid.output, /errors\.ts.*TS2322/);
}, 25000);

test("Vite loads the same SQL file, skips inactive reads and binds values", async () => {
  const server = await createServer({
    root,
    logLevel: "silent",
    configFile: false,
    plugins: [sqlbraid({ sqlFiles: true })],
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { default: users } = (await server.ssrLoadModule("/users.sql")) as {
      default(params: { team: number; filter: boolean; name: string }): RowQuery;
    };
    const inactive = users({
      team: 1,
      filter: false,
      get name(): never {
        throw new Error("inactive");
      },
    }).render();
    assert.deepEqual(
      inactive.parameters.map((p) => p.value),
      [1],
    );
    const name = "한글' OR 1=1 --";
    const active = users({ team: 2, filter: true, name }).render();
    assert.deepEqual(
      active.parameters.map((p) => p.value),
      [2, name],
    );
    assert.ok(!active.segments.join("").includes(name));
    const raw = await server.ssrLoadModule("/users.sql?raw");
    assert.match(raw.default, /@braid where/);
    await assert.rejects(server.ssrLoadModule("/expression.sql"), /Expected a named SQL parameter/);
    await assert.rejects(server.ssrLoadModule("/invalid.sql"), /Missing @braid end/);
  } finally {
    await server.close();
  }
});
