import { parseTree, findNodeAtLocation, type Node } from "jsonc-parser";
import * as ts from "typescript/ast";
import { API, ScriptKind } from "typescript/sync";
import type { CodegenResult } from "@sqlbraid/codegen";
import type { RelationSnapshot } from "@sqlbraid/metadata";
import type { Location, LanguageServiceOptions, ToolingTarget } from "./types.js";
import type { GeneratedIndex, MetadataIndex, Range } from "./analysis-types.js";
import { evidenceKey, metadataEvidence, sourceRange, location } from "./lexical.js";

export function targetForRelation(
  relation: RelationSnapshot,
  options: LanguageServiceOptions,
): { readonly target: ToolingTarget; readonly model: NonNullable<CodegenResult["models"]>[number] } | undefined {
  const matches = (options.targets ?? []).flatMap((target) => {
    const model = target.generation?.models.find((candidate) => candidate.relationIdentity === relation.identity);
    return model ? [{ target, model }] : [];
  });
  if (!matches.length) return undefined;
  const keys = new Set(matches.map(({ model }) => evidenceKey(model)));
  return keys.size === 1 ? matches[0] : undefined;
}
export function generatedIndexes(options: LanguageServiceOptions, shared = options.api): readonly GeneratedIndex[] {
  const indexes: GeneratedIndex[] = [];
  const targets = options.targets?.filter(
    (target) => target.generatedSource && target.generatedSource === target.generation?.source,
  );
  if (!targets?.length) return indexes;
  using owned = shared ? undefined : new API();
  const api = shared ?? owned!;
  for (const target of targets) {
    if (!target.outFile || !target.generatedSource) continue;
    using retained = api.createSourceFile(target.outFile, target.generatedSource, {
      scriptKind: ScriptKind.TS,
    });
    const declarations = new Map<string, Range>();
    const properties = new Map<string, Range>();
    function visit(node: ts.Node): void {
      if (ts.isInterfaceDeclaration(node) && node.name) {
        declarations.set(node.name.text, sourceRange(node.name.getStart(), node.name.end));
        for (const member of node.members)
          if (ts.isPropertySignatureDeclaration(member) && member.name) {
            const name = ts.isStringLiteral(member.name) || ts.isIdentifier(member.name) ? member.name.text : undefined;
            if (name)
              properties.set(`${node.name.text}\0${name}`, sourceRange(member.name.getStart(), member.name.end));
          }
      }
      node.forEachChild(visit);
    }
    visit(retained.sourceFile);
    indexes.push({ target, declarations, properties });
  }
  return indexes;
}
function jsonRange(node: Node): Range {
  return sourceRange(node.offset, node.offset + node.length);
}

export function metadataIndex(target: ToolingTarget): MetadataIndex | undefined {
  if (!target.metadataPath || !target.metadataSource) return undefined;
  const root = parseTree(target.metadataSource);
  if (root?.type !== "object") return undefined;
  const relations = new Map<string, { readonly range: Range; readonly columns: ReadonlyMap<string, Range> }>();
  for (const property of findNodeAtLocation(root, ["relations"])?.children ?? []) {
    const relation = property.children?.[1];
    if (relation?.type !== "object") continue;
    const identity = findNodeAtLocation(relation, ["identity"])?.value;
    if (typeof identity !== "string") continue;
    const columns = new Map<string, Range>();
    for (const item of findNodeAtLocation(relation, ["columns"])?.children ?? []) {
      const name = findNodeAtLocation(item, ["name"])?.value;
      if (typeof name === "string") columns.set(name, jsonRange(item));
    }
    relations.set(identity, { range: jsonRange(relation), columns });
  }
  const routines = new Map<string, Range>();
  for (const property of findNodeAtLocation(root, ["routines"])?.children ?? []) {
    for (const item of property.children?.[1]?.children ?? []) {
      const identity = findNodeAtLocation(item, ["identity"])?.value;
      if (typeof identity === "string") routines.set(identity, jsonRange(item));
    }
  }
  return { target, relations, routines };
}
export function metadataRange(
  indexes: readonly MetadataIndex[],
  target: ToolingTarget,
  identity: string,
  column?: string,
  routine = false,
): Location | undefined {
  const index = indexes.find((candidate) => candidate.target === target);
  if (!index || !target.metadataPath || !target.metadataSource) return undefined;
  const entry = routine ? undefined : index.relations.get(identity);
  const range = routine ? index.routines.get(identity) : column ? entry?.columns.get(column) : entry?.range;
  return range ? location(target.metadataPath, target.metadataSource, range) : undefined;
}
export function generatedLocation(
  relation: RelationSnapshot,
  column: string | undefined,
  options: LanguageServiceOptions,
  indexes: readonly GeneratedIndex[],
): Location | undefined {
  const linked = targetForRelation(relation, options);
  if (!linked) return undefined;
  const candidates = (options.targets ?? []).flatMap((target) => {
    const model = target.generation?.models.find((candidate) => candidate.relationIdentity === relation.identity);
    const index = indexes.find((candidate) => candidate.target === target);
    return model && index ? [{ target, model, index }] : [];
  });
  if (candidates.length !== 1) return undefined;
  const current = candidates[0];
  if (!current) return undefined;
  const index = current.index;
  const name = column ? linked.model.rowName : linked.model.rowName;
  const range = column ? index.properties.get(`${name}\0${column}`) : index.declarations.get(name);
  return range && current.target.outFile
    ? location(current.target.outFile, current.target.generatedSource ?? "", range)
    : undefined;
}
export function targetMetadataLocation(
  relation: RelationSnapshot,
  column: string | undefined,
  options: LanguageServiceOptions,
  indexes: readonly MetadataIndex[],
): Location | undefined {
  for (const evidence of metadataEvidence(options))
    if (evidence.target) {
      const found = metadataRange(indexes, evidence.target, relation.identity, column);
      if (found) return found;
    }
  return undefined;
}
