import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node.js";
import { sqlDeclaration, SqlFileError } from "./sql-module.js";

const rpc = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
rpc.onRequest("initialize", (params: { protocolVersion?: number }) => ({
  protocolVersion: params?.protocolVersion ?? 1,
  positionEncoding: "utf-8",
  diagnosticSource: "sqlbraid",
}));
rpc.onRequest("openProject", () => ({
  configIdentity: "sqlbraid-sql-v4",
  watchedFiles: [],
  optionDiagnostics: [],
}));
rpc.onRequest("transform", ({ content }: { content: string }) => {
  try {
    return { extension: ".ts", ...sqlDeclaration(content) };
  } catch (error) {
    const start = error instanceof SqlFileError ? Buffer.byteLength(content.slice(0, error.start)) : 0;
    const end = Buffer.byteLength(content.slice(0, error instanceof SqlFileError ? error.end : content.length));
    // Report alongside semantic errors, not as a project-wide syntax failure.
    return {
      extension: ".ts",
      mappings: [],
      text: `import type { sql } from "@sqlbraid/template";
export type Params = never;
declare function query<Row = unknown>(params?: unknown): ReturnType<typeof sql.rows<Row>>;
export default query;`,
      diagnosticDirectives: {
        unusedExpectDirectiveDiagnostics: [
          { code: 1001, messageText: error instanceof Error ? error.message : String(error) },
        ],
        directives: [[start, end - start, 0, 0, 1, 0]],
      },
    };
  }
});
rpc.onRequest("closeProject", () => ({}));
process.stdin.on("end", () => process.exit(0));
rpc.listen();
