import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AppToolkit } from "../src/tools/index.ts";
import { createAgentKey, makeTestBackend, testConfig, type TestBackend, type TestUser } from "./support/backend.ts";
import { callTool, mcpPost, rpcResult, statelessRequest } from "./support/mcp.ts";

/**
 * The MCP endpoint at /api/mcp, whatever the tools: a fresh server per
 * request, agent-key auth only, the legacy session handshake (initialize,
 * then requests carrying Mcp-Session-Id) and the 2026-07-28 stateless
 * protocol. Each resource's tools are checked with the resource
 * (test/notes.test.ts), so adding one never touches this file.
 */

const toolNames = Object.keys(AppToolkit.tools).sort();

let backend: TestBackend;
let ada: TestUser;
let key: string;

beforeAll(async () => {
  backend = await makeTestBackend();
  ada = backend.signIn("ada@example.com", "Ada");
  key = (await createAgentKey(backend, ada)).key;
});
afterAll(() => backend.dispose());

const initialize = (protocolVersion: string) => ({
  jsonrpc: "2.0",
  id: 0,
  method: "initialize",
  params: { protocolVersion, capabilities: {}, clientInfo: { name: "test-client", version: "1.0.0" } },
});

describe("the session handshake (2025-03-26 to 2025-11-25)", () => {
  test("initialize answers with the server's identity and a session id", async () => {
    const response = await mcpPost(backend, key, initialize("2025-06-18"));
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeString();
    const { result } = await rpcResult(response);
    expect(result.protocolVersion).toBe("2025-06-18");
    expect(result.serverInfo.name).toBe(testConfig.APP_NAME);
    expect(result.capabilities.tools).toBeDefined();
    expect(result.instructions).toStartWith("Tools for the account that owns this agent key");
  });

  test("a later request with the session id works, though the server that issued it is gone", async () => {
    const init = await mcpPost(backend, key, initialize("2025-06-18"));
    const sessionId = init.headers.get("mcp-session-id")!;
    const headers = { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" };

    expect((await mcpPost(backend, key, { jsonrpc: "2.0", method: "notifications/initialized" }, headers)).status).toBe(202);
    const listed = await rpcResult(await mcpPost(backend, key, { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers));
    expect(listed.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(toolNames);
  });

  test("a client that sends no protocol version header is served as 2025-03-26", async () => {
    const listed = await rpcResult(await mcpPost(backend, key, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-session-id": "from-another-isolate" }));
    expect(listed.result.tools).toHaveLength(toolNames.length);
  });
});

describe("the MCP-Protocol-Version header", () => {
  test("a version sent and not spoken is a 400 Bad Request that lists the ones that are, never a fallback", async () => {
    for (const [message, extra] of [
      [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-session-id": "from-another-isolate" }],
      [initialize("2025-06-18"), {}],
      [{ jsonrpc: "2.0", id: 2, method: "server/discover", params: {} }, {}],
    ] as const) {
      for (const version of ["2024-11-05", "2099-01-01", ""]) {
        const response = await mcpPost(backend, key, message, { ...extra, "mcp-protocol-version": version });
        expect(response.status).toBe(400);
        const answer = await rpcResult(response);
        expect(answer.error?.message).toBe(
          `Bad Request: unsupported MCP-Protocol-Version ${JSON.stringify(version)}. This server speaks 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26.`,
        );
      }
    }
  });

  test("every version the server speaks is accepted in the header", async () => {
    for (const version of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
      const listed = await rpcResult(await mcpPost(backend, key, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": version }));
      expect(listed.result.tools).toHaveLength(toolNames.length);
    }
    const discovered = await rpcResult(await statelessRequest(backend, key, 1, "server/discover"));
    expect(discovered.result.supportedVersions).toContain("2026-07-28");
  });

  test("the version is checked after the key: without one, the answer is still the 401", async () => {
    const response = await mcpPost(backend, undefined, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "2099-01-01" });
    expect(response.status).toBe(401);
  });
});

describe("the request body", () => {
  const limit = 1024 * 1024;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" };
  const send = (body: BodyInit) =>
    backend.fetch("/api/mcp", { method: "POST", headers: { ...headers, authorization: `Bearer ${key}` }, body, duplex: "half" } as RequestInit);
  /** A real stateless tools/list, padded with JSON whitespace to exactly `size` bytes. */
  const toolsList = (size: number) => {
    const message = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
    });
    return message + " ".repeat(size - message.length);
  };
  const streamed = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 64 * 1024) controller.enqueue(bytes.slice(offset, offset + 64 * 1024));
        controller.close();
      },
    });
  };
  const tooLarge = "Request body too large: an MCP request may carry at most 1 MB (1,048,576 bytes).";

  test("up to 1 MB is served", async () => {
    const answer = await rpcResult(await send(toolsList(limit)));
    expect(answer.result.tools).toHaveLength(toolNames.length);
  });

  test("one byte more is a 413 that names the limit, declared up front or not", async () => {
    for (const body of [toolsList(limit + 1), streamed(toolsList(limit + 1))]) {
      const response = await send(body);
      expect(response.status).toBe(413);
      expect((await rpcResult(response)).error?.message).toBe(tooLarge);
    }
  });
});

describe("the stateless protocol (2026-07-28)", () => {
  test("server/discover names the server and its protocol versions", async () => {
    const { result } = await rpcResult(await statelessRequest(backend, key, 1, "server/discover"));
    expect(result._meta["io.modelcontextprotocol/serverInfo"].name).toBe(testConfig.APP_NAME);
    expect(result.supportedVersions).toEqual(["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]);
    expect(result.capabilities.tools).toBeDefined();
  });

  test("each request builds its own server: the tool list never grows", async () => {
    for (let i = 0; i < 3; i++) {
      const { result } = await rpcResult(await statelessRequest(backend, key, i, "tools/list"));
      expect(result.tools).toHaveLength(toolNames.length);
    }
  });
});

describe("tools/call", () => {
  test("each call opens its own D1 clients: nothing outlives the request, as workerd requires", async () => {
    const opened = async () => {
      const before = backend.d1.clientsOpened;
      await callTool(backend, key, "listNotes");
      return backend.d1.clientsOpened - before;
    };
    // The key lookup runs in the request's scope, the tool in its per-request server's.
    const first = await opened();
    expect(first).toBeGreaterThan(0);
    expect(await opened()).toBe(first);
  });
});

describe("authentication", () => {
  test("no key is a 401 that names the scheme", async () => {
    const response = await mcpPost(backend, undefined, initialize("2025-06-18"));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toStartWith("Bearer");
  });

  test("a browser session is not enough: MCP takes agent keys only", async () => {
    const response = await backend.fetch("/api/mcp", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(initialize("2025-06-18")),
    });
    expect(response.status).toBe(401);
  });

  test("an unknown or revoked key is a 401", async () => {
    const { key: doomed, agentKey } = await createAgentKey(backend, ada, "doomed");
    expect((await mcpPost(backend, doomed, initialize("2025-06-18"))).status).toBe(200);
    await backend.fetch(`/api/agent-keys/${agentKey.id}`, { method: "DELETE", headers: { cookie: ada.cookie } });
    expect((await mcpPost(backend, doomed, initialize("2025-06-18"))).status).toBe(401);
    expect((await mcpPost(backend, "ak_not-a-real-key", initialize("2025-06-18"))).status).toBe(401);
  });

  test("GET (no server-initiated stream) is a 405", async () => {
    const response = await backend.fetch("/api/mcp", { headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" } });
    expect(response.status).toBe(405);
  });
});
