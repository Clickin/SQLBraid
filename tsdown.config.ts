import { readFileSync } from "node:fs";
import { API } from "typescript/sync";
import { defineConfig, type UserConfig } from "tsdown";

const shared: UserConfig = {
  format: "esm",
  platform: "node",
  fixedExtension: false,
  sourcemap: true,
  dts: { generator: "tsgo", resolver: "oxc", sourcemap: true },
  clean: true,
  minify: false,
  deps: { neverBundle: true },
  publint: { enabled: "ci-only", level: "error" },

  exports: false,

  tsconfig: "../../tsconfig.json",
};

function packageBuild(cwd: string, entry: Record<string, string>): UserConfig {
  const floorPackages = new Set([
    "packages/core",
    "packages/template",
    "packages/runtime",
    "packages/operations",
    "packages/metadata",
    "packages/postgres",
    "packages/mysql",
    "packages/mariadb",
    "packages/sqlite",
    "packages/oracle",
    "packages/mssql",
    "packages/opentelemetry",
    "packages/sqlbraid",
  ]);
  return {
    ...shared,
    cwd,
    entry,
    outDir: "dist",
    tsconfig: floorPackages.has(cwd) ? "../../tsconfig.runtime-floor.json" : shared.tsconfig,
  };
}

export default defineConfig([
  packageBuild("packages/core", { index: "src/index.ts", driver: "src/driver.ts" }),
  packageBuild("packages/codegen", { index: "src/index.ts" }),
  packageBuild("packages/template", { index: "src/index.ts" }),

  packageBuild("packages/metadata", { index: "src/index.ts" }),
  packageBuild("packages/compiler", { index: "src/index.ts" }),
  packageBuild("packages/vite", { index: "src/index.ts", mapper: "src/mapper.ts" }),
  {
    ...packageBuild("packages/webpack", { index: "src/index.cts" }),
    format: "cjs",
    fixedExtension: true,
    // The declaration bundler does not support CommonJS export assignments.
    dts: false,
    plugins: [
      {
        name: "webpack-loader-declaration",
        generateBundle() {
          using api = new API();
          const fileName = new URL("./packages/webpack/src/index.cts", import.meta.url);
          const source = readFileSync(fileName, "utf8");
          const result = api.transpileDeclaration(source, {
            fileName: "index.cts",
            compilerOptions: { declarationMap: true },
            reportDiagnostics: true,
          });
          if (result.diagnostics?.length) this.error(result.diagnostics.map((d) => d.text).join("\n"));
          this.emitFile({ type: "asset", fileName: "index.d.cts", source: result.outputText });
          if (!result.sourceMapText) this.error("Missing Webpack declaration map.");
          this.emitFile({
            type: "asset",
            fileName: "index.d.cts.map",
            source: JSON.stringify({
              ...JSON.parse(result.sourceMapText),
              sources: ["../src/index.cts"],
              sourcesContent: [source],
            }),
          });
        },
      },
    ],
  },
  {
    ...packageBuild("packages/migrate", {
      index: "src/index.ts",
      node: "src/node.ts",
      vite: "src/vite.ts",
      drift: "src/drift.ts",
    }),
    target: "es2021",
  },
  packageBuild("packages/tooling", { index: "src/index.ts", "config-worker": "src/config-worker.ts" }),
  packageBuild("packages/operations", { index: "src/index.ts" }),
  packageBuild("packages/opentelemetry", { index: "src/index.ts" }),
  {
    ...packageBuild("packages/runtime", {
      index: "src/index.ts",
      "async-context": "src/async-context.ts",
      "async-context.node": "src/async-context.node.ts",
      "async-context.browser": "src/async-context.browser.ts",
      "async-context.workerd": "src/async-context.workerd.ts",
    }),
    deps: { neverBundle: ["#async-context"] },
  },
  packageBuild("packages/postgres", {
    index: "src/index.ts",
    pg: "src/pg.ts",
    neon: "src/neon.ts",
    "neon-http": "src/neon-http.ts",
    pglite: "src/pglite.ts",
    "postgres-js": "src/postgres-js.ts",
    inspector: "src/inspector.ts",
  }),
  packageBuild("packages/oracle", {
    index: "src/index.ts",
    oracledb: "src/oracledb.ts",
    inspector: "src/inspector.ts",
  }),
  packageBuild("packages/mssql", { index: "src/index.ts", tedious: "src/tedious.ts", inspector: "src/inspector.ts" }),
  packageBuild("packages/sqlbraid", {
    index: "src/index.ts",
    compiled: "src/compiled.ts",
  }),
  packageBuild("packages/mysql", { index: "src/index.ts", mysql2: "src/mysql2.ts", inspector: "src/inspector.ts" }),
  packageBuild("packages/mariadb", { index: "src/index.ts", mariadb: "src/mariadb.ts", inspector: "src/inspector.ts" }),
  packageBuild("packages/sqlite", {
    index: "src/index.ts",
    "node-sqlite": "src/node-sqlite.ts",
    "better-sqlite3": "src/better-sqlite3.ts",
    libsql: "src/libsql.ts",
    inspector: "src/inspector.ts",
    wasm: "src/wasm.ts",
    d1: "src/d1.ts",
  }),
  packageBuild("packages/language-server", { index: "src/index.ts", server: "src/server.ts", cli: "src/cli.ts" }),
  packageBuild("packages/cli", { index: "src/index.ts", config: "src/config.ts" }),
  packageBuild("packages/bun-sql", { index: "src/index.ts" }),
]);
