import * as Effect from "effect/Effect";
import { Multipart } from "effect/http";
import * as Schema from "effect/Schema";
import { HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { AgentAuthenticated } from "./auth.ts";
import { SchemaErrorHandler } from "./validation.ts";

/**
 * The notes resource, the exemplar every resource copies. Each endpoint's
 * description is written for every door at once: the API docs show it, and
 * the MCP tool built from the endpoint (src/tools/notes.ts) uses it as the
 * tool description. Keep them door-neutral and say what fails and when.
 */

const NoteIdParams = { id: Schema.String.annotate({ description: "The note's id, as returned when it was listed or created." }) };

/**
 * The wire view of a note. Lives in the contract because the browser consumes
 * this shape; the server-side factory that builds it lives in
 * src/views/notes.builder.ts.
 */
export class NoteView extends Schema.Class<NoteView>("NoteView")({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  /** ISO-8601 timestamp. */
  createdAt: Schema.String.annotate({ description: "When the note was created, as an ISO-8601 timestamp." }),
  imageUrl: Schema.NullOr(Schema.String).annotate({ description: "A signed link to the note's image, valid for 15 minutes, or null when it has none." }),
}) {}

/**
 * Images only. The multipart parser enforces the size limits natively
 * (maxFileSize per part, maxTotalSize per request) mid-stream, so an
 * oversized upload is rejected before the domain runs. The content-type
 * whitelist is enforced by the controller, surfacing the standard
 * `HttpApiError.BadRequest` (400).
 */
export const ImageContentTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

const imageContentTypeSet = new Set<string>(ImageContentTypes);
export const MaxImageBytes = 10 * 1024 * 1024;

export const ListNotesResponse = Schema.Struct({
  notes: Schema.Array(NoteView),
});
export type ListNotesResponse = typeof ListNotesResponse.Type;

/**
 * The text fields of a note, shared by every door that creates one: the
 * multipart HTTP payload below, the MCP tool, and the CLI flags. Defaults
 * live here and only here: a body left out decodes to "" whichever door
 * the request came through, so no door can default differently.
 */
export const NoteFields = {
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)).annotate({ description: "The note's title, 1 to 200 characters." }),
  body: Schema.String.check(Schema.isMaxLength(10_000))
    .annotate({ description: "The note's text, up to 10,000 characters. Optional: left out, the note has an empty body." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
};

export const CreateNoteInput = Schema.Struct({
  ...NoteFields,
  image: Schema.optional(
    Multipart.SingleFileSchema.pipe(
      Schema.check(
        Schema.makeFilter((file) => imageContentTypeSet.has(file.contentType), {
          message: "Only PNG, JPEG, WebP, and GIF images are allowed.",
          identifier: "CreateNoteImageContentTypes",
        }),
      ),
    ).annotate({ description: "An optional image (PNG, JPEG, WebP or GIF, up to 10 MB)." }),
  ),
}).pipe(HttpApiSchema.asMultipart({ maxFileSize: MaxImageBytes, maxTotalSize: MaxImageBytes }));
export type CreateNoteInput = typeof CreateNoteInput.Type;

export const ListNotes = HttpApiEndpoint.get("listNotes", "/notes", { success: ListNotesResponse }).annotateMerge(
  OpenApi.annotations({
    summary: "List notes",
    description: "Lists the caller's notes, newest first. A note with an image carries a signed imageUrl that works for 15 minutes.",
  }),
);

export const ShowNote = HttpApiEndpoint.get("showNote", "/notes/:id", {
  params: NoteIdParams,
  success: NoteView,
  error: [HttpApiError.NotFound],
}).annotateMerge(
  OpenApi.annotations({
    summary: "Show a note",
    description: "Returns one of the caller's notes by id. Fails with NotFound when no note has that id or it belongs to someone else.",
  }),
);

export const CreateNote = HttpApiEndpoint.post("createNote", "/notes", { payload: CreateNoteInput, success: NoteView }).annotateMerge(
  OpenApi.annotations({
    summary: "Create a note",
    description: "Creates a note owned by the caller, with a title and an optional body, and returns it.",
  }),
);

export const DestroyNote = HttpApiEndpoint.delete("destroyNote", "/notes/:id", {
  params: NoteIdParams,
  success: NoteView,
  error: [HttpApiError.NotFound],
}).annotateMerge(
  OpenApi.annotations({
    summary: "Delete a note",
    description:
      "Deletes one of the caller's notes, with its image, and returns the note as it was. This cannot be undone. Fails with NotFound when no note has that id or it belongs to someone else.",
  }),
);

/**
 * An agent resource: `AgentAuthenticated` accepts an agent key
 * (`Authorization: Bearer`) as well as the browser session, and both
 * resolve to the same `CurrentUser`.
 */
export class NotesApi extends HttpApiGroup.make("notes")
  .add(ListNotes, ShowNote, CreateNote, DestroyNote)
  .middleware(AgentAuthenticated)
  .middleware(SchemaErrorHandler)
  .annotateMerge(OpenApi.annotations({ description: "Notes with an optional image: the exemplar resource. Agent keys and browser sessions both work." })) {}
