import { discoverQueries, type DiscoveredQuery } from "@sqlbraid/compiler";

// Only names cross into generated code. SQL text is never a JavaScript expression.
export function sqlModule(content: string) {
  const names: string[] = [];
  const template = content.replace(/\\|`|\$\{(?:([A-Za-z_]\w*)\})?/gu, (token, name: string | undefined) => {
    if (token === "${") throw new Error("Expected a named SQL parameter such as ${id}.");
    if (!name) return "\\" + token;
    names.push(name);
    return "${params[" + JSON.stringify(name) + "]}";
  });
  const source = `import { sql } from "@sqlbraid/template";
export default function query(${names.length ? "params" : ""}) { return sql.rows\`${template}\`; }`;
  return { names, source };
}

export function sqlDeclaration(content: string) {
  const { names, source } = sqlModule(content);
  const { queries, diagnostics } = discoverQueries(source, "query.js", {});
  if (!queries[0] || diagnostics.length) throw new Error(diagnostics[0]?.message ?? "Invalid SQL template.");

  const flags = new Set<string>();
  function visit(nodes: DiscoveredQuery["ir"]["nodes"]) {
    for (const node of nodes) {
      if (node.kind === "if") flags.add(names[node.condition]);
      if (node.kind === "if" || node.kind === "trim") visit(node.children);
      if (node.kind === "choose") {
        for (const branch of node.whens) {
          flags.add(names[branch.condition]);
          visit(branch.children);
        }
        if (node.otherwise) visit(node.otherwise);
      }
    }
  }
  visit(queries[0].ir.nodes);
  const fields = [...new Set(names)].map(
    (name) =>
      JSON.stringify(name) +
      ": " +
      (flags.has(name) ? "boolean" : "string | number | boolean | bigint | Date | Uint8Array | null"),
  );
  return `import type { sql } from "@sqlbraid/template";
export type Params = { ${fields.join("; ")} };
declare function query<Row = unknown>(${fields.length ? "params: Params" : ""}): ReturnType<typeof sql.rows<Row>>;
export default query;`;
}
