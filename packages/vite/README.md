# @sqlbraid/vite

A Vite plugin that lowers guarded SQLBraid SQL templates during the build.

```sh
pnpm add @sqlbraid/vite vite
pnpm add @sqlbraid/template
```

Add `sqlbraid()` to your list of Vite plugins. The plugin supports TypeScript and JavaScript. It keeps compiler diagnostics and source maps.

## Experimental SQL file imports

Use TypeScript 7.1.2. Set `sqlbraid({ sqlFiles: true })` in the Vite plugin list.
Add this top-level field to `tsconfig.json`:

```json
{
  "contentMappers": [{ "package": "@sqlbraid/vite" }]
}
```

Write one row query in `users.sql`:

```sql
SELECT id FROM users
/*@braid where*/
  AND team_id = ${team: number}
  /*@braid if ${filter}*/
    AND name = ${name: string}
  /*@braid end*/
/*@braid end*/
```

Import the query factory and declare the row type. The mapper does not infer columns from SQL.

<!-- doc-snippet: skip -->

```ts
import users, { type Params } from "./users.sql";

const params: Params = { team: 1, filter: false };
const query = users<{ id: number }>(params);
```

Use `${name}` or add a type, as in `${name: string | null}`.
The mapper accepts `string`, `number`, `boolean`, `bigint`, `Date` and `Uint8Array`, with an optional `| null`.
A type applies to all uses of that name. The mapper rejects conflicting types and JavaScript expressions.
The annotations only affect TypeScript. They do not convert values or set database parameter types.

Use booleans for `if` and `when`. If `filter` is true, supply `name`. Otherwise, you can omit it.
For more than six conditions, the mapper requires all parameters to limit TypeScript type expansion.
Call the factory without arguments if the file has no parameters.

In a trusted workspace, enable external code in the TypeScript language server.
Use Go to Definition on a parameter in TypeScript to find its first occurrence in the SQL file.
Hover over any occurrence in SQL to see the type. For setup and troubleshooting, see [Import SQL files](https://clickin.github.io/SQLBraid/latest/getting-started/sql-files/).

Run `tsc --noEmit --runExternalCode` only in trusted projects. This option lets TypeScript start the mapper process.
Vite uses `dialect` and `limits.maxNestingDepth` to parse SQL files. For a non-default dialect, install its SQLBraid package. The generated module imports its `sql` tag. Use inline templates for custom dialects.
The TypeScript mapper does not read the Vite configuration. It uses PostgreSQL lexical rules and the default nesting limit. It can report errors for SQL that Vite accepts.

Vite supplies the runtime module. TypeScript does not install a Node.js loader.

See the [Vite integration guide](https://clickin.github.io/SQLBraid/latest/getting-started/vite/) and the [SQLBraid documentation](https://clickin.github.io/SQLBraid/).
