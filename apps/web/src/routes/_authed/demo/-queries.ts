import { contractKey, contractQuery } from "../../../client/contract";

/** Every query in the notes group: mutations invalidate this prefix. */
export const notesQueryKey = contractKey("notes");

/**
 * `data` is `Result<{ notes }, Unauthorized | ValidationError>`. The cache
 * holds JSON, so SSR dehydration needs no prototype stripping: `select`
 * decodes the rows back into `NoteView` instances on the client.
 */
export const notesQueryOptions = () => contractQuery("notes", "listNotes");
