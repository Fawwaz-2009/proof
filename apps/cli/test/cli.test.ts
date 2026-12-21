import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatAgentKey } from "@app/backend/contract";
import { createAgentKey, makeTestBackend, type TestBackend, type TestUser } from "@app/backend/testing";
import { expectNoKey, json, makeCli } from "./support/cli.ts";

/**
 * The CLI's own commands, whatever the resources: login and logout, the
 * saved config, whoami, and credentials from the environment. Each
 * resource's commands are checked with the resource (test/notes.test.ts).
 */

let backend: TestBackend;
let ada: TestUser;
let grace: TestUser;
let adaKey: string;
let adaKeyView: { id: string; prefix: string };
let dir: string;
let cli: ReturnType<typeof makeCli>["cli"];
let configFile: string;

beforeAll(async () => {
  backend = await makeTestBackend();
  ada = backend.signIn("ada@example.com", "Ada");
  grace = backend.signIn("grace@example.com");
  ({ key: adaKey, agentKey: adaKeyView } = await createAgentKey(backend, ada, "cli"));
  dir = mkdtempSync(join(tmpdir(), "app-cli-test-"));
  ({ cli, configFile } = makeCli(backend, dir));
});
afterAll(async () => {
  await backend.dispose();
  rmSync(dir, { recursive: true, force: true });
});

describe("login and logout", () => {
  test("login checks the key, saves it owner-only, and never prints it", async () => {
    const run = await cli(["login", "--url", backend.origin], { stdin: `${adaKey}\n` });
    expect(run.code).toBe(0);
    expect(run.stdout.join("\n")).toContain("Logged in to http://backend.localhost as ada@example.com");
    expectNoKey(run, adaKey);
    expect(run.requests.map((request) => new URL(request.url).pathname)).toEqual(["/api/me"]);

    expect(statSync(configFile).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "config")).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(configFile, "utf8"))).toEqual({ url: backend.origin, keys: { [backend.origin]: adaKey } });
  });

  test("login never writes the key into an existing file: a new owner-only one replaces it", async () => {
    const loose = join(dir, "loose", "config.json");
    mkdirSync(join(dir, "loose"), { recursive: true });
    writeFileSync(loose, '{"keys":{}}\n', { mode: 0o644 });
    const before = statSync(loose);
    expect(before.mode & 0o777).toBe(0o644);

    const run = await cli(["login", "--url", backend.origin], { stdin: adaKey, env: { APP_CLI_CONFIG: loose } });
    expect(run.code).toBe(0);
    const after = statSync(loose);
    expect(after.ino).not.toBe(before.ino);
    expect(after.mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(loose, "utf8")).keys[backend.origin]).toBe(adaKey);
    expect(readdirSync(join(dir, "loose"))).toEqual(["config.json"]);
  });

  test("login refuses a key the server rejects, and saves nothing", async () => {
    const isolated = join(dir, "rejected.json");
    // Well formed, checksum and all, but nobody's key.
    const unknown = formatAgentKey(crypto.getRandomValues(new Uint8Array(32)));
    const run = await cli(["login", "--url", backend.origin], { stdin: unknown, env: { APP_CLI_CONFIG: isolated } });
    expect(run.code).toBe(4);
    expect(run.stderr.join("\n")).toContain("Unknown, revoked or expired agent key");
    expect(() => statSync(isolated)).toThrow();
  });

  test("login refuses input that is not a key, or a key with a slip in it, before calling the server", async () => {
    const run = await cli(["login", "--url", backend.origin], { stdin: "hunter2" });
    expect(run.code).toBe(2);
    expect(run.requests).toHaveLength(0);
    expect(run.stderr.join("\n")).not.toContain("hunter2");

    const at = adaKey.length - 1;
    const slipped = adaKey.slice(0, at) + (adaKey[at] === "A" ? "B" : "A");
    const typo = await cli(["login", "--url", backend.origin], { stdin: slipped });
    expect(typo.code).toBe(2);
    expect(typo.requests).toHaveLength(0);
    expect(typo.stderr.join("\n")).toContain("ends in a checksum");
    expect(typo.stderr.join("\n")).not.toContain(slipped);
  });

  test("whoami uses the saved URL and key, and names the key", async () => {
    const run = await cli(["whoami", "--json"]);
    expect(run.code).toBe(0);
    expect(json(run)).toEqual({
      id: ada.id,
      email: "ada@example.com",
      name: "Ada",
      credential: { _tag: "AgentKey", id: adaKeyView.id, name: "cli", prefix: adaKeyView.prefix },
    });
    expect(run.requests[0]!.headers.get("authorization")).toBe(`Bearer ${adaKey}`);
    expectNoKey(run, adaKey);

    const text = await cli(["whoami"]);
    expect(text.stdout).toEqual([`Ada <ada@example.com>, with the key "cli" (${adaKeyView.prefix}…)`]);
  });

  test("logout forgets the key; commands then say how to log in", async () => {
    const isolated = join(dir, "logout.json");
    writeFileSync(isolated, JSON.stringify({ url: backend.origin, keys: { [backend.origin]: adaKey } }));
    const out = await cli(["logout"], { env: { APP_CLI_CONFIG: isolated } });
    expect(out.code).toBe(0);
    expect(out.stdout.join("\n")).toContain("Forgot the key for http://backend.localhost");

    const after = await cli(["notes", "list"], { env: { APP_CLI_CONFIG: isolated } });
    expect(after.code).toBe(4);
    expect(after.stderr.join("\n")).toContain("Run login, or set APP_URL and APP_AGENT_KEY");
    expect(after.requests).toHaveLength(0);
  });
});

describe("credentials from the environment", () => {
  test("APP_URL and APP_AGENT_KEY work without any saved config", async () => {
    const { key } = await createAgentKey(backend, grace, "ci");
    const run = await cli(["whoami", "--json"], { env: { APP_CLI_CONFIG: join(dir, "none.json"), APP_URL: backend.origin, APP_AGENT_KEY: key } });
    expect(run.code).toBe(0);
    expect(json(run).email).toBe("grace@example.com");
    expectNoKey(run, key);
  });

  test("a revoked key fails with a readable reason and a nonzero exit", async () => {
    const { key, agentKey } = await createAgentKey(backend, ada, "soon revoked");
    await backend.fetch(`/api/agent-keys/${agentKey.id}`, { method: "DELETE", headers: { cookie: ada.cookie } });
    const run = await cli(["notes", "list", "--json"], { env: { APP_URL: backend.origin, APP_AGENT_KEY: key } });
    expect(run.code).toBe(4);
    expect(run.stdout).toEqual([]);
    expect(run.stderr.join("\n")).toContain("The agent key was rejected");
    expectNoKey(run, key);
  });

  test("APP_AGENT_KEY goes only to the site APP_URL names: a --url elsewhere stops before any request", async () => {
    const run = await cli(["whoami", "--url", "http://other.localhost"], {
      env: { APP_CLI_CONFIG: join(dir, "none.json"), APP_URL: backend.origin, APP_AGENT_KEY: adaKey },
    });
    expect(run.code).toBe(4);
    expect(run.stderr.join("\n")).toContain(`APP_AGENT_KEY belongs to ${backend.origin} (APP_URL), so it is not sent to http://other.localhost`);
    expect(run.requests).toHaveLength(0);
    expectNoKey(run, adaKey);
  });

  test("APP_AGENT_KEY without APP_URL is sent nowhere, not even to the saved site", async () => {
    const isolated = join(dir, "url-only.json");
    writeFileSync(isolated, JSON.stringify({ url: backend.origin, keys: {} }));
    const run = await cli(["whoami"], { env: { APP_CLI_CONFIG: isolated, APP_AGENT_KEY: adaKey } });
    expect(run.code).toBe(4);
    expect(run.stderr.join("\n")).toContain("APP_URL is not set");
    expect(run.requests).toHaveLength(0);
  });

  test("a --url away from APP_URL gets the key saved for that site, never the one in the environment", async () => {
    const { key: graceKey } = await createAgentKey(backend, grace, "env");
    const isolated = join(dir, "other-site.json");
    writeFileSync(isolated, JSON.stringify({ url: "http://other.localhost", keys: { "http://other.localhost": adaKey } }));
    const run = await cli(["whoami", "--json", "--url", "http://other.localhost"], {
      env: { APP_CLI_CONFIG: isolated, APP_URL: backend.origin, APP_AGENT_KEY: graceKey },
    });
    expect(run.code).toBe(0);
    expect(json(run).email).toBe("ada@example.com");
    expect(run.requests.map((request) => request.headers.get("authorization"))).toEqual([`Bearer ${adaKey}`]);
  });

  test("a saved key goes only to the site it was saved for", async () => {
    const isolated = join(dir, "one-site.json");
    writeFileSync(isolated, JSON.stringify({ url: backend.origin, keys: { [backend.origin]: adaKey } }));
    const run = await cli(["whoami", "--url", "http://other.localhost"], { env: { APP_CLI_CONFIG: isolated } });
    expect(run.code).toBe(4);
    expect(run.stderr.join("\n")).toContain("No agent key for http://other.localhost");
    expect(run.requests).toHaveLength(0);
  });

  test("plain http is refused for anything but localhost, before any request", async () => {
    const run = await cli(["whoami", "--url", "http://example.com"], { env: { APP_AGENT_KEY: adaKey } });
    expect(run.code).toBe(2);
    expect(run.stderr.join("\n")).toContain("https");
    expect(run.requests).toHaveLength(0);
  });

  test("a URL carrying credentials is refused without echoing them", async () => {
    const run = await cli(["whoami", "--url", "https://user:example-password@backend.test"]);
    expect(run.code).toBe(2);
    expect(run.stderr.join("\n")).not.toContain("example-password");
    expect(run.requests).toHaveLength(0);
  });
});
