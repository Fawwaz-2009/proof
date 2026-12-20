import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Context from "effect/Context";
import { OpenApi } from "effect/http-api";
import { DestroyNote, ListNotes, MaxImageBytes, MaxTextAndFramingBytes, ShowNote } from "../src/contracts/index.ts";
import { createAgentKey, makeTestBackend, type TestBackend, type TestUser } from "./support/backend.ts";
import { callTool, rpcResult, statelessRequest } from "./support/mcp.ts";

/**
 * Notes through every door: the exemplar a new resource copies (see
 * AGENTS.md, Agent doors). The HTTP endpoints with a key and with the
 * session, the MCP tools (schemas and annotations from the contract, a
 * success and a declared failure), and owner scoping across both doors.
 * The CLI's notes commands are checked in apps/cli/test/notes.test.ts.
 */

let backend: TestBackend;
let ada: TestUser;
let grace: TestUser;
let adaKey: string;
let graceKey: string;

beforeAll(async () => {
  backend = await makeTestBackend();
  ada = backend.signIn("ada@example.com", "Ada");
  grace = backend.signIn("grace@example.com");
  adaKey = (await createAgentKey(backend, ada)).key;
  graceKey = (await createAgentKey(backend, grace)).key;
});
afterAll(() => backend.dispose());

interface Note {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly imageUrl: string | null;
}

/** The multipart form a browser sends; a field left out is not sent at all. */
const noteForm = (fields: { readonly title: string; readonly body?: string; readonly image?: File }) => {
  const form = new FormData();
  form.set("title", fields.title);
  if (fields.body !== undefined) form.set("body", fields.body);
  if (fields.image) form.set("image", fields.image);
  return form;
};

const createNote = async (headers: Record<string, string>, fields: Parameters<typeof noteForm>[0]) => {
  const response = await backend.fetch("/api/notes", { method: "POST", headers, body: noteForm(fields) });
  expect(response.status).toBe(200);
  return (await response.json()) as Note;
};

const ownerOf = (id: string) => (backend.sqlite.query("SELECT user_id FROM notes WHERE id = ?").get(id) as { user_id: string } | null)?.user_id;

describe("over HTTP", () => {
  // Both credentials an agent-operated endpoint accepts, as the same person.
  const credentials: Record<string, () => Record<string, string>> = {
    "an agent key": () => ({ authorization: `Bearer ${adaKey}` }),
    "the session": () => ({ cookie: ada.cookie }),
  };

  for (const [credential, headers] of Object.entries(credentials)) {
    test(`create, list, show and delete with ${credential}`, async () => {
      const note = await createNote(headers(), { title: `Via ${credential}`, body: "Hello." });
      expect(note).toMatchObject({ title: `Via ${credential}`, body: "Hello.", imageUrl: null });
      expect(ownerOf(note.id)).toBe(ada.id);

      const listed = (await (await backend.fetch("/api/notes", { headers: headers() })).json()) as { notes: ReadonlyArray<Note> };
      expect(listed.notes.map((each) => each.id)).toContain(note.id);
      expect(await (await backend.fetch(`/api/notes/${note.id}`, { headers: headers() })).json()).toEqual(note);

      const deleted = await backend.fetch(`/api/notes/${note.id}`, { method: "DELETE", headers: headers() });
      expect(deleted.status).toBe(200);
      expect(ownerOf(note.id)).toBeUndefined();
      expect((await backend.fetch(`/api/notes/${note.id}`, { headers: headers() })).status).toBe(404);
    });
  }

  test("an image lands in the bucket and comes back as a signed URL, never a key", async () => {
    const image = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "dot.png", { type: "image/png" });
    const note = await createNote({ authorization: `Bearer ${adaKey}` }, { title: "With a picture", image });
    expect(note.imageUrl).toStartWith("https://files.test/");
    expect(note.imageUrl).toEndWith("?signed");
    expect([...backend.objects.values()].some((bytes) => bytes.byteLength === 8)).toBe(true);
  });

  test("an image of exactly the advertised limit uploads, with the longest text; one byte more is a ValidationError naming the limit, and so is an oversized request", async () => {
    const png = (size: number) => new File([new Uint8Array(size)], "limit.png", { type: "image/png" });
    const send = (image: File) =>
      backend.fetch("/api/notes", {
        method: "POST",
        headers: { authorization: `Bearer ${adaKey}` },
        // Three UTF-8 bytes per character: the most text a note can carry.
        body: noteForm({ title: "€".repeat(200), body: "€".repeat(10_000), image }),
      });

    const atLimit = await send(png(MaxImageBytes));
    expect(atLimit.status).toBe(200);
    expect(((await atLimit.json()) as Note).imageUrl).toStartWith("https://files.test/");

    const over = await send(png(MaxImageBytes + 1));
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual({ _tag: "ValidationError", message: "The image is larger than the 10 MB (10,485,760 bytes) limit." });

    // Past the request's own bound, the parser stops reading mid-stream.
    const farOver = await send(png(MaxImageBytes + MaxTextAndFramingBytes));
    expect(farOver.status).toBe(400);
    expect(await farOver.json()).toEqual({ _tag: "ValidationError", message: "The request is larger than the 10.06 MB (10,551,296 bytes) limit." });
  });

  test("a body left out is the contract's default, an empty one", async () => {
    const note = await createNote({ authorization: `Bearer ${adaKey}` }, { title: "Title only" });
    expect(note).toMatchObject({ title: "Title only", body: "" });
  });

  test("the contract's limits are a 400 ValidationError, before the domain runs", async () => {
    const response = await backend.fetch("/api/notes", { method: "POST", headers: { authorization: `Bearer ${adaKey}` }, body: noteForm({ title: "" }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ _tag: "ValidationError" });
    expect(backend.sqlite.query("SELECT id FROM notes WHERE title = ''").get()).toBeNull();
  });

  test("no credential is a 401", async () => {
    expect((await backend.fetch("/api/notes")).status).toBe(401);
  });
});

describe("over MCP", () => {
  test("tools/list carries the contract's descriptions, schemas and method hints", async () => {
    const { result } = await rpcResult(await statelessRequest(backend, adaKey, 1, "tools/list"));
    const tools = Object.fromEntries(result.tools.map((tool: { name: string }) => [tool.name, tool])) as Record<string, any>;
    expect(Object.keys(tools).sort()).toEqual(["createNote", "destroyNote", "listNotes", "showNote"]);

    // Descriptions and titles are the contract's OpenAPI annotations, verbatim.
    expect(tools.listNotes.description).toBe(Context.getOrUndefined(ListNotes.annotations, OpenApi.Description));
    expect(tools.showNote.description).toBe(Context.getOrUndefined(ShowNote.annotations, OpenApi.Description));
    expect(tools.destroyNote.annotations.title).toBe(Context.getOrUndefined(DestroyNote.annotations, OpenApi.Summary));

    // Hints follow the HTTP method: GET reads, DELETE destroys, POST only adds.
    expect(tools.listNotes.annotations).toEqual({ title: "List notes", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tools.showNote.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.createNote.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(tools.destroyNote.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });

    expect(tools.showNote.inputSchema).toMatchObject({ type: "object", required: ["id"], properties: { id: { type: "string" } } });
    expect(tools.createNote.inputSchema).toMatchObject({ type: "object", required: ["title"], properties: { body: { type: "string", maxLength: 10_000 } } });
    expect(tools.createNote.inputSchema.properties.title).toMatchObject({ type: "string", minLength: 1, maxLength: 200 });
    expect(tools.showNote.outputSchema.type).toBe("object");
    expect(tools.listNotes.outputSchema).toMatchObject({ type: "object", required: ["notes"] });
  });

  test("create, show, list and delete, as the key's owner", async () => {
    const created = await callTool(backend, adaKey, "createNote", { title: "From an agent", body: "Written over MCP." });
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toMatchObject({ title: "From an agent", body: "Written over MCP.", imageUrl: null });
    expect(JSON.parse(created.content[0]!.text)).toEqual(created.structuredContent);
    const id = created.structuredContent.id as string;
    expect(ownerOf(id)).toBe(ada.id);

    expect((await callTool(backend, adaKey, "showNote", { id })).structuredContent).toMatchObject({ id, title: "From an agent" });
    const listed = await callTool(backend, adaKey, "listNotes");
    expect(listed.structuredContent.notes.map((note: Note) => note.id)).toContain(id);

    expect((await callTool(backend, adaKey, "destroyNote", { id })).structuredContent).toMatchObject({ id });
    expect((await callTool(backend, adaKey, "showNote", { id })).isError).toBe(true);
  });

  test("createNote takes a title alone, and the body defaults as it does over HTTP", async () => {
    const created = await callTool(backend, adaKey, "createNote", { title: "Title only, over MCP" });
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toMatchObject({ title: "Title only, over MCP", body: "" });
  });

  test("a missing note is the endpoint's declared NotFound, as a tool error", async () => {
    const result = await callTool(backend, adaKey, "showNote", { id: "no-such-note" });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({ _tag: "NotFound" });
  });

  test("arguments are checked against the contract's schema before the domain runs", async () => {
    const result = await callTool(backend, adaKey, "createNote", { title: "", body: "" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("title");
    expect(backend.sqlite.query("SELECT id FROM notes WHERE title = ''").get()).toBeNull();
  });
});

/**
 * A note does not exist apart from its owner, through any door: another
 * user's key can neither see nor change it, and the answer is the same
 * uniform 404 a missing note gets.
 */
describe("owner scoping", () => {
  let noteId: string;
  beforeAll(async () => {
    noteId = (await createNote({ cookie: ada.cookie }, { title: "Ada's private note", body: "Only Ada may read this." })).id;
  });

  test("over HTTP, another user's key cannot list, show or delete it", async () => {
    const headers = { authorization: `Bearer ${graceKey}` };
    const list = (await (await backend.fetch("/api/notes", { headers })).json()) as { notes: ReadonlyArray<Note> };
    expect(list.notes.map((note) => note.id)).not.toContain(noteId);

    const show = await backend.fetch(`/api/notes/${noteId}`, { headers });
    const destroy = await backend.fetch(`/api/notes/${noteId}`, { method: "DELETE", headers });
    const missing = await backend.fetch("/api/notes/no-such-note", { headers });
    expect([show.status, destroy.status]).toEqual([404, 404]);
    expect(await show.json()).toEqual(await missing.json());
    expect(ownerOf(noteId)).toBe(ada.id);
  });

  test("over MCP, another user's key cannot list, show or delete it", async () => {
    const listed = await callTool(backend, graceKey, "listNotes");
    expect(listed.structuredContent.notes.map((note: Note) => note.id)).not.toContain(noteId);

    const shown = await callTool(backend, graceKey, "showNote", { id: noteId });
    const destroyed = await callTool(backend, graceKey, "destroyNote", { id: noteId });
    expect(shown).toMatchObject({ isError: true, content: [{ type: "text", text: '{"_tag":"NotFound"}' }] });
    expect(destroyed).toMatchObject({ isError: true, content: [{ type: "text", text: '{"_tag":"NotFound"}' }] });
    expect(ownerOf(noteId)).toBe(ada.id);
  });

  test("the owner's key still sees it, over both", async () => {
    expect((await backend.fetch(`/api/notes/${noteId}`, { headers: { authorization: `Bearer ${adaKey}` } })).status).toBe(200);
    expect((await callTool(backend, adaKey, "showNote", { id: noteId })).structuredContent).toMatchObject({ id: noteId, title: "Ada's private note" });
  });
});
