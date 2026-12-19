---
title: Import SQL files
description: Check named parameters in a SQL file with TypeScript 7.1 and load the query with Vite.
---

Use this experimental feature for one row query per file.
Use [inline templates](/SQLBraid/getting-started/vite/) instead if you need JavaScript expressions or a query-bound schema.

## Set up TypeScript and Vite

Use Node.js 22.18.0 or later. TypeScript starts a content mapper for type checks. Vite supplies the module at runtime.
Add `contentMappers` at the top level, outside `compilerOptions`.

```sh
pnpm add @sqlbraid/template
pnpm add -D typescript@7.1.2 vite@8 @sqlbraid/vite
```

**vite.config.ts**

```ts
import { defineConfig } from "vite";
import sqlbraid from "@sqlbraid/vite";

export default defineConfig({ plugins: [sqlbraid({ sqlFiles: true })] });
```

Vite parses SQL files with `dialect` and `limits.maxNestingDepth`. For a non-default dialect, install its SQLBraid package. The generated module imports its `sql` tag. Use inline templates for custom dialects.

The TypeScript mapper does not read the Vite configuration. It uses PostgreSQL lexical rules and the default nesting limit. It can report errors for SQL that Vite accepts.

**tsconfig.json**

```json
{
  "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "strict": true },
  "contentMappers": [{ "package": "@sqlbraid/vite" }]
}
```

## Write a query and call it

Save both files in the same directory. Declare the row type in TypeScript. The mapper does not infer columns from SQL.

**users.sql**

```sql
SELECT id, name FROM users
/*@braid where*/
  AND team_id = ${team: number}
  /*@braid if ${filter}*/
    AND name = ${name: string}
  /*@braid end*/
/*@braid end*/
```

**main.ts**

<!-- doc-snippet: skip -->

```ts
import users, { type Params } from "./users.sql";

type User = { id: string; name: string };
const team: Params = { team: 1, filter: false };
const allNames = users<User>(team);
const oneName = users<User>({ team: 1, filter: true, name: "Ada" });
```

With `filter: false`, the factory does not read `name`. With `filter: true`, TypeScript requires it.
Pass the resulting query to `db.all()` in your application.

## Check the files

Run this command only in a trusted project. It lets TypeScript execute the mapper package.

```sh
pnpm exec tsc --noEmit --runExternalCode
```

Remove `name: "Ada"` from the second call. TypeScript reports the missing parameter at the call.
Restore the argument. In a trusted workspace, enable external code in the TypeScript 7.1 language server.
Use Go to Definition on `team` in the object. Hover over the name in SQL to see its type.

## Parameter rules

- Use `${id}` or `${id: number}`. One annotation applies to every occurrence.
- Use `string`, `number`, `boolean`, `bigint`, `Date` or `Uint8Array`. Add `| null` for nullable values.
- Use booleans for `if` and `when`. With more than six conditions, supply all parameters.
- Call a factory that has no parameters without arguments.

Annotations do not convert values or select a database type. The factory binds values, not SQL fragments.

## Troubleshooting

| Symptom                               | Action                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| TypeScript cannot find the SQL module | Check the workspace TypeScript version, the mapper entry and permission to run external code. |
| Vite returns a string                 | Remove `?raw` from the import. Check `sqlFiles: true`.                                        |
| Conflicting types                     | Correct the highlighted name or remove the second annotation.                                 |
| Node.js cannot load the file          | Build with Vite first. The mapper is not a Node.js loader.                                    |
