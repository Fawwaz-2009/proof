import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MaxImageBytes } from "@app/backend/contract";
import { createAgentKey, makeTestBackend, type TestBackend, type TestUser } from "@app/backend/testing";
import { expectNoKey, json, makeCli } from "./support/cli.ts";

/**
 * The notes commands, the exemplar a new resource's commands copy: each
 * command against the test backend, as readable text and as the API's
 * JSON, flags checked with the contract's schemas, and owner scoping. The
 * key comes from APP_URL and APP_AGENT_KEY, as in CI.
 */

let backend: TestBackend;
let ada: TestUser;
let grace: TestUser;
let adaKey: string;
let dir: string;
let cli: ReturnType<typeof makeCli>["cli"];

beforeAll(async () => {
  backend = await makeTestBackend();
  ada = backend.signIn("ada@example.com", "Ada");
  grace = backend.signIn("grace@example.com");
  adaKey = (await createAgentKey(backend, ada, "cli")).key;
  dir = mkdtempSync(join(tmpdir(), "app-cli-notes-"));
  cli = makeCli(backend, dir, { APP_URL: backend.origin, APP_AGENT_KEY: adaKey }).cli;
});
afterAll(async () => {
  await backend.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const ownerOf = (id: string) => (backend.sqlite.query("SELECT user_id FROM notes WHERE id = ?").get(id) as { user_id: string } | null)?.user_id;

describe("notes", () => {
  test("create, list, show and delete, as readable text and as the API's JSON", async () => {
    const created = await cli(["notes", "create", "--title", "From the CLI", "--body", "Typed all the way.", "--json"]);
    expect(created.code).toBe(0);
    const note = json(created);
    expect(note).toMatchObject({ title: "From the CLI", body: "Typed all the way.", imageUrl: null });
    expect(ownerOf(note.id)).toBe(ada.id);
    expect(created.requests[0]!.headers.get("authorization")).toBe(`Bearer ${adaKey}`);
    expectNoKey(created, adaKey);

    const listed = await cli(["notes", "list", "--json"]);
    expect(json(listed).notes.map((each: { id: string }) => each.id)).toContain(note.id);
    const table = await cli(["notes", "list"]);
    expect(table.stdout[0]).toStartWith("ID\tCREATED\tTITLE");
    expect(table.stdout.join("\n")).toContain(`${note.id}\t`);

    const shown = await cli(["--json", "notes", "show", note.id]);
    expect(json(shown)).toEqual(note);
    const details = await cli(["notes", "show", note.id]);
    expect(details.stdout.join("\n")).toContain("Typed all the way.");

    const deleted = await cli(["notes", "delete", note.id, "--json"]);
    expect(json(deleted)).toEqual(note);
    const gone = await cli(["notes", "show", note.id]);
    expect(gone.code).toBe(3);
    expect(gone.stdout).toEqual([]);
  });

  test("attaches an image as multipart", async () => {
    const png = join(dir, "dot.png");
    writeFileSync(png, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const run = await cli(["notes", "create", "--title", "With a picture", "--image", png, "--json"]);
    expect(run.code).toBe(0);
    expect(json(run).imageUrl).toStartWith("https://files.test/");
    expect([...backend.objects.values()].some((bytes) => bytes.byteLength === 8)).toBe(true);
  });

  test("an image of exactly the limit uploads; a larger one is refused before any request", async () => {
    const atLimit = join(dir, "at-limit.png");
    writeFileSync(atLimit, new Uint8Array(MaxImageBytes));
    const run = await cli(["notes", "create", "--title", "At the limit", "--image", atLimit, "--json"]);
    expect(run.code).toBe(0);
    expect(json(run).imageUrl).toStartWith("https://files.test/");

    const overLimit = join(dir, "over-limit.png");
    writeFileSync(overLimit, new Uint8Array(MaxImageBytes + 1));
    const refused = await cli(["notes", "create", "--title", "Over the limit", "--image", overLimit]);
    expect(refused.code).toBe(2);
    expect(refused.requests).toHaveLength(0);
    expect(refused.stderr.join("\n")).toContain("10 MB");
  });

  test("--body is optional, and a note without one gets the contract's default, not the CLI's", async () => {
    const run = await cli(["notes", "create", "--title", "Title only", "--json"]);
    expect(run.code).toBe(0);
    expect(json(run)).toMatchObject({ title: "Title only", body: "" });
    // The form carries no body at all: the server's schema fills it in.
    expect([...(await run.requests[0]!.formData()).keys()]).toEqual(["title"]);
  });

  test("flags are checked with the contract's schemas before any request", async () => {
    const run = await cli(["notes", "create", "--title", "", "--json"]);
    expect(run.code).toBe(2);
    expect(run.requests).toHaveLength(0);
    expect(run.stderr.join("\n")).toContain("title");
  });

  test("another user's note is not found, exactly like a missing one", async () => {
    const form = new FormData();
    form.set("title", "Grace's note");
    form.set("body", "");
    const created = await backend.fetch("/api/notes", { method: "POST", headers: { cookie: grace.cookie }, body: form });
    const graceNote = ((await created.json()) as { id: string }).id;

    const show = await cli(["notes", "show", graceNote]);
    const destroy = await cli(["notes", "delete", graceNote]);
    const missing = await cli(["notes", "show", "no-such-note"]);
    expect([show.code, destroy.code, missing.code]).toEqual([3, 3, 3]);
    expect(show.stderr).toEqual(missing.stderr);
    expect(ownerOf(graceNote)).toBe(grace.id);
  });
});
