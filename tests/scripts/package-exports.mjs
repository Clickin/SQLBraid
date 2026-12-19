import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { API, ModuleKind, ModuleResolutionKind } from "typescript/sync";

export function verifyPackageExports(directory, names) {
  const entries = [];
  for (const name of names) {
    const root = join(directory, "node_modules", name);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    assert.equal(manifest.type, "module", name);
    const commonJS = name === "@sqlbraid/webpack";
    for (const [key, target] of Object.entries(manifest.exports)) {
      const specifier = name + key.slice(1);
      const file = commonJS ? target.default : target.import;
      assert.match(file, commonJS ? /\.cjs$/u : /\.js$/u, specifier);
      assert.equal(target.types, file.replace(/\.(c?js)$/u, commonJS ? ".d.cts" : ".d.ts"), specifier);
      entries.push({ specifier, commonJS, file: join(root, file), types: join(root, target.types) });
    }
  }
  // Resolve from the consumer without executing CLI entry points or loading optional drivers.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    import { readFileSync, realpathSync } from 'node:fs';
    import { createRequire } from 'node:module';
    import { fileURLToPath } from 'node:url';
    const require = createRequire(import.meta.url);
    for (const {specifier, commonJS, file} of JSON.parse(readFileSync(0, 'utf8'))) {
      const resolved = commonJS ? require.resolve(specifier) : fileURLToPath(import.meta.resolve(specifier));
      assert.equal(realpathSync(resolved), realpathSync(file), specifier);
    }
  `,
    ],
    { cwd: directory, input: JSON.stringify(entries) },
  );

  const api = new API();
  try {
    for (const moduleResolution of [ModuleResolutionKind.NodeNext, ModuleResolutionKind.Bundler]) {
      const resolver = api.createModuleResolver({
        moduleResolution,
        module: moduleResolution === ModuleResolutionKind.NodeNext ? ModuleKind.NodeNext : ModuleKind.Preserve,
      });
      for (const { specifier, commonJS, types } of entries) {
        const mode = commonJS ? ModuleKind.CommonJS : ModuleKind.ESNext;
        const { resolvedModule } = resolver.resolveModuleName(specifier, directory, mode);
        assert.ok(resolvedModule, `No declaration for ${specifier} (resolution ${moduleResolution})`);
        assert.equal(realpathSync(resolvedModule.resolvedFileName), realpathSync(types), specifier);
      }
    }
  } finally {
    api.close();
  }
}
