import remapping from "@jridgewell/remapping";
import { loweringMap } from "./source-map.js";
import {
  API,
  flattenDiagnosticMessage,
  ModuleKind,
  ModuleResolutionKind,
  type RawCompilerOptions,
} from "typescript/sync";
import { createFileSystemLayer } from "typescript/fs";
import { dirname, resolve } from "node:path";
import { compilerOptionsFor, defaultCompilerOptions, discoverQueries, sourceContextFor } from "./discovery.js";
import { hasMappedRowsTag, lowerSourceFile, mappedRowType, queryNodeFor } from "./lowering.js";
import type {
  CompileDiagnostic,
  DetailedCheckResult,
  OverlayOptions,
  OverlayQueryType,
  SourceRange,
  TypeScriptCheckOptions,
  TypeScriptProjectContext,
  TypeScriptSourceContext,
  VirtualTypeScriptOverlay,
} from "./types.js";
import type { LoweredSource } from "./lowering.js";

/** Build a checker/runtime overlay with inferred row types and lowered virtual source. */
export function createVirtualOverlay(
  sourceText: string,
  fileName: string,
  options: OverlayOptions,
): VirtualTypeScriptOverlay {
  const compilerOptions = compilerOptionsFor(options);
  let { sourceFile, typeChecker } = sourceContextFor(sourceText, fileName, options);
  using context =
    !typeChecker && hasMappedRowsTag(sourceFile) ? createSourceContext(sourceText, fileName, options) : undefined;
  if (context) {
    sourceFile = context.sourceFile;
    typeChecker = context.checker;
  }
  const discovered = discoverQueries(sourceText, fileName, {
    ...options,
    compilerOptions,
    sourceFile,
    api: context?.api ?? options.api,
    typeChecker,
  });
  const queryTypes: OverlayQueryType[] = discovered.queries.map((query) => {
    const node = queryNodeFor(sourceFile, query);
    return {
      range: query.range,
      rowType:
        query.declaredRowType ??
        (query.mappedRow && typeChecker && node
          ? (mappedRowType(node, typeChecker) ?? "unknown")
          : query.declaredResultKind === "command"
            ? 'import("@sqlbraid/core").CommandResult'
            : "unknown"),
      resultKind: query.declaredResultKind,
    };
  });
  const transformed = lowerSourceFile(sourceFile, discovered, "runtime");
  return {
    sourceFileName: fileName,
    sourceText,
    virtualSourceText: transformed.sourceText,
    queryTypes,
    diagnostics: transformed.diagnostics,
  };
}

function nativeSnapshot(
  api: API,
  rootFiles: readonly string[],
  options: RawCompilerOptions,
  sources: ReadonlyMap<string, string>,
) {
  const { baseUrl, paths, ...rest } = options;
  const base =
    baseUrl ??
    ("pathsBasePath" in options && typeof options.pathsBasePath === "string"
      ? options.pathsBasePath
      : options.configFilePath
        ? dirname(options.configFilePath)
        : process.cwd());
  const compilerOptions = {
    ...rest,
    paths:
      paths &&
      Object.fromEntries(
        Object.entries(paths).map(([key, values]) => [key, values.map((value) => resolve(base, value))]),
      ),
  };
  return api.createSnapshot({
    fileSystem: createFileSystemLayer([...sources]),
    createPrograms: [{ rootFiles, compilerOptions }],
  });
}

function mapGeneratedRange(record: FileRecord, start: number, end: number): SourceRange {
  const chunk = record.lowered.chunks.find((item) => start >= item.generatedStart && start < item.generatedEnd);
  if (!chunk) return { start: record.sourceText.length, end: record.sourceText.length };
  if (chunk.kind === "helper") return { start: chunk.sourceStart, end: chunk.sourceEnd };
  const delta = chunk.sourceStart - chunk.generatedStart;
  return { start: start + delta, end: Math.min(end + delta, chunk.sourceEnd) };
}

interface FileRecord {
  readonly fileName: string;
  readonly sourceText: string;
  readonly lowered: LoweredSource;
}

function addDiagnostic(output: CompileDiagnostic[], seen: Set<string>, diagnostic: CompileDiagnostic): void {
  const key = `${diagnostic.code}:${diagnostic.range.start}:${diagnostic.range.end}:${diagnostic.message}`;
  if (seen.has(key)) return;
  seen.add(key);
  output.push(diagnostic);
}

function programDiagnostics(
  context: TypeScriptSourceContext | TypeScriptProjectContext,
  records: readonly FileRecord[],
  overlay: boolean,
): readonly CompileDiagnostic[] {
  const files = new Map(records.map((record) => [resolve(record.fileName), record]));
  const options = context.compilerOptions;
  const changed = overlay && records.some((record) => record.lowered.chunks.length > 0);
  using snapshot = changed
    ? nativeSnapshot(
        context.api,
        [...files.keys()],
        options,
        new Map([...files].map(([path, record]) => [path, record.lowered.sourceText])),
      )
    : undefined;
  const program = snapshot?.operation.createdPrograms[0] ?? context.program;
  const diagnostics: CompileDiagnostic[] = [];
  const seen = new Set<string>();
  for (const diagnostic of [
    ...program.getProgramDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSemanticDiagnostics(),
    ...(options.declaration || options.composite ? program.getDeclarationDiagnostics() : []),
  ]) {
    const record = diagnostic.fileName && files.get(resolve(diagnostic.fileName));
    if (diagnostic.fileName && !record) continue;
    const start = Math.max(0, diagnostic.pos);
    const end = Math.max(start, diagnostic.end);
    addDiagnostic(diagnostics, seen, {
      code: `TS${diagnostic.code}`,
      message: flattenDiagnosticMessage(diagnostic, " "),
      severity: "error",
      range:
        record && overlay && record.sourceText !== record.lowered.sourceText
          ? mapGeneratedRange(record, start, end)
          : { start, end },
    });
  }
  return diagnostics;
}

function braidDiagnostics(records: readonly FileRecord[]): readonly CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const seen = new Set<string>();
  for (const record of records)
    for (const diagnostic of record.lowered.diagnostics) addDiagnostic(diagnostics, seen, diagnostic);
  return diagnostics;
}

function sameDiagnosticSource(left: CompileDiagnostic, right: CompileDiagnostic): boolean {
  if (left.code !== right.code || left.message !== right.message || left.severity !== right.severity) return false;
  if (left.range.start === right.range.start && left.range.end === right.range.end) return true;
  const leftContainsRight = left.range.start <= right.range.start && left.range.end >= right.range.end;
  const rightContainsLeft = right.range.start <= left.range.start && right.range.end >= left.range.end;
  return (
    (leftContainsRight || rightContainsLeft) &&
    (left.range.start === right.range.start || left.range.end === right.range.end)
  );
}

function overlayOnlyDiagnostics(
  overlay: readonly CompileDiagnostic[],
  native: readonly CompileDiagnostic[],
): readonly CompileDiagnostic[] {
  const unmatchedNative = [...native];
  const only: CompileDiagnostic[] = [];
  for (const diagnostic of overlay) {
    const match = unmatchedNative
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate }) => sameDiagnosticSource(diagnostic, candidate))
      .toSorted((left, right) => {
        const leftWidth = left.candidate.range.end - left.candidate.range.start;
        const rightWidth = right.candidate.range.end - right.candidate.range.start;
        const diagnosticWidth = diagnostic.range.end - diagnostic.range.start;
        return (
          Math.abs(leftWidth - diagnosticWidth) - Math.abs(rightWidth - diagnosticWidth) ||
          left.candidate.range.start - right.candidate.range.start ||
          left.candidate.range.end - right.candidate.range.end
        );
      })[0];
    if (!match) {
      only.push(diagnostic);
      continue;
    }
    unmatchedNative.splice(match.index, 1);
  }
  return only;
}

/** Create an in-memory TypeScript program for one source file and its mapped diagnostics. */
export function createSourceContext(
  sourceText: string,
  fileName: string,
  options: TypeScriptCheckOptions,
): TypeScriptSourceContext {
  const compilerOptions = compilerOptionsFor(options);
  const api = options.api ?? new API();
  let snapshot: ReturnType<typeof nativeSnapshot> | undefined;
  try {
    const path = resolve(fileName);
    snapshot = nativeSnapshot(api, [path], compilerOptions, new Map([[path, sourceText]]));
    const program = snapshot.operation.createdPrograms[0];
    const sourceFile = program.getSourceFile(path);
    if (!sourceFile) throw new Error(`TypeScript did not load ${path}.`);
    return {
      api,
      compilerOptions,
      program,
      sourceFile,
      checker: program.getProject().checker,
      [Symbol.dispose]: () => (options.api ? snapshot?.dispose() : api.close()),
    };
  } catch (error) {
    if (options.api) snapshot?.dispose();
    else api.close();
    throw error;
  }
}

function checkRecord(context: TypeScriptSourceContext, options: TypeScriptCheckOptions): FileRecord {
  const { sourceFile, compilerOptions, checker } = context;
  const { fileName, text: sourceText } = sourceFile;
  const discovered = discoverQueries(sourceText, fileName, {
    ...options,
    compilerOptions,
    sourceFile,
    api: context.api,
    typeChecker: checker,
  });
  return { fileName, sourceText, lowered: lowerSourceFile(sourceFile, discovered, "checker") };
}

/** Check one source file using both native TypeScript and the lowered overlay. */
export function checkSource(
  sourceText: string,
  fileName: string,
  options: TypeScriptCheckOptions,
): readonly CompileDiagnostic[] {
  using context = createSourceContext(sourceText, fileName, options);
  const record = checkRecord(context, options);
  return [...record.lowered.diagnostics, ...programDiagnostics(context, [record], true)];
}

/** Return separated native, overlay, Braid, and overlay-only diagnostics for one source file. */
export function checkSourceDetailed(
  sourceText: string,
  fileName: string,
  options: TypeScriptCheckOptions,
): DetailedCheckResult {
  using context = createSourceContext(sourceText, fileName, options);
  const record = checkRecord(context, options);
  const braid = record.lowered.diagnostics;
  const native = programDiagnostics(context, [record], false);
  const overlay = record.lowered.chunks.length ? programDiagnostics(context, [record], true) : native;
  return {
    braidDiagnostics: braid,
    nativeTypeScriptDiagnostics: native,
    overlayTypeScriptDiagnostics: overlay,
    overlayOnlyDiagnostics: overlayOnlyDiagnostics(overlay, native),
  };
}

function readProject(api: API, projectFile: string) {
  const parsed = api.parseConfigFile(resolve(projectFile));
  if (parsed.errors?.length) {
    throw new Error(
      parsed.errors.map((error) => `TS${error.code}: ${flattenDiagnosticMessage(error, " ")}`).join("\n"),
    );
  }
  return { compilerOptions: parsed.options as RawCompilerOptions, fileNames: parsed.fileNames };
}

/** Load a tsconfig-backed project context; project files are read through TypeScript's normal config rules. */
export function createProjectContext(
  projectFile: string,
  options: Pick<TypeScriptCheckOptions, "compilerOptions" | "api"> & {
    readonly sources?: ReadonlyMap<string, string>;
  } = {},
): TypeScriptProjectContext {
  const api = options.api ?? new API();
  let snapshot: ReturnType<typeof nativeSnapshot> | undefined;
  try {
    const parsed = readProject(api, projectFile);
    const compilerOptions = { ...parsed.compilerOptions, ...options.compilerOptions };
    const sources = new Map<string, string>();
    for (const [name, text] of options.sources ?? []) sources.set(resolve(name), text);
    const fileNames = [...new Set([...parsed.fileNames.map((name) => resolve(name)), ...sources.keys()])];
    snapshot = nativeSnapshot(api, fileNames, compilerOptions, sources);
    const program = snapshot.operation.createdPrograms[0];
    return {
      api,
      projectFile: resolve(projectFile),
      compilerOptions,
      fileNames,
      program,
      checker: program.getProject().checker,
      [Symbol.dispose]: () => (options.api ? snapshot?.dispose() : api.close()),
    };
  } catch (error) {
    if (options.api) snapshot?.dispose();
    else api.close();
    throw error;
  }
}

/** Check every project source through the lowered virtual program; config failures become diagnostics. */
export function checkProject(projectFile: string, options: TypeScriptCheckOptions = {}): readonly CompileDiagnostic[] {
  try {
    using context = createProjectContext(projectFile, options);
    const records: FileRecord[] = [];
    for (const fileName of context.fileNames) {
      const sourceFile = context.program.getSourceFile(fileName);
      const sourceText = sourceFile?.text;
      if (sourceText === undefined || !sourceFile) continue;
      const fileOptions = {
        ...options,
        compilerOptions: context.compilerOptions,
        sourceFile,
        api: context.api,
        typeChecker: context.checker,
      };
      const discovered = discoverQueries(sourceText, fileName, fileOptions);
      const lowered = lowerSourceFile(sourceFile, discovered, "checker");
      records.push({ fileName, sourceText, lowered });
    }
    return [...braidDiagnostics(records), ...programDiagnostics(context, records, true)];
  } catch (error) {
    return [
      {
        code: "BRAID_PROJECT_CONFIG",
        message: error instanceof Error ? error.message : String(error),
        severity: "error",
        range: { start: 0, end: 0 },
      },
    ];
  }
}

/** Emit transpiled JavaScript after SQLBraid lowering; Vite users should let Vite own this transpilation step. */
export function emitSource(
  sourceText: string,
  fileName: string,
  options: OverlayOptions,
): {
  readonly outputText: string;
  readonly sourceMapText?: string;
  readonly diagnostics: readonly CompileDiagnostic[];
} {
  const provided = options.compilerOptions;
  const module = provided?.module ?? ModuleKind.NodeNext;
  const compilerOptions: RawCompilerOptions = {
    ...defaultCompilerOptions(),
    module,
    moduleResolution:
      module === ModuleKind.NodeNext
        ? ModuleResolutionKind.NodeNext
        : module === ModuleKind.Node16
          ? ModuleResolutionKind.Node16
          : ModuleResolutionKind.Bundler,
    ...provided,
    sourceMap: provided?.inlineSourceMap || (provided?.sourceMap ?? true),
    inlineSourceMap: false,
    noEmit: false,
  };
  using context = createSourceContext(sourceText, fileName, { ...options, compilerOptions });
  const { sourceFile, checker } = context;
  const discovered = discoverQueries(sourceText, fileName, {
    ...options,
    compilerOptions,
    sourceFile,
    api: context.api,
    typeChecker: checker,
  });
  const lowered = lowerSourceFile(sourceFile, discovered, "runtime");
  const path = resolve(fileName);
  using snapshot = lowered.chunks.length
    ? nativeSnapshot(context.api, [path], compilerOptions, new Map([[path, lowered.sourceText]]))
    : undefined;
  const program = snapshot?.operation.createdPrograms[0] ?? context.program;
  const emitted = program.getJavaScriptEmit([path]);
  const record = { fileName, sourceText, lowered };
  const diagnostics = [...lowered.diagnostics];
  for (const diagnostic of emitted.diagnostics) {
    if (diagnostic.fileName && resolve(diagnostic.fileName) !== path) continue;
    const start = Math.max(0, diagnostic.pos);
    const end = Math.max(start, diagnostic.end);
    diagnostics.push({
      code: `TS${diagnostic.code}`,
      message: flattenDiagnosticMessage(diagnostic, " "),
      severity: "error",
      range: diagnostic.fileName && lowered.chunks.length ? mapGeneratedRange(record, start, end) : { start, end },
    });
  }
  let outputText = "";
  let sourceMapText: string | undefined;
  for (const [name, output] of emitted.outputFiles) {
    if (name.endsWith(".map")) sourceMapText = output.text;
    else outputText = output.text;
  }
  if (sourceMapText) {
    const map = loweringMap(lowered, sourceText, fileName);
    if (map) {
      const composed = remapping([JSON.parse(sourceMapText), map], () => null, {
        excludeContent: !compilerOptions.inlineSources,
      });
      sourceMapText = JSON.stringify({ ...composed, x_sqlbraid_origins: lowered.origins });
    }
    if (provided?.inlineSourceMap) {
      outputText = outputText.replace(
        /\/\/# sourceMappingURL=[^\n]*$/u,
        "//# sourceMappingURL=data:application/json;base64," + Buffer.from(sourceMapText).toString("base64"),
      );
      sourceMapText = undefined;
    }
  }
  return { outputText, ...(sourceMapText ? { sourceMapText } : {}), diagnostics };
}

/** Convert a source offset to zero-based line/character coordinates, clamping out-of-range offsets. */
export function sourcePosition(
  sourceText: string,
  offset: number,
): { readonly line: number; readonly character: number } {
  const safeOffset = Math.max(0, Math.min(offset, sourceText.length));
  const prefix = sourceText.slice(0, safeOffset);
  const lines = prefix.split(/\r\n|\r|\n/u);
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
}
