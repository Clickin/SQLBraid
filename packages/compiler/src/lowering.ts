import * as ts from "typescript/ast";
import { SignatureKind, TypeFormatFlags, type Checker, type Type } from "typescript/sync";
import type { TemplateNode } from "@sqlbraid/core";
import { hasGuard, mappedRowsCall } from "./discovery.js";
import type {
  CompileDiagnostic,
  DiscoveredQuery,
  SourceAnalysisResult,
  SourceRange,
  SourceMapOrigin,
} from "./types.js";

function typeArgumentsOf(type: Type, checker: Checker): readonly Type[] {
  const args = type.getAliasTypeArguments();
  return args.length ? args : type.isTypeReference() ? checker.getTypeArguments(type) : [];
}

export function mappedRowType(node: ts.TaggedTemplateExpression, checker: Checker): string | undefined {
  const candidates: Type[] = [checker.getTypeAtLocation(node)];
  const tagType = checker.getTypeAtLocation(node.tag);
  const signature = checker.getSignaturesOfType(tagType, SignatureKind.Call)[0];
  if (signature) candidates.push(checker.getReturnTypeOfSignature(signature));
  for (const candidate of candidates) {
    const argumentsOfType = typeArgumentsOf(candidate, checker);
    if (argumentsOfType.length === 1)
      return checker.typeToString(argumentsOfType[0], node, TypeFormatFlags.NoTruncation);
    if (argumentsOfType.length < 2) continue;
    const first = checker.typeToString(argumentsOfType[0], node, TypeFormatFlags.NoTruncation);
    const second = checker.typeToString(argumentsOfType[1], node, TypeFormatFlags.NoTruncation);
    if (second === '"rows"') return first;
    if (first === '"rows"') return second;
  }
  return undefined;
}

export function queryNodeFor(
  sourceFile: ts.SourceFile,
  target: DiscoveredQuery,
): ts.TaggedTemplateExpression | undefined {
  let found: ts.TaggedTemplateExpression | undefined;
  function visit(node: ts.Node): void {
    if (found || !ts.isTaggedTemplateExpression(node)) {
      if (!found) node.forEachChild(visit);
      return;
    }
    if (node.getStart() === target.range.start && node.end === target.range.end) found = node;
  }
  visit(sourceFile);
  return found;
}

export function hasMappedRowsTag(sourceFile: ts.SourceFile): boolean {
  let found = false;
  function visit(node: ts.Node): void {
    if (found) return;
    if (ts.isTaggedTemplateExpression(node) && mappedRowsCall(node.tag)) {
      found = true;
      return;
    }
    node.forEachChild(visit);
  }
  visit(sourceFile);
  return found;
}

interface NameAllocator {
  fresh(base: string): string;
}

function createNameAllocator(sourceFile: ts.SourceFile): NameAllocator {
  const used = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node)) used.add(node.text);
    node.forEachChild(visit);
  }
  visit(sourceFile);
  return {
    fresh(base: string): string {
      let candidate = base;
      let suffix = 0;
      while (used.has(candidate)) {
        suffix += 1;
        candidate = `${base}_${suffix}`;
      }
      used.add(candidate);
      return candidate;
    },
  };
}

function expressionNodesFor(template: ts.TemplateLiteral): readonly ts.Expression[] {
  return ts.isTemplateExpression(template) ? template.templateSpans.map((span) => span.expression) : [];
}

function topLevelAwaitOrYield(node: ts.Expression): boolean {
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return true;
  if (ts.isFunctionLike(node)) return false;
  let found = false;
  function visit(current: ts.Node): void {
    if (current !== node && ts.isFunctionLike(current)) return;
    if (ts.isAwaitExpression(current) || ts.isYieldExpression(current)) {
      found = true;
      return;
    }
    current.forEachChild(visit);
  }
  visit(node);
  return found;
}

interface SourceChunk extends SourceMapOrigin {
  readonly kind: "source" | "binding" | "helper";
}

export interface LoweredSource {
  readonly sourceText: string;
  readonly diagnostics: readonly CompileDiagnostic[];
  readonly origins: readonly SourceMapOrigin[];
  readonly chunks: readonly SourceChunk[];
}

function prefixInsertionOffset(file: ts.SourceFile): number {
  let offset = file.text.startsWith("#!") ? (file.text.match(/^#![^\r\n]*/u)?.[0].length ?? 0) : 0;
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    offset = statement.end;
  }
  if (!offset) return 0;
  for (const comment of ts.getTrailingCommentRanges(file.text, offset) ?? []) offset = comment.end;
  while (offset < file.text.length && /\s/u.test(file.text[offset]!)) offset++;
  return offset;
}

/** Copy application expressions by AST range. Only JSON literals carry SQL into the generated program. */
export function lowerSourceFile(
  file: ts.SourceFile,
  discovered: SourceAnalysisResult,
  mode: "runtime" | "checker",
): LoweredSource {
  const diagnostics = [...discovered.diagnostics];
  const origins: SourceMapOrigin[] = [];
  const chunks: SourceChunk[] = [];
  const guarded = discovered.queries.filter((query) => hasGuard(query.ir.nodes));
  if (!guarded.length) return { sourceText: file.text, diagnostics, origins, chunks };
  const names = createNameAllocator(file);
  const capture = names.fresh("__sqlbraidCapture");
  const check = names.fresh("__sqlbraidAssertCondition");
  const runtime = mode === "runtime";
  let sourceText = "";
  function append(text: string, range: SourceRange, kind: SourceChunk["kind"] = "helper") {
    if (!text) return;
    const generatedStart = sourceText.length;
    sourceText += text;
    chunks.push({
      generatedStart,
      generatedEnd: sourceText.length,
      sourceStart: range.start,
      sourceEnd: range.end,
      kind,
    });
  }
  const nodes = new Map<number, ts.TaggedTemplateExpression>();
  function visit(node: ts.Node) {
    if (ts.isTaggedTemplateExpression(node)) nodes.set(node.getStart(), node);
    node.forEachChild(visit);
  }
  visit(file);
  const queries = guarded.filter((query) => {
    const node = nodes.get(query.range.start)!;
    if (!expressionNodesFor(node.template).some(topLevelAwaitOrYield)) return true;
    diagnostics.push({
      code: "BRAID_ASYNC_CONTEXT",
      message: "Guarded templates cannot be lowered in an await/yield expression context.",
      severity: "error",
      range: query.templateRange,
    });
    return false;
  });
  if (!queries.length) return { sourceText: file.text, diagnostics, origins, chunks };
  let next = 0;
  function copy(start: number, end: number, binding = false) {
    while (next < queries.length && queries[next].range.start < end) {
      const query = queries[next++];
      append(file.text.slice(start, query.range.start), { start, end: query.range.start }, "source");
      lower(query);
      start = query.range.end;
    }
    append(file.text.slice(start, end), { start, end }, binding ? "binding" : "source");
  }
  function lower(query: DiscoveredQuery) {
    const { range, ir } = query;
    const node = nodes.get(range.start)!;
    const generatedStart = sourceText.length;
    const values = names.fresh("__sqlbraidValues");
    const read = names.fresh("__sqlbraidRead");
    const seen = names.fresh("__sqlbraidEvaluated");
    const write = (text: string) => append(text, range);
    const callType =
      query.declaredResultKind === "call" && node.typeArguments?.length === 1
        ? node.typeArguments[0].getText()
        : undefined;
    write(capture + (callType ? "<" + callType + ', "call">' : "") + "(");
    copy(node.tag.getStart(), callType ? node.tag.end : node.template.getStart());
    write(
      ", Object.freeze(Object.defineProperty(" +
        JSON.stringify(query.strings) +
        ', "raw", {value: Object.freeze(' +
        JSON.stringify(query.rawStrings) +
        ")})), " +
        values +
        " => {\n",
    );
    if (runtime) {
      write(`const ${seen} = new globalThis.Set();\nconst ${read} = (index, thunk) => {
if (!${seen}.has(index)) { ${values}[index] = thunk(); ${seen}.add(index); }
return ${values}[index];
};\n`);
    }
    function expression(index: number) {
      const binding = query.bindings[index].range;
      if (runtime) write(`${read}(${index}, () => (`);
      copy(binding.start, binding.end, true);
      if (runtime) write("))");
    }
    function branch(index: number, children: readonly TemplateNode[]) {
      write(runtime ? `if (${check}(` : "if (");
      expression(index);
      write(runtime ? ")) {\n" : `) {\n${values}[${index}] = true;\n`);
      statements(children);
      write("}");
    }
    function statements(items: readonly TemplateNode[]) {
      for (const item of items) {
        if (item.kind === "bind") {
          if (!runtime) write(`${values}[${item.interpolation}] = (`);
          expression(item.interpolation);
          write(runtime ? ";\n" : ");\n");
        } else if (item.kind === "if") {
          branch(item.condition, item.children);
          if (!runtime) write(` else { ${values}[${item.condition}] = false; }`);
          write("\n");
        } else if (item.kind === "choose") {
          for (const [index, when] of item.whens.entries()) {
            if (index) write(" else ");
            branch(when.condition, when.children);
          }
          if (item.otherwise) {
            write(" else {\n");
            statements(item.otherwise);
            write("}");
          }
          write("\n");
        } else if (item.kind === "trim") statements(item.children);
      }
    }
    statements(ir.nodes);
    write("}, " + JSON.stringify(ir) + ")");
    origins.push({ generatedStart, generatedEnd: sourceText.length, sourceStart: range.start, sourceEnd: range.end });
  }
  const offset = prefixInsertionOffset(file);
  copy(0, offset);
  const separator = offset && !/[\r\n]/u.test(file.text[offset - 1]) ? "\n" : "";
  const condition = runtime ? `, assertDirectiveCondition as ${check}` : "";
  append(`${separator}import { capture as ${capture}${condition} } from "@sqlbraid/template";\n`, {
    start: offset,
    end: offset,
  });
  copy(offset, file.text.length);
  return { sourceText, diagnostics, origins, chunks };
}
