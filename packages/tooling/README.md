# @sqlbraid/tooling

Shared Node-first utilities for the SQLBraid CLI and language server.

```sh
pnpm add @sqlbraid/tooling
```

This package gives workspace tracking, configuration and SQL-aware language features, such as hover and completion, to tools. It does not execute queries.

## Upgrade to 2.0

Use version 2 of `@sqlbraid/compiler` with this package.
The tooling uses TypeScript 7.1.2 to read generated model declarations and metadata locations.
The workspace sends unsaved files to the native compiler for tag discovery.
Call `workspace.dispose()` when you finish. It closes the project context and clears the workspace caches.
See the [compiler upgrade notes](../compiler/README.md#upgrade-to-20).

See the [SQLBraid documentation](https://clickin.github.io/SQLBraid/) for details.
