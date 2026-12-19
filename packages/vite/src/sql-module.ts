import type { TransformSourceOptions } from "@sqlbraid/compiler";
import { AUTHORING_MODULE_CATALOG } from "@sqlbraid/core";
import { parseTemplate, postgresDialect, SqlRenderError } from "@sqlbraid/template";

type Nodes = ReturnType<typeof parseTemplate>["nodes"];
const bindType = "string | number | boolean | bigint | Date | Uint8Array | null";
const parameter = /^([A-Za-z_]\w*)(?:\s*:\s*(string|number|boolean|bigint|Date|Uint8Array)(\s*\|\s*null)?)?$/u;

export class SqlFileError extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
  }
}

// Only names cross into generated code. SQL text is never a JavaScript expression.
export function sqlModule(
  content: string,
  { dialect = postgresDialect, limits }: Pick<TransformSourceOptions, "dialect" | "limits"> = {},
) {
  const names: string[] = [];
  const starts: number[] = [];
  const segments: string[] = [];
  let cursor = 0;
  const fields = new Map<string, { type?: string }>();
  const template = content.replace(/\\|`|\$\{([^}]*)\}|\$\{/gu, (token, body: string | undefined, index: number) => {
    if (!token.startsWith("${")) return "\\" + token;
    const match = body && parameter.exec(body);
    if (!match)
      throw new SqlFileError(
        "Expected a named SQL parameter such as ${id} or ${id: number}.",
        index,
        index + token.length,
      );
    const [, name, type, nullable] = match;
    segments.push(content.slice(cursor, index));
    cursor = index + token.length;
    names.push(name);
    starts.push(index + 2);
    const field = fields.get(name) ?? {};
    if (type) {
      const declared = type + (nullable ? " | null" : "");
      if (field.type && field.type !== declared)
        throw new SqlFileError(`Conflicting types for SQL parameter ${name}.`, index + 2, index + 2 + name.length);
      field.type = declared;
    }
    fields.set(name, field);
    return "${params[" + JSON.stringify(name) + "]}";
  });
  // The runtime tag must agree with the parser even when no guard is lowered.
  const moduleSpecifier =
    dialect.id === postgresDialect.id
      ? "@sqlbraid/template"
      : AUTHORING_MODULE_CATALOG.find((entry) => entry.dialectId === dialect.id)?.moduleSpecifier;
  if (!moduleSpecifier) throw new SqlFileError("Use an inline SQL tag for a custom dialect.", 0, content.length);
  const source = `import { sql } from ${JSON.stringify(moduleSpecifier)};
export default function query(${names.length ? "params" : ""}) { return sql.rows\`${template}\`; }`;
  segments.push(content.slice(cursor));
  // Parse original SQL, not the escaped JavaScript wrapper. A hole occupies one parser unit.
  function sqlOffset(offset: number) {
    for (const [i, segment] of segments.entries()) {
      if (offset <= segment.length) {
        const end = i === starts.length ? content.length : starts[i] - 2;
        return end - segment.length + offset;
      }
      offset -= segment.length + 1;
    }
    return content.length;
  }
  let ir: ReturnType<typeof parseTemplate>;
  try {
    ir = parseTemplate(
      Object.assign(segments, { raw: segments.slice() }),
      dialect.lexicalProfile,
      limits?.maxNestingDepth,
    );
  } catch (error) {
    if (!(error instanceof SqlRenderError)) throw error;
    const start = "start" in error && typeof error.start === "number" ? sqlOffset(error.start) : 0;
    const end = "end" in error && typeof error.end === "number" ? sqlOffset(error.end) : content.length;
    throw new SqlFileError(error.message, start, end);
  }

  let conditions = 0;
  function branch(index: number, children: Nodes, otherwise = "{}"): string {
    const name = names[index];
    const field = fields.get(name)!;
    if (field.type && field.type !== "boolean")
      throw new SqlFileError(`SQL condition ${name} must be boolean.`, starts[index], starts[index] + name.length);
    field.type = "boolean";
    conditions++;
    return `({ ${name}: true } & ${required(children)} | { ${name}: false } & ${otherwise})`;
  }
  function required(nodes: Nodes): string {
    const parts: string[] = [];
    const keys = new Set<string>();
    for (const node of nodes) {
      if (node.kind === "bind") keys.add(JSON.stringify(names[node.interpolation]));
      if (node.kind === "trim") parts.push(required(node.children));
      if (node.kind === "if") parts.push(branch(node.condition, node.children));
      if (node.kind === "choose") {
        let tail = required(node.otherwise ?? []);
        for (const when of node.whens.toReversed()) tail = branch(when.condition, when.children, tail);
        parts.push(tail);
      }
    }
    if (keys.size) parts.push(`Pick<Fields, ${[...keys].join(" | ")}>`);
    return parts.join(" & ") || "{}";
  }
  const requirements = required(ir.nodes);
  // Bound TypeScript's intersection-of-unions expansion for independent guards.
  const params = conditions > 0 && conditions <= 6 ? `Partial<Fields> & ${requirements}` : "Fields";
  return { source, names, starts, fields, params };
}

export function sqlDeclaration(content: string) {
  const { names, starts, fields, params } = sqlModule(content);
  let text = `import type { sql } from "@sqlbraid/template";\ntype Fields = {\n`;
  const positions = new Map<string, number>();
  for (const [name, field] of fields) {
    positions.set(name, text.length);
    text += `${name}: ${field.type ?? bindType};\n`;
  }
  text += `};\nexport type Params = ${params};
declare function query<Row = unknown>(${fields.size ? "params: Params" : ""}): ReturnType<typeof sql.rows<Row>>;
export default query;`;
  // The virtual prefix is ASCII. SQL offsets in the mapper protocol are UTF-8 bytes.
  let offset = 0;
  let bytes = 0;
  const mappings = names.map((name, index) => {
    bytes += Buffer.byteLength(content.slice(offset, starts[index]));
    offset = starts[index];
    // Each alias needs a distinct virtual span. Reference the original property.
    let position = positions.get(name);
    if (position === undefined) {
      text += "\n({} as Fields).";
      position = text.length;
      text += name + ";";
    }
    positions.delete(name);
    // Alias: hover, definition, type definition, implementation, references, highlights.
    return [position, name.length, bytes, name.length, 2, 1 | 8 | 16 | 32 | 64 | 128];
  });
  return { text, mappings };
}
