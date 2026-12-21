import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import { AppApi, MaxImageBytes, ValidationError } from "../contracts/index.ts";
import { Notes } from "../domain/notes.ts";
import { formatLimit } from "../middlewares/schema-error.ts";

/**
 * The controller layer: yields the domain service and the filesystem (to
 * read the persisted multipart file part), adapting the contract payload
 * into plain domain inputs. The content type and the request's size are
 * held by the contract before the domain runs; the image's exact size is
 * checked here, as its bytes are read (see ImageContentTypes in the
 * contract for why). The MCP tools in src/tools/notes.ts call the same
 * domain methods.
 */
export const notesHandlers = HttpApiBuilder.group(AppApi, "notes", (handlers) =>
  Effect.gen(function* () {
    const notes = yield* Notes;
    const fs = yield* FileSystem.FileSystem;

    return handlers.handleAll({
      createNote: ({ payload }) =>
        Effect.gen(function* () {
          const part = payload.image;
          if (part === undefined) return yield* notes.createNote({ title: payload.title, body: payload.body });
          const bytes = yield* fs.readFile(part.path).pipe(Effect.orDie);
          if (bytes.byteLength > MaxImageBytes) return yield* new ValidationError({ message: `The image is larger than the ${formatLimit(MaxImageBytes)} limit.` });
          return yield* notes.createNote({ title: payload.title, body: payload.body, image: { bytes, contentType: part.contentType } });
        }),
      listNotes: () => notes.listNotes(),
      showNote: ({ params }) => notes.showNote(params.id),
      destroyNote: ({ params }) => notes.destroyNote(params.id),
    });
  }),
);
