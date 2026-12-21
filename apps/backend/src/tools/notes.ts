/**
 * The notes resource as MCP tools: the exemplar every resource copies.
 * Each tool is cut from its contract endpoint (name, title, description,
 * success and failure schemas; read-only and destructive hints from the
 * HTTP method), and each handler calls the same domain method the HTTP
 * controller calls, so the owner scoping is the domain's, not the door's.
 * Images stay HTTP and CLI only: a tool call carries JSON, not file
 * uploads, so createNote takes the text fields alone.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Toolkit } from "effect/ai";
import { CreateNote, DestroyNote, ListNotes, NoteFields, ShowNote } from "../contracts/index.ts";
import { Notes } from "../domain/notes.ts";
import { endpointTool } from "./endpoint-tool.ts";

export const NotesToolkit = Toolkit.make(
  endpointTool(ListNotes),
  endpointTool(ShowNote),
  endpointTool(CreateNote, { parameters: Schema.Struct(NoteFields) }),
  endpointTool(DestroyNote),
);

/** The handlers, keyed like the controller's: each one is the domain call its endpoint makes. */
export const notesToolHandlers = Effect.gen(function* () {
  const notes = yield* Notes;
  return NotesToolkit.of({
    listNotes: () => notes.listNotes(),
    showNote: ({ id }) => notes.showNote(id),
    createNote: ({ title, body }) => notes.createNote({ title, body }),
    destroyNote: ({ id }) => notes.destroyNote(id),
  });
});
