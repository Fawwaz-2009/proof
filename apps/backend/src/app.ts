import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { Etag } from "effect/http";
import * as HttpPlatform from "effect/http/HttpPlatform";
import { HttpApiBuilder } from "effect/http-api";
import { MemoryFsLive } from "../config/memory-fs.ts";
import { AppApi } from "./contracts/index.ts";
import { ApiHandlers } from "./controllers/index.ts";
import { AgentKeysLive } from "./domain/agent-keys.ts";
import { NotesLive } from "./domain/notes.ts";
import { McpRoutesLive } from "./mcp.ts";
import { DocsRoutesLive } from "./docs.ts";
import { AgentAuthenticatedLive, AuthenticatedLive } from "./middlewares/authentication.ts";
import { SchemaErrorHandlerLive } from "./middlewares/schema-error.ts";

/**
 * The app's three doors over one domain, composed once: the typed HTTP API
 * (contract, controllers), the MCP endpoint (tools), and the API docs, with
 * the middlewares and domain services they share. What is left to provide
 * is infrastructure only: `Auth`, `AppDatabase`, `Files`, `RateLimits` and
 * the RuntimeContext. worker.ts provides the real ones at its discharge
 * edge; the backend tests provide in-memory stand-ins, so they run this
 * exact composition.
 */

/** Platform services the HttpApi builder needs. Multipart files persist into the in-memory filesystem. */
const HttpServicesLive = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(Layer.provideMerge(MemoryFsLive));

export const OpenApiPath = "/api/openapi.json";
export { DocsPath } from "./docs.ts";

export const AppRoutesLive = Layer.mergeAll(HttpApiBuilder.layer(AppApi, { openapiPath: OpenApiPath }), McpRoutesLive, DocsRoutesLive).pipe(
  Layer.provide(ApiHandlers),
  Layer.provide(AuthenticatedLive),
  Layer.provide(AgentAuthenticatedLive),
  Layer.provide(NotesLive),
  Layer.provide(AgentKeysLive),
  Layer.provide(SchemaErrorHandlerLive),
  Layer.provide(HttpServicesLive),
);
