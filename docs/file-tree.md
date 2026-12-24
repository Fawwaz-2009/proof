# The file tree is the architecture

You should find the code behind a button by reading file names, without
opening a file and without a search. The layers in `AGENTS.md` say which
folder a piece of code goes in. This page says which file, and what the file
is called.

## Where it comes from

[Fizzy](https://github.com/basecamp/fizzy) is Basecamp's kanban board, and
its code is public. A card has buttons, and
[each button has a file](https://github.com/basecamp/fizzy/tree/main/app/models/card):

| On the card | In `app/models/card/` |
| ----------- | --------------------- |
| Done        | `closeable.rb`        |
| Not now     | `postponable.rb`      |
| Golden      | `golden.rb`           |
| Assign      | `assignable.rb`       |
| Watch       | `watchable.rb`        |
| Pin         | `pinnable.rb`         |
| Tag         | `taggable.rb`         |

[`card.rb`](https://github.com/basecamp/fizzy/blob/main/app/models/card.rb)
starts by listing those names, so its first lines are its table of contents.
The files stay small: in May 2026, 103 of the 174 model files had 40 lines or
fewer, and two had more than 150. 37signals explains the thinking in
[Good concerns](https://dev.37signals.com/good-concerns/) and
[Fractal journeys](https://dev.37signals.com/fractal-journeys/).

Fizzy is Rails and this template is Effect, but none of that needs Rails. We
go further in one thing. Fizzy's words aren't always the ones on the button:
Done is `closeable.rb`. Here they are (rule 1), because agents who only see
the file names find the right one more often that way ([Names](#names)).

## The rules

1. **A file has the word that's on the screen.** If the page says Payments,
   the file is `payments.ts`, whatever the table or the vendor calls it. Two
   things never share a word.
2. **One ability, one file.** What a thing can do goes in a folder beside it:
   `notes.ts`, then `notes/pinnable.ts`. Each file holds the whole ability:
   the change, the check before it, and the filter or the order of a list
   that comes from it.
3. **The thing's own file opens with its abilities**, one `yield*` each. It
   finds the row and checks whose it is, then hands the row on.
4. **An action is a noun you create or delete.** Pinning is
   `POST /notes/:id/pin` and unpinning is `DELETE /notes/:id/pin`. That way
   every action has a place in `contracts/` and `controllers/`.
5. **State is never a flag.** A pinned note has a row in `note_pins`, which
   can say when and by whom, and unpinning deletes it. What can't be undone
   is a column with the time it happened, like `revoked_at` on an agent key.
6. **An event is written where it happens**, in the ability's own method.
   Notifications and webhooks read the event. The ability doesn't know them.
7. **What several things share goes in `domain/concerns/`**, so nobody meets
   it while looking for a screen.
8. **Every layer uses the same word**: `domain/notes.ts`,
   `contracts/notes.ts`, `controllers/notes.ts`, `test/notes.test.ts`.

## One ability, all the way through

The template can't pin a note. This is what adding it looks like. The code
below was compiled and tested in the template, and left out to keep the
template small.

| File in `apps/backend`          | What's in it                                                |
| ------------------------------- | ----------------------------------------------------------- |
| `config/database/schema.ts`     | `NotePin`, one row for each pinned note                     |
| `src/domain/notes/pinnable.ts`  | pin, unpin, and "pinned first" for the list                 |
| `src/domain/notes.ts`           | the lines that offer it                                     |
| `src/contracts/notes/pins.ts`   | `POST` and `DELETE /notes/:id/pin`, as the group `notePins` |
| `src/controllers/notes/pins.ts` | the two handlers (a controller file serves one group)       |
| `test/notes/pins.test.ts`       | pin, pin again, unpin, and a 404 for someone else's note    |

`src/domain/notes/pinnable.ts` is the whole ability:

```ts
type NoteRow = typeof Note.$inferSelect;

/** The order of the list: pinned notes first. */
export const pinnedFirst = desc(sql`exists (select 1 from ${NotePin} where ${NotePin.noteId} = ${Note.id})`);

/** A pinned note stays at the top of the list until somebody unpins it. */
export const makePinnable = Effect.gen(function* () {
  const db = yield* AppDatabase;

  return {
    pin: Effect.fn("Notes.pin")(function* (note: NoteRow) {
      yield* db.insert(NotePin).values({ noteId: note.id }).onConflictDoNothing().pipe(Effect.orDie);
    }),
    unpin: Effect.fn("Notes.unpin")(function* (note: NoteRow) {
      yield* db.delete(NotePin).where(eq(NotePin.noteId, note.id)).pipe(Effect.orDie);
    }),
  };
});
```

`src/domain/notes.ts` says that a note can do it:

```ts
const makeNotes = Effect.gen(function* () {
  const db = yield* AppDatabase;
  const pinnable = yield* makePinnable;

  /** One of the caller's notes. Absent and someone else's are one uniform 404. */
  const find = Effect.fn("Notes.find")(function* (id: string) {
    const user = yield* CurrentUser;
    const rows = yield* db
      .select()
      .from(Note)
      .where(and(eq(Note.id, id), eq(Note.userId, user.id)))
      .limit(1)
      .pipe(Effect.orDie);
    const row = rows[0];
    if (!row) return yield* new HttpApiError.NotFound();
    return row;
  });

  return {
    // create, list, show and destroy, as before
    pinNote: (id: string) => Effect.flatMap(find(id), pinnable.pin),
    unpinNote: (id: string) => Effect.flatMap(find(id), pinnable.unpin),
  };
});
```

`pinnable.ts` only ever gets a note that is the caller's, so the owner check
stays in one place. The MCP tool calls the same `pinNote`, and the CLI
command goes through the endpoint (see Agent doors in `AGENTS.md`).

## When to split

- **Not before there are two.** Notes is one file today, and that's right.
  Its second ability with a button of its own gets the folder.
- **When you can't name a file in one word**, it holds two things. A file
  called `definitions.ts` that keeps goals, funnels and segments is three
  files, and what they share is `concerns/versioned.ts`.
- **When a file no longer fits on a screen or two**, look for an ability in
  it. If there is none, leave it long.

## Names

Files grow the words of the code that came first: the table's, the vendor's,
or the ones from before the screen was renamed. To see if yours did, give an
agent nothing but the list of files and ten small jobs in the words of the
screen, such as "change what happens when somebody pins a note", and look at
which file it would open first. In one app built from this template, two
models did this for 22 jobs each. They picked the right file 23 times out of
44 with the names it had, and 35 times with the words on its screens. We
wrote the jobs and the new names ourselves, so read that as a direction and
not as a measurement.

When a screen gets a new word, rename the file. The compiler finds every
import. The API and the CLI keep the old word if somebody already calls them
by it. Then write the pairs down in `AGENTS.md`, so nobody has to guess that
`/movements` is `payments.ts`.

## Events

The template writes no events yet. Add them when the app needs a history,
notifications or webhooks: a table `events`, and `domain/concerns/eventable.ts`
that adds a row to it. Write the event in the same D1 batch as the change. D1
has no transaction you can hold open, but a batch succeeds or fails as a
whole, so there is never a change without its event.
