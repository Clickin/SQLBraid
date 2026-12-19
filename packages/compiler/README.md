# @sqlbraid/compiler

Compiler APIs for analyzing and lowering SQLBraid tagged templates.

```sh
pnpm add @sqlbraid/compiler
pnpm add @sqlbraid/template
```

Use this package in build tools or custom pipelines. It lowers structural directives and generates diagnostics and source maps. If you use Vite, use `@sqlbraid/vite`.
For Webpack, Rspack or Next.js, use [`@sqlbraid/webpack`](../webpack/README.md).

## Upgrade to 2.0

Project configuration and source diagnostics now use TypeScript 7.1.2. Install its native binary for the host platform.
Remove `baseUrl` from `tsconfig.json`. Start relative `paths` entries with `./` or `../`.
Check side-effect imports. TypeScript 7 reports missing modules by default.

Use `typescript/ast` for syntax nodes and `typescript/sync` for programs, checkers and compiler options.
The compiler accepts `RawCompilerOptions`. The minimum emit target is ES2015.
Use the source file and checker from the same context.

Dispose of each source or project context after use. By default, the context owns a native compiler process.
If you pass an `api` instance, the context releases only its snapshot. Close the API after you dispose of all its contexts.

```ts
import { createSourceContext, discoverQueries } from "@sqlbraid/compiler";

const source = "import { sql } from '@sqlbraid/template'; export const q = sql.rows\`SELECT 1\`;";
using context = createSourceContext(source, "query.ts", {});
const result = discoverQueries(source, "query.ts", {
  sourceFile: context.sourceFile,
  typeChecker: context.checker,
});
```

For unsaved files, pass a map of file paths to source text in `createProjectContext(projectFile, { sources })`.
The compiler reads the map before it reads files on disk.
For SQL file imports, use the [Vite content mapper](../vite/README.md) with TypeScript 7.1.

See the [SQLBraid documentation](https://clickin.github.io/SQLBraid/) for details.
