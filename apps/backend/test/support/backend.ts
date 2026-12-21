/**
 * The backend in-process, for tests: the exact route composition the Worker
 * serves (src/app.ts: typed API, MCP endpoint, docs) over in-memory stand-ins
 * for the infrastructure it leaves open. D1 is bun:sqlite with the committed
 * migrations applied, R2 is a map, the Better Auth session is a test cookie,
 * and the rate limiter counts in memory with the auth tier's real budget
 * (5 per key per minute). Nothing here talks to Cloudflare, and nothing
 * sends email.
 */
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Alchemy from "alchemy";
import * as Drizzle from "alchemy/Drizzle";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Auth } from "../../config/auth.ts";
import { AppDatabase, relations } from "../../config/database/index.ts";
import { RateLimits } from "../../config/rate-limit.ts";
import { Files } from "../../config/storage.ts";
import { AppRoutesLive } from "../../src/app.ts";

const migrationsDir = join(import.meta.dir, "../../migrations");

/**
 * The configuration the backend under test reads, pinned. Config resolves
 * from this record, at build and per request, and never from the
 * environment: CI runs the tests with the repo secrets in its env
 * (APP_NAME among them), so a test that read the environment would pass on
 * a laptop and fail there. A name missing here takes its in-code default,
 * as an unset binding does in the Worker. The values differ from those
 * defaults, so a test that sees one proves the pin holds.
 */
export const testConfig = { APP_NAME: "Test App" } as const;

/** Better Auth owns this table in production (BetterAuthMigrate); tests need only the columns the app reads. */
const authUserTable = `CREATE TABLE user (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, emailVerified integer NOT NULL DEFAULT 0, image text, createdAt integer NOT NULL DEFAULT (unixepoch()), updatedAt integer NOT NULL DEFAULT (unixepoch()))`;

const migrate = (sqlite: Database) => {
  for (const directory of readdirSync(migrationsDir).sort()) {
    const sql = readFileSync(join(migrationsDir, directory, "migration.sql"), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim() !== "") sqlite.run(statement);
    }
  }
  sqlite.run(authUserTable);
};

type Bindable = Parameters<ReturnType<Database["query"]>["all"]>;

/** The slice of the D1 binding API that @effect/sql-d1 drives: prepare, bind, all, raw, batch. */
const d1Over = (sqlite: Database) => {
  const statement = (sql: string, params: ReadonlyArray<unknown>) => ({
    sql,
    params,
    bind: (...next: ReadonlyArray<unknown>) => statement(sql, next),
    all: async () => ({ results: sqlite.query(sql).all(...(params as Bindable)), success: true, meta: {} }),
    raw: async () => sqlite.query(sql).values(...(params as Bindable)),
    run: async () => ({ results: [], success: true, meta: sqlite.query(sql).run(...(params as Bindable)) }),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: ReadonlyArray<ReturnType<typeof statement>>) =>
      sqlite.transaction(() => statements.map((each) => ({ results: sqlite.query(each.sql).all(...(each.params as Bindable)), success: true, meta: {} })))(),
  } as unknown as D1Database;
};

export const SessionCookie = "test-session";

export interface TestUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  /** The Cookie header that signs this user in, like a browser session. */
  readonly cookie: string;
}

/**
 * The whole app over bun:sqlite with the committed migrations. `config`
 * overrides the pinned values, as a product rename would; `sqlite` serves
 * a database another test backend already made, so two can share one.
 */
export const makeTestBackend = async (options: { readonly config?: Readonly<Record<string, string>>; readonly sqlite?: Database } = {}) => {
  const sqlite = options.sqlite ?? new Database(":memory:");
  if (options.sqlite === undefined) migrate(sqlite);

  /** How many D1 clients were opened: alchemy opens one per request scope, as workerd requires. */
  const d1 = { clientsOpened: 0 };
  const sessions = new Map<string, Omit<TestUser, "cookie">>();
  const objects = new Map<string, Uint8Array>();
  const limits = new Map<string, number>();

  const auth = {
    api: {
      getSession: ({ headers }: { readonly headers: Headers }) =>
        Effect.sync(() => {
          const token = /(?:^|;\s*)test-session=([^;]+)/.exec(headers.get("cookie") ?? "")?.[1];
          const user = token === undefined ? undefined : sessions.get(token);
          return user === undefined ? null : { user, session: { token } };
        }),
    },
  } as unknown as Context.Service.Shape<typeof Auth>;

  const files = {
    put: (key: string, bytes: Uint8Array) => Effect.sync(() => void objects.set(key, bytes)),
    get: (key: string) =>
      Effect.sync(() => {
        const bytes = objects.get(key);
        return bytes === undefined ? null : { arrayBuffer: () => Effect.succeed(bytes.slice().buffer) };
      }),
    delete: (key: string) => Effect.sync(() => void objects.delete(key)),
    signReadUrl: (key: string) => Effect.succeed(`https://files.test/${key}?signed`),
  } as unknown as Context.Service.Shape<typeof Files>;

  const rateLimits = {
    global: () => Effect.succeed({ success: true }),
    auth: (key: string) =>
      Effect.sync(() => {
        const count = (limits.get(key) ?? 0) + 1;
        limits.set(key, count);
        return { success: count <= 5 };
      }),
    tooManyRequests: HttpServerResponse.text("Too Many Requests", { status: 429, headers: { "retry-after": "60" } }),
  } as unknown as Context.Service.Shape<typeof RateLimits>;

  const infrastructure = Layer.mergeAll(
    Layer.effect(
      AppDatabase,
      Drizzle.D1(
        Effect.sync(() => {
          d1.clientsOpened++;
          return d1Over(sqlite);
        }),
        { relations },
      ),
    ),
    Layer.succeed(Auth, auth),
    Layer.succeed(Files, files),
    Layer.succeed(RateLimits, rateLimits),
    Alchemy.RuntimeContext.phantom,
  );

  // provideMerge, not provide: the layer build reads the pinned config, and
  // so does every request, because the built context is each request's base.
  const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ ...testConfig, ...options.config }));
  const app = AppRoutesLive.pipe(Layer.provide(infrastructure), Layer.provideMerge(config));
  const { handler, dispose } = HttpRouter.toWebHandler(app, { disableLogger: process.env.BACKEND_TEST_LOGS !== "1" });

  const origin = "http://backend.localhost";
  // Alchemy serves a RuntimeContext per request; nothing in-process reads
  // it, because the stand-ins above replace every binding that would.
  const requestContext = Context.make(Alchemy.RuntimeContext, {} as Context.Service.Shape<typeof Alchemy.RuntimeContext>);

  return {
    origin,
    sqlite,
    objects,
    /** A web fetch against the backend, as the website's /api/* forward would send it. */
    fetch: (input: string | Request, init?: RequestInit) =>
      handler(typeof input === "string" ? new Request(new URL(input, origin).toString(), init) : input, requestContext),
    /** A signed-in browser user: the row Better Auth would hold, and the cookie that resolves to it. */
    signIn: (email: string, name = ""): TestUser => {
      const id = crypto.randomUUID();
      sqlite.query("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").run(id, name, email);
      const token = crypto.randomUUID();
      sessions.set(token, { id, email, name: name || email });
      return { id, email, name: name || email, cookie: `${SessionCookie}=${token}` };
    },
    /** Failed key attempts so far, per limiter key. */
    limits,
    d1,
    dispose,
  };
};

export type TestBackend = Awaited<ReturnType<typeof makeTestBackend>>;

/** Creates an agent key from a browser session, the only way one is made, and returns the secret. */
export const createAgentKey = async (backend: TestBackend, user: TestUser, name = "test key", options: { readonly expiresInDays?: number } = {}) => {
  const response = await backend.fetch("/api/agent-keys", {
    method: "POST",
    headers: { cookie: user.cookie, "content-type": "application/json" },
    body: JSON.stringify({ name, ...options }),
  });
  if (response.status !== 200) throw new Error(`creating a key failed: ${response.status} ${await response.text()}`);
  return (await response.json()) as { agentKey: { id: string; prefix: string; name: string; expiresAt: string | null }; key: string };
};
