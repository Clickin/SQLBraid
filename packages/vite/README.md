# @sqlbraid/vite

A Vite plugin that lowers guarded SQLBraid SQL templates during the build.

```sh
pnpm add @sqlbraid/vite vite
pnpm add @sqlbraid/template
```

Add `sqlbraid()` to your list of Vite plugins. The plugin supports TypeScript and JavaScript. It keeps compiler diagnostics and source maps.

## Experimental SQL file imports

Use TypeScript 7.1.2 and the default SQLBraid template tag. Set `sqlbraid({ sqlFiles: true })` in the Vite plugin list.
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
  AND team_id = ${team}
  /*@braid if ${filter}*/
    AND name = ${name}
  /*@braid end*/
/*@braid end*/
```

Import the query factory and declare the row type. The mapper does not infer columns from SQL.

<!-- doc-snippet: skip -->

```ts
import users, { type Params } from "./users.sql";

const params: Params = { team: 1, filter: false, name: "Kim" };
const query = users<{ id: number }>(params);
```

Use only parameter names inside `${...}`. The mapper rejects JavaScript expressions.
All names are required, even in inactive branches. Use booleans for `if` and `when`.
Call the factory without arguments if the file has no parameters.

Run `tsc --noEmit --runExternalCode` only in trusted projects. This option lets TypeScript start the mapper process.
Vite supplies the runtime module. TypeScript does not install a Node.js loader.

See the [Vite integration guide](https://clickin.github.io/SQLBraid/latest/getting-started/vite/) and the [SQLBraid documentation](https://clickin.github.io/SQLBraid/).
