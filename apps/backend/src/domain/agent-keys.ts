/**
 * The agent-keys domain as a service. A key is a random 256-bit token shown
 * once; only its SHA-256 is stored, so a database leak yields no working
 * keys. A high-entropy token needs no slow hash: nobody can guess one, so
 * the hash only has to be one-way. Management methods are owner-scoped by
 * the session's `CurrentUser`; `authenticate` is the one method that runs
 * before anyone is known, and it resolves a presented key to its owner.
 * A key can expire: set once at creation, enforced on every use.
 */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";
import { HttpApiError } from "effect/http-api";
import { AppDatabase } from "../../config/database/index.ts";
import { AuthUser } from "../../config/database/auth-tables.ts";
import { AgentKey } from "../../config/database/schema.ts";
import { CreatedAgentKey } from "../contracts/agent-keys.ts";
import { type Credential, CurrentUser, SessionUser } from "../contracts/auth.ts";
import { buildAgentKeyView } from "../views/agent-keys.builder.ts";

export interface CreateAgentKeyInput {
  readonly name: string;
  /** Days until the key stops working; absent for a key that never expires. */
  readonly expiresInDays?: number | undefined;
}

/** A presented key that resolved: its owner, and which key it was. */
export interface AgentKeyOwner {
  readonly user: SessionUser;
  readonly credential: Extract<Credential, { readonly _tag: "AgentKey" }>;
}

const dayMs = 86_400_000;

/** Every key starts with this, so people (and secret scanners) can recognize one. */
export const AgentKeyPrefix = "ak_";

/** How much of a key the list shows: the marker plus eight random characters. */
const visibleLength = AgentKeyPrefix.length + 8;

/** `last_used_at` is refreshed at most once a minute per key, so a busy agent does not write on every request. */
const touchIntervalMs = 60_000;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** A new key: the marker and 32 random bytes, base64url (256 bits of entropy). */
export const generateAgentKey = () => AgentKeyPrefix + base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** The stored form of a key: its SHA-256, hex. */
export const hashAgentKey = (key: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))).pipe(
    Effect.map((digest) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")),
  );

/** Cheap shape check before any hashing or query: anything else cannot be a key. */
const looksLikeKey = (key: string) => key.startsWith(AgentKeyPrefix) && key.length === AgentKeyPrefix.length + 43;

const makeAgentKeys = Effect.gen(function* () {
  const db = yield* AppDatabase;

  return {
    listAgentKeys: () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const rows = yield* db.select().from(AgentKey).where(eq(AgentKey.userId, user.id)).orderBy(desc(AgentKey.createdAt)).pipe(Effect.orDie);
        return { agentKeys: rows.map(buildAgentKeyView) };
      }),

    createAgentKey: (input: CreateAgentKeyInput) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const key = generateAgentKey();
        const keyHash = yield* hashAgentKey(key);
        const expiresAt = input.expiresInDays === undefined ? null : new Date(Date.now() + input.expiresInDays * dayMs);
        const rows = yield* db
          .insert(AgentKey)
          .values({ id: crypto.randomUUID(), userId: user.id, name: input.name, prefix: key.slice(0, visibleLength), keyHash, expiresAt })
          .returning()
          .pipe(Effect.orDie);
        return new CreatedAgentKey({ agentKey: buildAgentKeyView(rows[0]!), key });
      }),

    /** Idempotent: the first revocation's timestamp sticks. Someone else's key is a uniform 404. */
    revokeAgentKey: (id: string) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const rows = yield* db
          .update(AgentKey)
          .set({ revokedAt: sql`coalesce(${AgentKey.revokedAt}, unixepoch())` })
          .where(and(eq(AgentKey.id, id), eq(AgentKey.userId, user.id)))
          .returning()
          .pipe(Effect.orDie);
        const row = rows[0];
        if (!row) return yield* new HttpApiError.NotFound();
        return buildAgentKeyView(row);
      }),

    /**
     * The owner of a presented key and which key it was, or None when the
     * key is unknown, revoked or expired: the three are indistinguishable
     * to the caller on purpose.
     */
    authenticate: (key: string) =>
      Effect.gen(function* () {
        if (!looksLikeKey(key)) return Option.none<AgentKeyOwner>();
        const keyHash = yield* hashAgentKey(key);
        const now = new Date();
        const rows = yield* db
          .select({
            keyId: AgentKey.id,
            keyName: AgentKey.name,
            prefix: AgentKey.prefix,
            lastUsedAt: AgentKey.lastUsedAt,
            userId: AuthUser.id,
            email: AuthUser.email,
            name: AuthUser.name,
          })
          .from(AgentKey)
          .innerJoin(AuthUser, eq(AuthUser.id, AgentKey.userId))
          .where(and(eq(AgentKey.keyHash, keyHash), isNull(AgentKey.revokedAt), or(isNull(AgentKey.expiresAt), gt(AgentKey.expiresAt, now))))
          .limit(1)
          .pipe(Effect.orDie);
        const row = rows[0];
        if (!row) return Option.none<AgentKeyOwner>();
        if (row.lastUsedAt === null || now.getTime() - row.lastUsedAt.getTime() >= touchIntervalMs) {
          yield* db.update(AgentKey).set({ lastUsedAt: now }).where(eq(AgentKey.id, row.keyId)).pipe(Effect.orDie);
        }
        return Option.some<AgentKeyOwner>({
          user: new SessionUser({ id: row.userId, email: row.email, name: row.name || row.email }),
          credential: { _tag: "AgentKey", id: row.keyId, name: row.keyName, prefix: row.prefix },
        });
      }),
  };
});

/** The agent-keys shape, inferred from the constructor. */
export type AgentKeysShape = Effect.Success<typeof makeAgentKeys>;

export class AgentKeys extends Context.Service<AgentKeys, AgentKeysShape>()("@app/AgentKeys") {}

/** Built once per isolate; its Database requirement is discharged at the composition edge. */
export const AgentKeysLive = Layer.effect(AgentKeys, makeAgentKeys);
