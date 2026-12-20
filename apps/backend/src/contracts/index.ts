import { HttpApi, OpenApi } from "effect/http-api";
import { AgentKeysApi } from "./agent-keys.ts";
import { MeApi } from "./me.ts";
import { NotesApi } from "./notes.ts";

/** Applied once to every group below; code building absolute backend URLs must prepend it. */
export const ApiPrefix = "/api";

export {
  CreateNote,
  CreateNoteInput,
  DestroyNote,
  ImageContentTypes,
  ListNotes,
  ListNotesResponse,
  MaxImageBytes,
  MaxTextAndFramingBytes,
  NoteFields,
  NotesApi,
  NoteView,
  ShowNote,
} from "./notes.ts";
export {
  AgentKeysApi,
  AgentKeyView,
  CreateAgentKey,
  CreateAgentKeyInput,
  CreatedAgentKey,
  ListAgentKeys,
  ListAgentKeysResponse,
  MaxAgentKeyDays,
  RevokeAgentKey,
} from "./agent-keys.ts";
export { AgentKeyLength, AgentKeyPrefix, formatAgentKey, isWellFormedAgentKey } from "./agent-key-format.ts";
export { MeApi, Whoami } from "./me.ts";
export { AgentAuthenticated, Authenticated, Caller, Credential, CurrentCredential, CurrentUser, SessionCookieName, SessionUser, Unauthorized } from "./auth.ts";
export { SchemaErrorHandler, ValidationError } from "./validation.ts";

export class AppApi extends HttpApi.make("app")
  .add(NotesApi, AgentKeysApi, MeApi)
  .prefix(ApiPrefix)
  .annotateMerge(
    OpenApi.annotations({
      title: "API reference",
      version: "1",
      description:
        "Every endpoint is owner-scoped: it sees only the caller's own data. Agent resources accept an agent key (Authorization: Bearer) or the browser session; key management is session-only. The same contract drives the MCP tools at /api/mcp and the CLI.",
    }),
  ) {}
