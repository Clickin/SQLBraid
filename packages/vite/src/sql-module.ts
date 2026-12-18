import { discoverQueries, type DiscoveredQuery } from "@sqlbraid/compiler";

type Nodes = DiscoveredQuery["ir"]["nodes"];
const bindType = "string | number | boolean | bigint | Date | Uint8Array | null";
const parameter = /^([A-Za-z_]\w*)(?:\s*:\s*(string|number|boolean|bigint|Date|Uint8Array)(\s*\|\s*null)?)?$/u;

// Only names cross into generated code. SQL text is never a JavaScript expression.
export function sqlModule(content: string) {
  const names: string[] = [];
  const fields = new Map<string, { start: number; type?: string }>();
  let offset = 0;
  let bytes = 0;
  const template = content.replace(/\\|`|\$\{([^}]*)\}|\$\{/gu, (token, body: string | undefined, index: number) => {
    if (!token.startsWith("${")) return "\\" + token;
    const match = body && parameter.exec(body);
    if (!match) throw new Error("Expected a named SQL parameter such as ${id} or ${id: number}.");
    const [, name, type, nullable] = match;
    names.push(name);
    bytes += Buffer.byteLength(content.slice(offset, index + 2));
    offset = index + 2;
    const field = fields.get(name) ?? { start: bytes };
    if (type) {
      const declared = type + (nullable ? " | null" : "");
      if (field.type && field.type !== declared) throw new Error(`Conflicting types for SQL parameter ${name}.`);
      field.type = declared;
    }
    fields.set(name, field);
    return "${params[" + JSON.stringify(name) + "]}";
  });
  const source = `import { sql } from "@sqlbraid/template";
export default function query(${names.length ? "params" : ""}) { return sql.rows\`${template}\`; }`;
  return { names, fields, source };
}

export function sqlDeclaration(content: string) {
  const { names, fields, source } = sqlModule(content);
  const { queries, diagnostics } = discoverQueries(source, "query.js", {});
  if (!queries[0] || diagnostics.length) throw new Error(diagnostics[0]?.message ?? "Invalid SQL template.");

  let conditions = 0;
  function branch(index: number, children: Nodes, otherwise = "{}"): string {
    const name = names[index];
    const field = fields.get(name)!;
    if (field.type && field.type !== "boolean") throw new Error(`SQL condition ${name} must be boolean.`);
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
  const requirements = required(queries[0].ir.nodes);
  // Bound TypeScript's intersection-of-unions expansion for independent guards.
  const params = conditions > 0 && conditions <= 6 ? `Partial<Fields> & ${requirements}` : "Fields";
  let text = `import type { sql } from "@sqlbraid/template";\ntype Fields = {\n`;
  const mappings: number[][] = [];
  for (const [name, field] of fields) {
    // This virtual prefix contains only ASCII, so its length is also its UTF-8 byte count.
    // Alias: hover, definition, type definition, implementation, references, highlights.
    mappings.push([text.length, name.length, field.start, name.length, 2, 1 | 8 | 16 | 32 | 64 | 128]);
    text += `${name}: ${field.type ?? bindType};\n`;
  }
  text += `};\nexport type Params = ${params};
declare function query<Row = unknown>(${fields.size ? "params: Params" : ""}): ReturnType<typeof sql.rows<Row>>;
export default query;`;
  return { text, mappings };
}
