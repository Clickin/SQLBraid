import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node.js";
import { sqlDeclaration } from "./sql-module.js";

const rpc = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
rpc.onRequest("initialize", (params: { protocolVersion?: number }) => ({
  protocolVersion: params?.protocolVersion ?? 1,
  positionEncoding: "utf-8",
  diagnosticSource: "sqlbraid",
}));
rpc.onRequest("openProject", () => ({
  configIdentity: "sqlbraid-sql-v1",
  watchedFiles: [],
  optionDiagnostics: [],
}));
rpc.onRequest("transform", ({ content }: { content: string }) => {
  const module = { extension: ".ts", mappings: [] };
  try {
    return { ...module, text: sqlDeclaration(content) };
  } catch (error) {
    // Report alongside semantic errors, not as a project-wide syntax failure.
    return {
      ...module,
      text: "export default function query(): never { throw new Error(); }",
      diagnosticDirectives: {
        unusedExpectDirectiveDiagnostics: [
          { code: 1001, messageText: error instanceof Error ? error.message : String(error) },
        ],
        directives: [[0, Buffer.byteLength(content), 0, 0, 1, 0]],
      },
    };
  }
});
rpc.onRequest("closeProject", () => ({}));
process.stdin.on("end", () => process.exit(0));
rpc.listen();
