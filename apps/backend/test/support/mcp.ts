import type { TestBackend } from "./backend.ts";

/** JSON-RPC over the MCP endpoint, the way a Streamable HTTP client sends it. */
export const mcpPost = (backend: TestBackend, key: string | undefined, message: unknown, headers: Record<string, string> = {}) =>
  backend.fetch("/api/mcp", {
    method: "POST",
    headers: {
      ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(message),
  });

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: any;
  readonly error?: { readonly code: number; readonly message: string };
}

/** The JSON-RPC response in an answer, whether the server replied with JSON or with server-sent events. */
export const rpcResult = async (response: Response): Promise<JsonRpcResponse> => {
  const text = await response.text();
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const events = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.slice(5).trim()) as JsonRpcResponse);
    const answer = events.findLast((event) => "result" in event || "error" in event);
    if (answer === undefined) throw new Error(`no JSON-RPC response in the event stream: ${text}`);
    return answer;
  }
  return JSON.parse(text) as JsonRpcResponse;
};

const stateless = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": stateless, "io.modelcontextprotocol/clientCapabilities": {} };

/** A 2026-07-28 request: no session, the version and capabilities ride on every message. */
export const statelessRequest = (backend: TestBackend, key: string, id: number, method: string, params: Record<string, unknown> = {}) =>
  mcpPost(
    backend,
    key,
    { jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } },
    {
      "mcp-protocol-version": stateless,
      "mcp-method": method,
      ...(method === "tools/call" ? { "mcp-name": String(params.name) } : {}),
    },
  );

/** Calls one tool on the stateless protocol and returns its CallToolResult. */
export const callTool = async (backend: TestBackend, key: string, name: string, args: Record<string, unknown> = {}) => {
  const answer = await rpcResult(await statelessRequest(backend, key, 1, "tools/call", { name, arguments: args }));
  if (answer.error !== undefined) throw new Error(`tools/call ${name} failed: ${JSON.stringify(answer.error)}`);
  return answer.result as { isError?: boolean; structuredContent?: any; content: Array<{ type: string; text: string }> };
};
