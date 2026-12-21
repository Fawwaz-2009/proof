/**
 * The notes resource as CLI commands: the exemplar every resource copies.
 * Each command calls its contract endpoint through the typed client, and
 * validates its flags with the same schemas the contract declares, so a
 * bad title fails here before any request.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Argument, Command, Flag } from "effect/cli";
import { ImageContentTypes, ListNotesResponse, MaxImageBytes, NoteFields, NoteView } from "@app/backend/contract";
import { connect } from "../connection.ts";
import { CliFailure } from "../errors.ts";
import { printResult } from "../output.ts";
import { root } from "./root.ts";

const noteLine = (note: NoteView) => [note.id, note.createdAt.slice(0, 16).replace("T", " "), note.title + (note.imageUrl ? " [image]" : "")].join("\t");

const noteDetails = (note: NoteView) =>
  [
    `${note.title}`,
    `id       ${note.id}`,
    `created  ${note.createdAt}`,
    ...(note.imageUrl ? [`image    ${note.imageUrl}`, "         (the link works for 15 minutes)"] : []),
    "",
    note.body,
  ]
    .join("\n")
    .trimEnd();

const noteId = Argument.String("id").pipe(Argument.withDescription("The note's id, as listed by `notes list`."));

const list = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const { url, json } = yield* root;
    const notes = yield* (yield* connect(url)).notes.listNotes();
    yield* printResult(json, ListNotesResponse, notes, ({ notes }) => (notes.length === 0 ? "No notes yet." : ["ID\tCREATED\tTITLE", ...notes.map(noteLine)].join("\n")));
  }),
).pipe(Command.withDescription("List your notes, newest first."));

const show = Command.make(
  "show",
  { id: noteId },
  Effect.fn(function* ({ id }) {
    const { url, json } = yield* root;
    const note = yield* (yield* connect(url)).notes.showNote({ params: { id } });
    yield* printResult(json, NoteView, note, noteDetails);
  }),
).pipe(Command.withDescription("Show one note."));

const contentTypeByExtension: Record<string, (typeof ImageContentTypes)[number]> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** The image part of the multipart payload, checked against the contract's limits before uploading. */
const imagePart = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const contentType = contentTypeByExtension[path.extname(file).toLowerCase()];
    if (contentType === undefined) return yield* new CliFailure({ exitCode: 2, message: "Only PNG, JPEG, WebP and GIF images can be attached." });
    const unreadable = () => new CliFailure({ exitCode: 2, message: `Could not read ${file}.` });
    const info = yield* fs.stat(file).pipe(Effect.mapError(unreadable));
    if (Number(info.size) > MaxImageBytes) return yield* new CliFailure({ exitCode: 2, message: "Images can be at most 10 MB." });
    const bytes = yield* fs.readFile(file).pipe(Effect.mapError(unreadable));
    return new File([bytes], path.basename(file), { type: contentType });
  });

const create = Command.make(
  "create",
  {
    title: Flag.String("title").pipe(Flag.withDescription("The note's title, 1 to 200 characters."), Flag.withSchema(NoteFields.title)),
    // Optional with no default of its own: left out, the contract's default applies, as for every door.
    body: Flag.String("body").pipe(Flag.withDescription("The note's text, up to 10,000 characters. Optional."), Flag.withSchema(NoteFields.body), Flag.optional),
    image: Flag.File("image").pipe(Flag.withDescription("An image to attach: PNG, JPEG, WebP or GIF, up to 10 MB."), Flag.optional),
  },
  Effect.fn(function* ({ title, body, image }) {
    const { url, json } = yield* root;
    const payload = new FormData();
    payload.append("title", title);
    if (Option.isSome(body)) payload.append("body", body.value);
    if (Option.isSome(image)) payload.append("image", yield* imagePart(image.value));
    const note = yield* (yield* connect(url)).notes.createNote({ payload });
    yield* printResult(json, NoteView, note, (note) => `Created ${noteLine(note)}`);
  }),
).pipe(Command.withDescription("Create a note, optionally with an image."));

const destroy = Command.make(
  "delete",
  { id: noteId },
  Effect.fn(function* ({ id }) {
    const { url, json } = yield* root;
    const note = yield* (yield* connect(url)).notes.destroyNote({ params: { id } });
    yield* printResult(json, NoteView, note, (note) => `Deleted ${noteLine(note)}`);
  }),
).pipe(Command.withDescription("Delete a note and its image. This cannot be undone."));

export const notes = Command.make("notes").pipe(Command.withDescription("Your notes."), Command.withSubcommands([list, show, create, destroy]));
