import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { STACK } from "../../../identity.ts";
import { agentKeyPrefixFor } from "../src/contracts/agent-key-format.ts";
import { AgentKeyLength, AgentKeyPrefix, isWellFormedAgentKey } from "../src/contracts/index.ts";
import { generateAgentKey, hashAgentKey } from "../src/domain/agent-keys.ts";
import { crossSiteWriteMessage } from "../src/middlewares/authentication.ts";
import { createAgentKey, makeTestBackend, type TestBackend, type TestUser } from "./support/backend.ts";
import { mcpPost, rpcResult } from "./support/mcp.ts";

/**
 * Agent keys: made from a browser session only, shown once, stored as a
 * SHA-256 hash, optionally expiring, resolved to the same user the session
 * resolves to (and named as the credential), and rejected uniformly (401)
 * when unknown, revoked or expired, with failed attempts counted against
 * the auth rate limit.
 */

const rejected = { _tag: "Unauthorized", message: "Unknown, revoked or expired agent key" };
const day = 86_400_000;

let backend: TestBackend;
let ada: TestUser;

beforeAll(async () => {
  backend = await makeTestBackend();
  ada = backend.signIn("ada@example.com", "Ada");
});
afterAll(() => backend.dispose());

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

describe("creating a key", () => {
  test("returns the secret once and stores only its hash", async () => {
    const created = await createAgentKey(backend, ada, "laptop");
    expect(created.key.startsWith(AgentKeyPrefix)).toBe(true);
    expect(created.key).toHaveLength(AgentKeyLength);
    expect(created.agentKey.prefix).toBe(created.key.slice(0, AgentKeyPrefix.length + 8));

    const row = backend.sqlite.query("SELECT * FROM agent_keys WHERE id = ?").get(created.agentKey.id) as Record<string, unknown>;
    expect(row.key_hash).toBe(await Effect.runPromise(hashAgentKey(created.key)));
    expect(JSON.stringify(row)).not.toContain(created.key);

    const listed = await backend.fetch("/api/agent-keys", { headers: { cookie: ada.cookie } });
    const body = await listed.text();
    expect(listed.status).toBe(200);
    expect(body).toContain(created.agentKey.prefix);
    expect(body).not.toContain(created.key);
  });

  test("is session-only: an agent key cannot list, create or revoke keys", async () => {
    const { key, agentKey } = await createAgentKey(backend, ada);
    const list = await backend.fetch("/api/agent-keys", { headers: bearer(key) });
    const create = await backend.fetch("/api/agent-keys", {
      method: "POST",
      headers: { ...bearer(key), "content-type": "application/json" },
      body: JSON.stringify({ name: "minted by an agent" }),
    });
    const revoke = await backend.fetch(`/api/agent-keys/${agentKey.id}`, { method: "DELETE", headers: bearer(key) });
    expect([list.status, create.status, revoke.status]).toEqual([401, 401, 401]);
  });

  test("rejects a blank name with the contract's ValidationError", async () => {
    const response = await backend.fetch("/api/agent-keys", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { _tag: string })._tag).toBe("ValidationError");
  });

  test("cannot ride the session from another host of the site: the simple POST a preview page could send mints nothing, in browsers that send Sec-Fetch-Site and in older ones that send only Origin", async () => {
    const keys = () => backend.sqlite.query("SELECT count(*) AS count FROM agent_keys").get();
    const before = keys();
    // What a page elsewhere can send without a preflight: no Content-Type, the SameSite=Lax cookie riding along.
    const fromElsewhere: ReadonlyArray<Record<string, string>> = [{ "sec-fetch-site": "same-site" }, { origin: "http://another-preview.localhost" }];
    for (const from of fromElsewhere) {
      const response = await backend.fetch("/api/agent-keys", { method: "POST", headers: { cookie: ada.cookie, ...from }, body: new Blob(['{"name":"x"}']) });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ _tag: "Unauthorized", message: crossSiteWriteMessage });
    }
    expect(keys()).toEqual(before);
  });
});

describe("using a key", () => {
  test("resolves to the same user as the session, and names itself as the credential", async () => {
    const { key, agentKey } = await createAgentKey(backend, ada, "laptop");
    const viaKey = await backend.fetch("/api/me", { headers: bearer(key) });
    const viaSession = await backend.fetch("/api/me", { headers: { cookie: ada.cookie } });
    expect(viaKey.status).toBe(200);
    const user = { id: ada.id, email: ada.email, name: "Ada" };
    expect(await viaKey.json()).toEqual({ ...user, credential: { _tag: "AgentKey", id: agentKey.id, name: "laptop", prefix: agentKey.prefix } });
    expect(await viaSession.json()).toEqual({ ...user, credential: { _tag: "Session" } });
  });

  test("records when it was last used", async () => {
    const { key, agentKey } = await createAgentKey(backend, ada);
    const before = backend.sqlite.query("SELECT last_used_at FROM agent_keys WHERE id = ?").get(agentKey.id) as { last_used_at: number | null };
    expect(before.last_used_at).toBeNull();
    await backend.fetch("/api/notes", { headers: bearer(key) });
    const after = backend.sqlite.query("SELECT last_used_at FROM agent_keys WHERE id = ?").get(agentKey.id) as { last_used_at: number | null };
    expect(after.last_used_at).toBeNumber();
  });

  test("a revoked key is a 401, and revoking twice keeps the first timestamp", async () => {
    const { key, agentKey } = await createAgentKey(backend, ada);
    expect((await backend.fetch("/api/notes", { headers: bearer(key) })).status).toBe(200);

    const revoked = await backend.fetch(`/api/agent-keys/${agentKey.id}`, { method: "DELETE", headers: { cookie: ada.cookie } });
    expect(revoked.status).toBe(200);
    const first = ((await revoked.json()) as { revokedAt: string }).revokedAt;
    const again = await backend.fetch(`/api/agent-keys/${agentKey.id}`, { method: "DELETE", headers: { cookie: ada.cookie } });
    expect(((await again.json()) as { revokedAt: string }).revokedAt).toBe(first);

    const after = await backend.fetch("/api/notes", { headers: bearer(key) });
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual(rejected);
  });

  test("an unknown key reads exactly like a revoked one", async () => {
    const response = await backend.fetch("/api/notes", { headers: bearer(generateAgentKey()) });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(rejected);
  });

  test("is shaped for secret scanners: this app's prefix, one base62 word, and a checksum one slip breaks", async () => {
    const { key } = await createAgentKey(backend, ada, "scanner");
    expect(key).toMatch(new RegExp(`^${AgentKeyPrefix}[0-9A-Za-z]{49}$`));
    expect(isWellFormedAgentKey(key)).toBe(true);

    // One character of the random part changed: same shape, broken checksum.
    const at = AgentKeyPrefix.length + 5;
    const slipped = key.slice(0, at) + (key[at] === "A" ? "B" : "A") + key.slice(at + 1);
    expect(slipped).toMatch(new RegExp(`^${AgentKeyPrefix}[0-9A-Za-z]{49}$`));
    expect(isWellFormedAgentKey(slipped)).toBe(false);
    const response = await backend.fetch("/api/notes", { headers: bearer(slipped) });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(rejected);
    expect((await backend.fetch("/api/notes", { headers: bearer(key) })).status).toBe(200);
  });

  test("a wrong key is a 401 even with a valid session alongside it", async () => {
    const response = await backend.fetch("/api/notes", { headers: { cookie: ada.cookie, ...bearer("ak_wrong") } });
    expect(response.status).toBe(401);
  });

  test("someone else's key id is a uniform 404 to revoke", async () => {
    const grace = backend.signIn("grace@example.com");
    const { agentKey } = await createAgentKey(backend, grace);
    const response = await backend.fetch(`/api/agent-keys/${agentKey.id}`, { method: "DELETE", headers: { cookie: ada.cookie } });
    expect(response.status).toBe(404);
  });
});

describe("the prefix", () => {
  test("is the stack name in lowercase: STACK in identity.ts names every key, whatever the product is called", () => {
    expect(AgentKeyPrefix).toBe(agentKeyPrefixFor(STACK));
    expect(agentKeyPrefixFor("Proof")).toBe("proof_ak_");
    expect(agentKeyPrefixFor("Acme Tools")).toBe("acme_tools_ak_");
    expect(agentKeyPrefixFor("-My--App2-")).toBe("my_app2_ak_");
    expect(() => agentKeyPrefixFor("--")).toThrow();
  });

  test("never strands a key: one minted before a product rename (APP_NAME, APP_SLUG, ROOT_DOMAIN) still works after it", async () => {
    const { key } = await createAgentKey(backend, ada, "before the rename");
    // The same database, served as the renamed product.
    const renamed = await makeTestBackend({ sqlite: backend.sqlite, config: { APP_NAME: "Renamed App", APP_SLUG: "renamed", ROOT_DOMAIN: "renamed.example" } });
    try {
      const initialize = {
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      };
      expect((await rpcResult(await mcpPost(renamed, key, initialize))).result.serverInfo.name).toBe("Renamed App");
      const me = await renamed.fetch("/api/me", { headers: bearer(key) });
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ id: ada.id, credential: { _tag: "AgentKey", name: "before the rename" } });
    } finally {
      await renamed.dispose();
    }
  });
});

describe("expiry", () => {
  test("is set at creation, in days, and listed; a key without one never expires", async () => {
    const before = Date.now();
    const { agentKey } = await createAgentKey(backend, ada, "a month", { expiresInDays: 30 });
    const expiresAt = Date.parse(agentKey.expiresAt!);
    // Stored to the second, so up to a second early.
    expect(expiresAt).toBeGreaterThan(before + 30 * day - 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 30 * day);
    expect((await createAgentKey(backend, ada, "for good")).agentKey.expiresAt).toBeNull();

    const listed = (await (await backend.fetch("/api/agent-keys", { headers: { cookie: ada.cookie } })).json()) as {
      agentKeys: Array<{ id: string; expiresAt: string | null }>;
    };
    expect(listed.agentKeys.find((each) => each.id === agentKey.id)?.expiresAt).toBe(agentKey.expiresAt);
  });

  test("an expired key is refused like a revoked one, over HTTP and MCP, and counts as a failed attempt", async () => {
    const fresh = await makeTestBackend();
    try {
      const user = fresh.signIn("lin@example.com");
      const { key, agentKey } = await createAgentKey(fresh, user, "short-lived", { expiresInDays: 1 });
      expect((await fresh.fetch("/api/notes", { headers: bearer(key) })).status).toBe(200);

      fresh.sqlite.query("UPDATE agent_keys SET expires_at = unixepoch() - 1 WHERE id = ?").run(agentKey.id);
      const after = await fresh.fetch("/api/notes", { headers: { ...bearer(key), "x-client-ip": "192.0.2.9" } });
      expect(after.status).toBe(401);
      expect(await after.json()).toEqual(rejected);
      expect(fresh.limits.get("agent-key:192.0.2.9")).toBe(1);
      expect((await mcpPost(fresh, key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    } finally {
      await fresh.dispose();
    }
  });

  test("outside 1 to 365 whole days is the contract's ValidationError", async () => {
    for (const expiresInDays of [0, 366, 1.5]) {
      const response = await backend.fetch("/api/agent-keys", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "bad expiry", expiresInDays }),
      });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { _tag: string })._tag).toBe("ValidationError");
    }
  });
});

describe("failed attempts", () => {
  // The harness's limiter is a strict stand-in: this checks what the app
  // counts and how it answers, not what Cloudflare's best-effort counter
  // does at the edge (see config/rate-limit.ts).
  test("count against the auth rate limit per IP: past the limit, the answer is a 429", async () => {
    const fresh = await makeTestBackend();
    try {
      const attempt = () => fresh.fetch("/api/notes", { headers: { ...bearer("ak_guess"), "x-client-ip": "203.0.113.7" } });
      const statuses: Array<number> = [];
      for (let i = 0; i < 6; i++) statuses.push((await attempt()).status);
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
      expect(fresh.limits.get("agent-key:203.0.113.7")).toBe(6);

      // A valid key is never counted, so a busy agent cannot lock itself out.
      const user = fresh.signIn("lin@example.com");
      const { key } = await createAgentKey(fresh, user);
      for (let i = 0; i < 10; i++) await fresh.fetch("/api/notes", { headers: { ...bearer(key), "x-client-ip": "198.51.100.1" } });
      expect(fresh.limits.get("agent-key:198.51.100.1")).toBeUndefined();
    } finally {
      await fresh.dispose();
    }
  });
});
