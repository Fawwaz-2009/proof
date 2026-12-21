/**
 * The MCP door: Effect's McpServer (effect/ai) over Streamable HTTP at
 * /api/mcp, inside the backend Worker, reached through the website's
 * /api/* forward like every other API route. Agents authenticate with an
 * agent key (`Authorization: Bearer <key>`); the browser session is not
 * accepted here. The tools come from src/tools: each one is cut from a
 * contract endpoint and calls the same domain method as the controller.
 *
 * Stateless per request. A Worker isolate cannot keep a server fiber
 * running between requests, and two requests can land on two isolates, so
 * each request builds a fresh server in its own scope (about a
 * millisecond), registers the tools for the key's owner, answers, and is
 * gone. Clients on the 2026-07-28 protocol are stateless by design. Older
 * clients (2025-03-26 to 2025-11-25) expect `initialize` to open a session:
 * every later request replays an `initialize` inside its own server first,
 * so the session id they echo is accepted and ignored. The tools keep
 * nothing per session (no subscriptions, no resources), so the replay
 * loses nothing.
 *
 * On Effect 4.1 or later, `McpServer.layerHttpRequestScoped` (built once,
 * one server per request, tools as registrations) replaces the per-request
 * build, the memo-map override and `dispatch` below. It is stateless only,
 * so switching drops the replay, and with it the 2025-era clients: make
 * the move in an Effect-upgrade PR, once the clients that matter speak
 * 2026-07-28.
 */
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpEffect, HttpRouter, HttpServerResponse } from "effect/http";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { type Credential, CurrentCredential, CurrentUser, type SessionUser } from "./contracts/auth.ts";
import { agentKeyOwner, annotateCaller, unknownAgentKeyMessage } from "./middlewares/authentication.ts";
import { AppToolHandlers, AppToolkit } from "./tools/index.ts";

export const McpPath = "/api/mcp";

const protocols = [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26] as const;

const statelessVersion = McpProtocol.v2026_07_28.protocolVersion;
const supportedVersions = protocols.map((protocol): string => protocol.protocolVersion);
/** The spec's assumption for a client that sends no MCP-Protocol-Version header, and only then. */
const fallbackSessionVersion = McpProtocol.v2025_03_26.protocolVersion;
const protocolVersionMeta = "io.modelcontextprotocol/protocolVersion";

/**
 * What every client is told about the server. Generic on purpose, so a
 * new resource never edits this file: each tool's own description, cut
 * from its endpoint, says what it does.
 */
const instructions =
  "Tools for the account that owns this agent key: each one acts on that account's data only, and its description says what it does and what each failure means. " +
  "A tool takes exactly the fields in its input schema. File uploads cannot travel over MCP; use the HTTP API or the CLI for those.";

const unauthorized = (message: string) =>
  HttpServerResponse.jsonUnsafe({ _tag: "Unauthorized", message }, { status: 401, headers: { "www-authenticate": 'Bearer realm="mcp"' } });

/**
 * A request that names a protocol version this server does not speak gets
 * the spec's 400 Bad Request, listing the versions it does. Only a header
 * left out falls back to 2025-03-26: one sent and unknown is never
 * guessed at.
 */
const unsupportedVersion = (version: string) =>
  HttpServerResponse.jsonUnsafe(
    {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32000, message: `Bad Request: unsupported MCP-Protocol-Version ${JSON.stringify(version)}. This server speaks ${supportedVersions.join(", ")}.` },
    },
    { status: 400 },
  );

/**
 * The most one MCP request may carry. JSON-RPC messages are small, and an
 * isolate's 128 MB is shared by every request it serves.
 */
export const MaxMcpBodyBytes = 1024 * 1024;

const bodyTooLarge = HttpServerResponse.jsonUnsafe(
  { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large: an MCP request may carry at most 1 MB (1,048,576 bytes)." } },
  { status: 413 },
);

/**
 * The request's body as text, read no further than the limit: undefined
 * once it passes it, whether Content-Length says so up front or the bytes
 * do as they arrive (a body forwarded as a stream has no length). The
 * request's own `text` would buffer it all first.
 */
const boundedBody = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    if (Number(request.headers["content-length"] ?? 0) > MaxMcpBodyBytes) return undefined;
    // A web request without a body has no stream to read.
    if ((request.source as { readonly body?: unknown }).body === null) return "";
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    yield* request.stream.pipe(
      Stream.runForEachWhile((chunk) =>
        Effect.sync(() => {
          size += chunk.byteLength;
          chunks.push(chunk);
          return size <= MaxMcpBodyBytes;
        }),
      ),
      Effect.orDie,
    );
    if (size > MaxMcpBodyBytes) return undefined;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  });

const bearerToken = (header: string | undefined) => (header === undefined ? undefined : /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1]);

type JsonRpcMessage = { readonly method?: unknown; readonly params?: { readonly _meta?: Record<string, unknown> } };

const parseMessages = (text: string): ReadonlyArray<JsonRpcMessage> | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    return messages.every((message) => typeof message === "object" && message !== null) ? messages : undefined;
  } catch {
    return undefined;
  }
};

/** A pre-2026 request other than `initialize`: the server will want a session for it. */
const wantsSession = (headers: Record<string, string | undefined>, messages: ReadonlyArray<JsonRpcMessage> | undefined) =>
  messages !== undefined &&
  headers["mcp-protocol-version"] !== statelessVersion &&
  !messages.some((message) => message.method === "initialize" || message.params?._meta?.[protocolVersionMeta] !== undefined);

const replayedInitialize = (protocolVersion: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: "replayed-initialize",
    method: "initialize",
    params: { protocolVersion, capabilities: {}, clientInfo: { name: "replayed-initialize", version: "1" } },
  });

/** A copy of the incoming request with other headers and body, for the per-request server. */
const derive = (request: HttpServerRequest.HttpServerRequest, headers: Record<string, string>, body: string) =>
  HttpServerRequest.fromWeb(new Request(request.originalUrl, { method: "POST", headers, body }));

/**
 * Runs one request through the per-request server and returns its
 * response with the server's pre-response handlers applied (they carry
 * the session headers). A streamed answer keeps its scope open until the
 * stream ends, as the Worker's own request handling does.
 */
const dispatch = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R | Scope.Scope | HttpServerRequest.HttpServerRequest>,
  request: HttpServerRequest.HttpServerRequest,
) =>
  Effect.gen(function* () {
    let sent: HttpServerResponse.HttpServerResponse | undefined;
    yield* HttpEffect.toHandled(app, (_request, response) =>
      Effect.sync(() => {
        sent = HttpEffect.scopeTransferToStream(response);
      }),
    ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
    return sent ?? HttpServerResponse.empty({ status: 500 });
  });

export const McpRoutesLive = HttpRouter.addAll(
  Effect.gen(function* () {
    const appName = yield* Config.String("APP_NAME").pipe(Config.withDefault("App"), Effect.orDie);
    const resolveAgentKey = yield* agentKeyOwner;
    const handlers = yield* AppToolHandlers;

    const server = McpServer.toolkit(AppToolkit).pipe(
      Layer.provideMerge(McpServer.layerHttp({ name: appName, version: "1.0.0", instructions, path: McpPath, protocols })),
      Layer.provide(Layer.succeedContext(handlers)),
    );

    /** One request from a resolved key: a server of its own, running every tool as the key's owner. */
    const serve = (request: HttpServerRequest.HttpServerRequest, user: SessionUser, credential: Credential) =>
      Effect.gen(function* () {
        const version = request.headers["mcp-protocol-version"];
        if (version !== undefined && !supportedVersions.includes(version)) return unsupportedVersion(version);
        const caller = Context.make(CurrentUser, user).pipe(Context.add(CurrentCredential, credential));
        // A fresh memo map. toHttpEffect forks the one the request fiber
        // carries (the Worker's, where HttpRouter.layer is already built),
        // and a fork reads through to its parent: the server would be handed
        // the app's own router, routes and all, instead of a new one.
        const app = yield* HttpRouter.toHttpEffect(server.pipe(Layer.provide(Layer.succeedContext(caller)))).pipe(
          Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe()),
          Effect.orDie,
        );
        const body = request.method === "POST" ? yield* boundedBody(request) : "";
        if (body === undefined) return bodyTooLarge;
        const { "mcp-session-id": _ignored, ...headers } = request.headers;

        if (request.method !== "POST" || !wantsSession(headers, parseMessages(body))) {
          return yield* dispatch(app, request.method === "POST" ? derive(request, headers, body) : request);
        }

        const protocolVersion = headers["mcp-protocol-version"] ?? fallbackSessionVersion;
        const { "mcp-protocol-version": _version, ...initializeHeaders } = headers;
        const initialized = yield* dispatch(app, derive(request, initializeHeaders, replayedInitialize(protocolVersion)));
        const sessionId = initialized.headers["mcp-session-id"];
        // No session means the server refused the replay (wrong media type, say): its answer says why.
        if (sessionId === undefined) return initialized;
        return yield* dispatch(app, derive(request, { ...headers, "mcp-session-id": sessionId, "mcp-protocol-version": protocolVersion }, body));
      }).pipe(annotateCaller(user, credential));

    const handle = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const key = bearerToken(request.headers.authorization);
        if (key === undefined) return unauthorized("An agent key is required: send Authorization: Bearer <key>.");
        const resolved = yield* resolveAgentKey(key);
        if (resolved._tag === "RateLimited") return resolved.response;
        if (resolved._tag === "Rejected") return unauthorized(unknownAgentKeyMessage);
        return yield* serve(request, resolved.user, resolved.credential);
      });

    return [HttpRouter.route("*", McpPath, handle)];
  }),
);
