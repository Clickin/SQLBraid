import { createFilter, type Plugin } from "vite";
import {
  sourcePosition,
  transformSource,
  type CompileDiagnostic,
  type TransformSourceOptions,
  type TransformSourceResult,
} from "@sqlbraid/compiler";
import { sqlModule, SqlFileError } from "./sql-module.js";

/** Vite pre-transform options; include/exclude filtering applies before compiler work. */
export interface SqlBraidViteOptions extends TransformSourceOptions {
  /** Experimental .sql row factories for the TypeScript content mapper. */
  readonly sqlFiles?: boolean;
  readonly include?: FilterPattern;
  readonly exclude?: FilterPattern;
}

export type FilterPattern = string | RegExp | readonly (string | RegExp)[];

const SOURCE_EXTENSION = /\.(?:ts|tsx|js|jsx|mts|cts)$/u;
const OUTPUT_PATH = /(?:^|[\\/])(?:node_modules|dist|build|out|\.vite|coverage)(?:[\\/]|$)/u;
const GENERATED_PATH =
  /(?:^|[\\/])(?:generated|__generated__)(?:[\\/]|$)|\.(?:generated|gen)\.(?:ts|tsx|js|jsx|mts|cts)$/u;

function cleanId(id: string): string {
  return id.split(/[?#]/u, 1)[0] ?? id;
}

function shouldTransform(id: string, sqlFile: boolean): boolean {
  const fileName = cleanId(id);
  return (
    !fileName.startsWith("\0") &&
    (sqlFile || SOURCE_EXTENSION.test(fileName)) &&
    !/\.d\.(?:ts|mts|cts)$/u.test(fileName) &&
    !OUTPUT_PATH.test(fileName) &&
    !GENERATED_PATH.test(fileName)
  );
}

function diagnosticMessage(
  fileName: string,
  source: string,
  diagnostic: CompileDiagnostic,
): {
  readonly message: string;
  readonly loc: { readonly file: string; readonly line: number; readonly column: number };
} {
  const position = sourcePosition(source, diagnostic.range.start);
  return {
    message: `${diagnostic.code}: ${diagnostic.message} (${fileName}:${position.line + 1}:${position.character + 1})`,
    loc: { file: fileName, line: position.line + 1, column: position.character },
  };
}

/**
 * Vite pre-plugin for SQLBraid lowering. It preserves compiler diagnostics/maps and leaves TypeScript/JSX transpilation to Vite.
 */
export default function sqlbraid(options: SqlBraidViteOptions = {}): Plugin {
  const filter = createFilter(options.include, options.exclude);
  return {
    name: "sqlbraid",
    enforce: "pre",
    transform(source, id) {
      const sqlFile = options.sqlFiles === true && id.endsWith(".sql");
      if (!shouldTransform(id, sqlFile) || !filter(cleanId(id))) return null;
      if (sqlFile) {
        let module: string;
        try {
          module = sqlModule(source).source;
        } catch (error) {
          if (!(error instanceof SqlFileError)) throw error;
          return this.error(error.message, error.start);
        }
        const result = transformSource(module, id + ".js");
        const error = result.diagnostics.find((item) => item.severity === "error");
        if (error) this.error(error.message);
        return { code: result.code, map: null };
      }
      const result: TransformSourceResult = transformSource(source, cleanId(id), options);
      for (const diagnostic of result.diagnostics) {
        const report = { ...diagnosticMessage(cleanId(id), source, diagnostic), name: "SQLBraidDiagnostic" };
        if (diagnostic.severity === "warning") this.warn(report);
        else this.error(report);
      }
      if (result.code === source) return null;
      return {
        code: result.code,
        map:
          result.map === null
            ? null
            : {
                ...result.map,
                names: [...result.map.names],
                sources: [...result.map.sources],
                sourcesContent: result.map.sourcesContent === undefined ? undefined : [...result.map.sourcesContent],
              },
      };
    },
  };
}

export { transformSource } from "@sqlbraid/compiler";
export type { CompileDiagnostic, SourceMap, TransformSourceOptions, TransformSourceResult } from "@sqlbraid/compiler";
