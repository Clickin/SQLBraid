import { GenMapping, addSegment, setSourceContent, toEncodedMap } from "@jridgewell/gen-mapping";
import { discoverQueries, sourceContextFor } from "./discovery.js";
import { lowerSourceFile, type LoweredSource } from "./lowering.js";
import type { SourceMap, SourceMapOrigin, TransformSourceOptions, TransformSourceResult } from "./types.js";

interface MappingPoint {
  readonly generatedOffset: number;
  readonly sourceOffset: number;
}

function lineStarts(text: string): readonly number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function positionAt(
  text: string,
  starts: readonly number[],
  offset: number,
): { readonly line: number; readonly column: number } {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  let low = 0;
  let high = starts.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle] <= safeOffset) low = middle;
    else high = middle;
  }
  return { line: low, column: safeOffset - starts[low] };
}

function addChunkLinePoints(
  points: MappingPoint[],
  generatedText: string,
  generatedStart: number,
  sourceText: string,
  sourceStart: number,
  exactSourceLines = true,
): void {
  points.push({ generatedOffset: generatedStart, sourceOffset: sourceStart });
  for (let index = 0; index < generatedText.length; index += 1) {
    if (generatedText[index] === "\n") {
      points.push({
        generatedOffset: generatedStart + index + 1,
        sourceOffset: exactSourceLines ? Math.min(sourceText.length, sourceStart + index + 1) : sourceStart,
      });
    }
  }
}

function sourceMapFor(
  generatedText: string,
  sourceText: string,
  fileName: string,
  points: readonly MappingPoint[],
  origins: readonly SourceMapOrigin[],
): SourceMap {
  const generatedStarts = lineStarts(generatedText);
  const sourceStarts = lineStarts(sourceText);
  const byLine = new Map<number, MappingPoint[]>();
  const sorted = [...points]
    .filter((point) => point.generatedOffset >= 0 && point.generatedOffset <= generatedText.length)
    .toSorted((left, right) => left.generatedOffset - right.generatedOffset || left.sourceOffset - right.sourceOffset);
  for (const point of sorted) {
    const location = positionAt(generatedText, generatedStarts, point.generatedOffset);
    const linePoints = byLine.get(location.line) ?? [];
    const previous = linePoints.at(-1);
    if (previous?.generatedOffset === point.generatedOffset) {
      linePoints[linePoints.length - 1] = point;
    } else linePoints.push(point);
    byLine.set(location.line, linePoints);
  }
  const generator = new GenMapping({ file: fileName });
  setSourceContent(generator, fileName, sourceText);
  for (const [generatedLine, entries] of byLine) {
    const generatedLineStart = generatedStarts[generatedLine] ?? generatedText.length;
    for (const point of entries) {
      const original = positionAt(sourceText, sourceStarts, point.sourceOffset);
      addSegment(
        generator,
        generatedLine,
        point.generatedOffset - generatedLineStart,
        fileName,
        original.line,
        original.column,
      );
    }
  }
  const encoded = toEncodedMap(generator);
  return { ...encoded, ...(origins.length ? { x_sqlbraid_origins: origins } : {}) };
}

export function loweringMap(lowered: LoweredSource, sourceText: string, fileName: string): SourceMap | null {
  if (!lowered.chunks.length) return null;
  const points: MappingPoint[] = [];
  for (const chunk of lowered.chunks) {
    const text = lowered.sourceText.slice(chunk.generatedStart, chunk.generatedEnd);
    addChunkLinePoints(points, text, chunk.generatedStart, sourceText, chunk.sourceStart, chunk.kind !== "helper");
  }
  return sourceMapFor(lowered.sourceText, sourceText, fileName, points, lowered.origins);
}

/** Lower guarded templates while preserving original code when no Braid directives are present. */
export function transformSource(
  sourceText: string,
  fileName: string,
  options: TransformSourceOptions = {},
): TransformSourceResult {
  // ponytail: avoid the TypeScript parser for the overwhelmingly common unrelated-module path.
  if (!sourceText.includes("@braid")) return { code: sourceText, map: null, diagnostics: [] };
  const { sourceFile, typeChecker } = sourceContextFor(sourceText, fileName, options);
  const discovered = discoverQueries(sourceText, fileName, { ...options, sourceFile, typeChecker });
  const lowered = lowerSourceFile(sourceFile, discovered, "runtime");
  return {
    code: lowered.sourceText,
    diagnostics: lowered.diagnostics,
    map: loweringMap(lowered, sourceText, fileName),
  };
}
