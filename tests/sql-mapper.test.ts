import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node.js";
import { createServer } from "vite";
import { test } from "vitest";
import sqlbraid from "@sqlbraid/vite";
import { dialect as mysqlDialect } from "@sqlbraid/mysql";
import type { RowQuery } from "@sqlbraid/core";

const root = resolve("tests/fixtures/sql-mapper");
const tsc = resolve("tests/node_modules/typescript/bin/tsc");

test("TypeScript 7.1 checks SQL imports and shows SQL and TS errors together", () => {
  function check(project: string) {
    const result = spawnSync(process.execPath, [tsc, "--noEmit", "--runExternalCode", "-p", project], {
      cwd: root,
      encoding: "utf8",
      timeout: 10000,
    });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  }
  const valid = check("tsconfig.json");
  assert.equal(valid.status, 0, valid.output);
  const invalid = check("errors.json");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.output, /invalid\.sql\(2,12\).*sqlbraid1001: Missing @braid end/);
  assert.match(invalid.output, /conflict\.sql\(2,14\).*Conflicting types for SQL parameter id/);
  assert.match(invalid.output, /condition\.sql.*SQL condition flag must be boolean/);
  assert.match(invalid.output, /errors\.ts.*TS2322/);
  assert.doesNotMatch(invalid.output, /TS(?:2305|2614|2558|2554)/);
}, 25000);

test("TypeScript 7.1 maps a TS definition and SQL hover past UTF-8 text", async () => {
  const server = spawn(process.execPath, [tsc, "--lsp", "--stdio"], { cwd: root });
  const rpc = createMessageConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
  rpc.onRequest("client/registerCapability", () => null);
  rpc.onRequest("workspace/configuration", ({ items }: { items: unknown[] }) => items.map(() => ({})));
  rpc.listen();
  try {
    const rootUri = pathToFileURL(process.cwd()).href;
    await rpc.sendRequest("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "workspace" }],
      capabilities: {},
      initializationOptions: { runExternalCode: true },
    });
    await rpc.sendNotification("initialized", {});
    async function open(name: string, languageId: string) {
      const path = resolve(root, name);
      const uri = pathToFileURL(path).href;
      const text = readFileSync(path, "utf8");
      await rpc.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId, text, version: 1 } });
      const lines = text.split("\n");
      const line = lines.findIndex((value) => value.includes("team"));
      const character = languageId === "sql" ? lines[line].indexOf("${team") + 2 : lines[line].indexOf("team");
      return { textDocument: { uri }, position: { line, character } };
    }
    const caller = await open("main.ts", "typescript");
    const definitions = await rpc.sendRequest("textDocument/definition", caller);
    const sql = await open("users.sql", "sql");
    const range = { start: sql.position, end: { ...sql.position, character: sql.position.character + 4 } };
    assert.deepEqual(definitions, [{ uri: sql.textDocument.uri, range }]);
    const hover = await rpc.sendRequest<{ contents: { value: string } }>("textDocument/hover", sql);
    assert.match(hover.contents.value, /team: number/);
    const repeated = await rpc.sendRequest<{ contents: { value: string } }>("textDocument/hover", {
      ...sql,
      position: { ...sql.position, character: sql.position.character + "team: number} OR owner_team = ${".length },
    });
    assert.match(repeated.contents.value, /team: number/);
    await rpc.sendRequest("shutdown");
    await rpc.sendNotification("exit");
  } finally {
    rpc.dispose();
    server.kill();
  }
}, 15000);

test("SQL files use the Vite dialect for plain and guarded queries and enforce nesting limits", async () => {
  const server = await createServer({
    root,
    logLevel: "silent",
    configFile: false,
    plugins: [sqlbraid({ sqlFiles: true, dialect: mysqlDialect, limits: { maxNestingDepth: 1 } })],
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const modules = await Promise.all(["/mysql.sql", "/mysql-guarded.sql"].map((path) => server.ssrLoadModule(path)));
    for (const { default: query } of modules as { default(params: { active: boolean; name: string }): RowQuery }[]) {
      const rendered = query({ active: true, name: "Ada" }).render();
      assert.equal(rendered.dialectId, "mysql");
      assert.deepEqual(
        rendered.parameters.map((p) => p.value),
        ["Ada"],
      );
    }
    await assert.rejects(server.ssrLoadModule("/users.sql"), /nesting limit exceeded/);
  } finally {
    await server.close();
  }
});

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
      [1, 1],
    );
    const name = "한글' OR 1=1 --";
    const active = users({ team: 2, filter: true, name }).render();
    assert.deepEqual(
      active.parameters.map((p) => p.value),
      [2, 2, name],
    );
    assert.ok(!active.segments.join("").includes(name));
    assert.ok(!active.segments.join("").includes(": number"));
    const raw = await server.ssrLoadModule("/users.sql?raw");
    assert.match(raw.default, /@braid where/);
    await assert.rejects(server.ssrLoadModule("/expression.sql"), /Expected a named SQL parameter/);
    await assert.rejects(server.ssrLoadModule("/conflict.sql"), {
      message: /Conflicting types/,
      loc: { file: resolve(root, "conflict.sql"), line: 2, column: 13 },
    });
    await assert.rejects(server.ssrLoadModule("/condition.sql"), /SQL condition flag must be boolean/);
    await assert.rejects(server.ssrLoadModule("/invalid.sql"), {
      message: /Missing @braid end/,
      loc: { file: resolve(root, "invalid.sql"), line: 2, column: 11 },
    });
  } finally {
    await server.close();
  }
});
