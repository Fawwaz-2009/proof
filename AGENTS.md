# proof

proof is an Effect-native starting template on alchemy v2: one stack,
two workers, a private backend (D1, R2, better-auth) and a public TanStack Start
website that proxies
`/api/*` to the backend over a service binding. The backend is the reference
implementation of the app's architecture; copy its patterns, don't invent
new ones. Concept questions (what a proof is, why hashed ports, the view
concept) live in `docs/faq.md`, and how files are named and split in
`docs/file-tree.md`.

Keep this file under 32 KB, with the rules first: Codex reads no further by
default. What describes a single part of your app goes last, or in `docs/`.

## The loop: every issue ends in a PR

An issue is done when a pull request exists, never when you say "done":

1. Work in a worktree (`bun scripts/wt.ts <name>`), never on a shared
   checkout.
2. Open the PR against `main` when the change is complete and the
   verification gate passes (`bun run check`).
3. The PR description is the **proof brief**. Use this shape:

   ```markdown
   ## What changed

   <the change, mapped to the issue's acceptance criteria>

   ## What fought back

   <errors hit, judgement calls, anything a diff cannot show>

   ## How to check the proof

   <exact steps on the preview URL: route, input, expected result>
   ```

The reviewer tests the running preview and comments; they do not review
the diff first. Merging ships production.

## First run (fresh clone)

A fresh clone is not ready to deploy: the repo secrets do not exist yet,
and production sign-in needs a real sender. The setup flow (identity
tokens, the one hand-made Cloudflare credential, the ceremony that mints
the CI token and R2 keys and writes every secret, then the first pull
request) is driven by the getting-started prompt on the project site.
The two commands an agent needs:

    bun run update-stack-secrets   # mint CI token + R2 keys, write repo secrets
    bun run wt <name>              # a worktree for the first change

update-stack-secrets reads its inputs from the environment (GITHUB_OWNER,
GITHUB_REPO, APP_NAME, APP_SLUG, ROOT_DOMAIN, AUTH_EMAIL_FROM) and is
safe to re-run whenever those values change. Re-running ROTATES the CI
token and the R2 key pair: any already-deployed stage keeps running with
the previous (now deleted) keys, so redeploy the stage right after:
`bunx alchemy deploy --stage prod --yes` for production. Rotating without
redeploying breaks image signing and the sender silently. It
authenticates with the stored admin profile (--profile admin): run
`bunx alchemy profile edit --profile admin --reconfigure Cloudflare`
first (the profile must
hold an API token: OAuth logins cannot mint the child tokens), or the
mint fails with Unauthorized. NEVER run it from CI:
it holds the trust root. NEVER run it before the admin credential
exists: see the header of stacks/github.ts for the permission list and
the walkthrough.

Production is exactly the stage named prod: only deploy-prod.yml deploys
it, and email capture, hostnames, and the dev OTP confinement key on the
literal name. Never deploy another stage name to a real domain.

## Commands

    alchemy dev                  # both workers locally (backend 23454, website 22343)
    alchemy deploy --stage X     # provision + deploy a stage
    cd apps/backend && tsc       # backend typecheck
    cd apps/web && tsc           # web typecheck
    bun run test                 # bun test: backend (HTTP, MCP, docs), CLI, web contract
    bun run cli --help           # the CLI, against any stage (see Agent doors)

## The two phases

Alchemy workers run in two phases, and the type system enforces the split:

- **Init** (`Effect.gen` inside `Cloudflare.Worker<...>()`): runs at deploy and
  at cold start. May require only `Tag | PlatformServices | WorkerServices`.
  May NOT require `RuntimeContext` — there is no request during init.
- **Runtime** (`fetch` in the returned shape): per request. May require
  `RuntimeContext | Scope | HttpServerRequest` — alchemy serves the real
  context per request.

Everything the routes need must be provided INTO the router before
`HttpRouter.toHttpEffect` (the discharge edge). Consumers come before
providers in the pipe: each `Layer.provide` discharges requirements already
accumulated, so a later layer can never satisfy an earlier one.

### Why domain code yields everything

The yield chain IS the provisioning chain. A resource (the D1 binding, the
R2 bucket) only exists during init: that is where `worker.ts` reads
`Config`, yields `FilesBucket`, and builds the services that wrap those
resources. A domain function never imports a resource or calls a service
directly, it declares what it needs with `yield*` (`AppDatabase`, `Files`,
`CurrentUser`) and lets the requirement flow upward:

    domain/notes.ts      yield* AppDatabase   (requirement declared)
    worker.ts init gen   AppDatabase built from the D1 binding, provided
    fetch handler        closes over the BUILT service; per request only
                         request-scoped requirements remain (CurrentUser)

Follow `Notes` for the canonical trace: `makeNotes` yields `AppDatabase`,
`Files`, and `makeBuildNoteView` when it is CONSTRUCTED (init), so its
methods carry only `CurrentUser` at runtime. Three rules follow:

1. Never import a resource outside `config/`; resources are init-phase
   values, and reaching for one from domain or controller code bypasses
   the provision chain and dies at the discharge edge (type error).
2. Never call a service function directly; yield the service. The yield
   is what makes the init phase build and provide it.
3. If the type system says a requirement is missing at the discharge
   edge, the fix is always a `Layer.provide` upstream, never a cast.

## The layers

| Layer           | Location           | Job                                                         |
| --------------- | ------------------ | ----------------------------------------------------------- |
| Contract        | `src/contracts/`   | endpoints, schemas, limits, middleware declaration          |
| Controller      | `src/controllers/` | yields services, adapts payloads to domain inputs           |
| Domain          | `src/domain/`      | business rules as an Effect service; yields config services |
| View            | `src/views/`       | `buildXxxView` factories: domain row → wire shape with URLs |
| Tools           | `src/tools/`       | MCP tools cut from endpoints; handlers call the domain      |
| Config services | `config/`          | infra resources wrapped as services (see below)             |

Dependency direction: controller → domain → config services, and tool →
domain the same way. Resources appear only inside `config/`; nothing above
depends on alchemy types. `src/app.ts` composes the doors (the HttpApi,
`/api/mcp`, the docs) with the middlewares and domain services they share,
leaving only infrastructure for `worker.ts` to provide; the backend tests
provide in-memory stand-ins for the same composition.

### The file tree is the architecture

The table says which folder. These say which file. Read `docs/file-tree.md`
before you add a resource, or give one a second ability: it has the reasons,
Basecamp's Fizzy as the model, and one ability written out in full.

1. A thing is a file, under the word its screen has, never the table's or the
   vendor's: `notes.ts`. Two things never share a word.
2. What it can do is a folder beside it, one file per ability:
   `notes/pinnable.ts`. The filter or the order that comes from an ability is
   in that file too.
3. The thing's own file opens with its abilities (`yield* makePinnable`), so
   its first lines are the list of what it can do. It finds the row and
   checks whose it is, then hands the row on.
4. Actions are nouns you create or delete: `POST /notes/:id/pin`.
5. State is never a flag. What can be undone is a row of its own
   (`note_pins`); what can't is the time it happened (`revoked_at`).
6. An event is written where it happens, in the ability's own method and in
   the same D1 batch as the change. What reacts to it reads the event.
7. What several things share is in `domain/concerns/`.
8. Every layer and `test/` use the same word, and a nested resource gets a
   nested folder: `contracts/notes/pins.ts`, `controllers/notes/pins.ts`.
9. Don't split ahead: one file until there is a second ability.

## The service idiom

Every infra/resource wrapper and domain module uses the same idiom:

    export class X extends Context.Service<X>()("AppApi/X", {
      make: Effect.gen(function* () {
        const dep = yield* SomeDependency;   // resolved once at build
        return { /* methods; effects require only request-scoped things */ };
      }),
    }) {
      static readonly Live = Layer.effect(X, this.make).pipe(
        Layer.provide(<the layers that serve this service's requirements>),
      );
    }

Rules:

- `make` resolves build-time dependencies once per isolate; method results
  carry only request-scoped requirements (e.g. `CurrentUser`).
- Requirements between services are discharged at the worker's discharge
  edge, consumers before providers.
- The worker's own gens stay inline (matching the shape
  `Cloudflare.Worker<Backend>()("Backend", Effect.gen(...), Effect.gen(...))`).

## Dependency management (Effect conventions)

Dependencies enter services and builders through the Effect context only:
`yield* SomeTag`. The R channel documents the requirement and Effect infers
every type. Passing a service, or a resolved service handle, as a function
argument is a huge red flag: it is the factory shape the service idiom
replaces, and it immediately forces hand-written type annotations (for
example `type FilesService = Effect.Success<typeof Files>`) where yielding
the tag infers everything. If a hand-written annotation exists to type a
parameter, the parameter is the bug.

When a builder needs a service, the builder is itself an Effect that yields
the service and returns the built value:

    export const devFilesRoutes = Effect.gen(function* () {
      const files = yield* Files;
      return HttpRouter.addAll([/* handlers close over files */]);
    });

Callers resolve it where the requirement is already discharged (worker
init / the discharge edge):
`yield* Effect.provide(devFilesRoutes, Files.Live)`.

## Validation placement

- The contract schema declares shape and the declared limits (for multipart:
  `HttpApiSchema.asMultipart({ maxTotalSize })` — the parser enforces it
  mid-stream and rejects before the domain runs).
- The domain enforces reality: ownership, business rules. Ownership checks
  are uniform 404s ("does not exist apart from its owner"). A rule only one
  door's input can break stays at that door: only multipart carries image
  bytes, so the notes controller checks an image's exact size.
- Views never contain storage keys or infra types; they expose URLs.

## Images / uploads (multipart through the app)

`POST /api/notes` is a multipart endpoint (`HttpApiSchema.asMultipart`): the
contract schema enforces the content-type whitelist (makeFilter) and bounds
the whole request (the parser's maxTotalSize: the image limit plus room for
the text fields and the multipart framing, rejected mid-stream before the
domain runs), the controller reads the persisted file part via the
in-memory filesystem (`config/memory-fs.ts`) and holds the image to its
exact limit, the domain puts bytes to R2 and writes the row, and
the view exposes `imageUrl` from `Files.signReadUrl`: a presigned R2 GET URL
(15-min TTL). Deployed, signing uses the ceremony-minted S3 credentials
(aws4fetch) against real R2. Under `alchemy dev`, signing goes through
alchemy's presign binding (`Cloudflare.R2.PresignGetObject`) against the
backend Worker's own local S3 endpoint, so image URLs are absolute localhost
URLs that resolve against the simulator. The browser loads images directly;
no presigned PUT, no base64, no bytes in JSON.

Credential + memory rules:

- Deployed image signing uses the key pair `R2_ACCESS_KEY_ID` +
  `R2_SECRET_ACCESS_KEY` (Object Read scoped to the bucket) minted by the
  ceremony (`stacks/github.ts`); the account id is not user-provided:
  worker.ts derives it from the authenticated account
  (CloudflareEnvironment) and binds it as `R2_ACCOUNT_ID`. They are
  required: absent values fail loudly rather than serving broken image
  URLs. Unifying deployed signing on alchemy's presign binding (which
  mints its own per-Worker token) is impossible on current Cloudflare
  rules and is not planned: minting requires the caller to hold
  `Account API Tokens Write`, and Cloudflare rejects any account-owned
  token carrying it ("sub-token is not allowed to have permissions to
  manage other tokens"), so the API-minted CI credential can never mint
  at deploy time. Verified against the API 2026-10-10. The credential
  kinds, for future debugging: `cfut_` = user token (the only kind that
  can mint; created at My Profile > API Tokens), `cfat_` = account-owned
  token (can never hold `Account API Tokens` Edit, whatever created it);
  both are 53 chars, so the prefix is the discriminator, not length.
  `/user/tokens/verify` answers "Invalid API Token" for `cfat_` tokens:
  false negative, they are account-scoped, not user-scoped.
- Local dev needs no R2 credentials at all: alchemy's presign binding
  takes its local branch under `ALCHEMY_DEV`, which `alchemy dev` injects
  into the worker isolate, and serves the simulator bucket on the Worker's
  local S3 endpoint. Do NOT bind `ALCHEMY_DEV` into the worker props env:
  that name collides with alchemy's own env handling and every request
  500s; read the ambient value instead.
- `config/memory-fs.ts` holds in-flight upload bytes in the isolate (128MB
  shared across concurrent requests). `maxTotalSize` bounds a single request;
  keep concurrent in-flight uploads x maxTotalSize well under 128MB. Verified
  by `apps/backend/test/memory-fs.test.ts` (bun test): 16 concurrent 1MB
  uploads per wave, zero residue across waves.
- For large files, switch the endpoint payload to
  `HttpApiSchema.asMultipartStream` (constant memory, manual part handling) —
  the frontend contract does not change.
- Refused requests surface as a typed 400 `ValidationError` via
  `SchemaErrorHandlerLive` (`src/middlewares/schema-error.ts`): schema
  decode failures with the checker's message, and the multipart parser's
  limits, which it raises as a defect, with the limit that was hit, read
  from the endpoint's own `asMultipart` declaration. Do not declare
  `maxFileSize` to hold a file to an exact size: the parser counts the
  part's own headers toward it, so a file of exactly the limit fails.
  Check the size where the file is read, as the notes controller does.

## Auth

better-auth instance is built once (`Auth.Live`) and mounted as a raw
catch-all at `/api/auth/*`. The contract middleware declares
`requires: RuntimeContext` (session resolution consults the ambient context
per call), which is why `worker.ts` has
`Layer.provide(Alchemy.RuntimeContext.phantom)` at the discharge edge:
satisfied at build, served for real per request. `CurrentUser` is provided
per request by the middleware; views never require it directly.

Every auth cookie is `Secure` on every deployed stage and never under
`alchemy dev` (Safari refuses a Secure cookie on `http://localhost`):
`config/auth.ts` says so through `defaultCookieAttributes`, because Better
Auth's own guess reads `NODE_ENV`, which a Worker doesn't set. NEVER turn on
`useSecureCookies`: it renames the cookies and signs everyone out. A Secure
cookie needs https, so the website's entry (`apps/web/src/server.ts`)
answers plain http with a 308 to https and sends HSTS. Better Auth renews a
session, and its cookie, once a day, and only the website's session read
(`apps/web/src/auth.functions.ts`) can pass that cookie to the browser: any
other session read passes `disableRefresh`.

Email recipients are NEVER fake. NEVER trigger an email send (or an auth
flow that sends) against a live transport with a placeholder recipient
(`test.local`, `example.com`, invented inboxes): bounces from fake
recipients permanently damage the sending domain's reputation. Local and
preview stages capture and never send; only the `prod` stage delivers.
On capture stages an address whose local part is exactly six digits
signs in with those digits (`123456@dev.example.com`): the code lives
in the address, so there is no mailbox to read and no way to see
another address's code. Production ignores the format and mails a
random code. When testing anything that can really send, use a
real, verified inbox supplied at test time (env or secret), never an
address committed to the source tree.

Agent keys (`src/domain/agent-keys.ts`) are the other way in: the stack
name in lowercase and `_ak_` (`proof_ak_` for `STACK = "Proof"` in
`identity.ts`), 32 random bytes in base62 and a CRC32 checksum, shaped so
secret scanners can recognise a leaked one (the format is
`src/contracts/agent-key-format.ts`). The prefix derives from STACK, the
literal set once at clone time, so a product rename (APP_NAME, APP_SLUG)
never strands an issued key, and there is no prefix to rename by hand. A
key is shown once at creation and stored as a SHA-256 (a high-entropy
token needs no slow hash), with a short visible prefix, created and
last-used times, an optional expiry (1 to 365 days, set at creation), and
a revoke. Two middlewares, chosen per group:

- `Authenticated`: the session only. Key management, and anything you
  add like a profile, billing, or whatever grants or widens access. Its security scheme
  is the session cookie, so the API docs say so; the cookie is not read
  by that declaration: Better Auth still resolves the session.
- `AgentAuthenticated`: `Authorization: Bearer <key>`, or the session
  when no key is sent, both providing the same `CurrentUser`. A presented
  key never falls back to the session. Unknown, revoked and expired keys
  get the same 401, and failed attempts count against the auth rate-limit
  tier keyed `agent-key:<ip>`; valid keys are never counted. That limit is
  best-effort (Cloudflare counts per location and eventually, so attempts
  can run well past 5 a minute before a 429); keys are 256 random bits,
  and that is what makes guessing one hopeless, not the limit.

`/api/mcp` takes keys only, never the session.

A write (anything but GET and HEAD) that rides the session must come from
the site's own pages: when the browser's `Sec-Fetch-Site` says anything
but `same-origin`, both middlewares refuse it with a 401 before the
session is consulted. A browser too old to send that header (Safari
before 16.4) still sends `Origin` with a write, so without the header an
Origin on any host but the request's own is refused the same way. A page
on another host of the same site (every preview is one) could otherwise
send a simple POST that carries the SameSite=Lax cookie. Requests with
neither header, and every agent-key request, are unaffected.

Every door also provides `CurrentCredential`: the session, or the agent
key (id, name, prefix) the request carried, and stamps it on the
request's log lines. Domain code that must tell callers apart, say for an
audit trail, yields it; nothing else has to mention it. Keys have no
scopes yet. When they get them, the check goes in `agentKeyOwner`
(`src/middlewares/authentication.ts`), the one function every door
resolves a key through.

## Agent doors: every resource ships three

A resource that agents operate ships three doors in one PR: HTTP endpoints
(the contract), MCP tools (`src/tools/`), and CLI commands (`apps/cli`),
each with tests. Notes is the exemplar: copy its files, never a new shape.

- Every door calls the same domain method. Tools and commands never call
  the app over HTTP from inside the Worker, and never re-implement a rule:
  owner scoping (uniform 404s) lives in the domain, so it holds for every
  door at once.
- Agent-operated groups take `.middleware(AgentAuthenticated)`; see Auth
  for what stays session-only.
- Annotate every endpoint with
  `OpenApi.annotations({ summary, description })`. The summary is the
  docs title and the tool title; the description is what an agent reads
  to decide on a call, so write it for one: what it does, what it
  returns, what each failure means.
- A tool is `endpointTool(Endpoint)`: name, title, description, success
  and failure come from the endpoint, and the hints from the method (GET
  read-only and idempotent, DELETE destructive). Its parameters are the
  endpoint's whole input: path params, query and JSON payload fields in
  one struct. An input a JSON tool call cannot carry is never dropped:
  a multipart payload or declared headers will not compile without
  `{ parameters }`. A non-struct part, or a field in two places, throws
  at startup. createNote is multipart, so its tool takes
  `Schema.Struct(NoteFields)` and no image (images stay HTTP and CLI
  only). A new resource never touches `src/mcp.ts`.
- A command validates its flags with the contract's field schemas
  (`Flag.withSchema(NoteFields.title)`), calls the typed client, and
  prints through `printResult`: readable text by default, the endpoint's
  success schema as JSON under `--json`. It never prints the key. A new
  contract error fails the CLI's build until it has an exit code in
  `contractFailures` (`apps/cli/src/errors.ts`).

Files a new resource `x` touches (under `apps/backend` unless noted):

| File                                                    | Change                                                            |
| ------------------------------------------------------- | ----------------------------------------------------------------- |
| `config/database/schema.ts` + `migrations/<generated>/` | the table; `bun run db:generate <name>`, then commit both         |
| `src/contracts/x.ts`, `src/contracts/index.ts`          | annotated endpoints and the group; `.add(XApi)`                   |
| `src/domain/x.ts`, `src/app.ts`                         | the service; `Layer.provide(XLive)` in `AppRoutesLive`            |
| `src/views/x.builder.ts`                                | only when the wire shape differs from the row                     |
| `src/controllers/x.ts`, `src/controllers/index.ts`      | the handlers; add them to `ApiHandlers`                           |
| `src/tools/x.ts`, `src/tools/index.ts`                  | toolkit and handlers; add them to `AppToolkit`, `AppToolHandlers` |
| `apps/cli/src/commands/x.ts`, `apps/cli/src/program.ts` | the command group; add it to `withSubcommands`                    |
| `test/x.test.ts`, `apps/cli/test/x.test.ts`             | the tests below                                                   |

An ability for a resource that is already there, such as pinning a note,
gets files of its own in the same places; `docs/file-tree.md` lists them.

Run `bun run db:generate <name>` before the first `bun run dev`: the dev
deploy generates a migration itself when the schema is ahead of the
snapshots, under a random name. Generated migrations are not formatted
(`.prettierignore`), so `bun run check` passes on them as written.

`test/doors.test.ts` reads the contract and the toolkit and checks, for
every endpoint and tool at once: a 401 without a credential, the same 401
for a revoked key (even beside a session), session-only endpoints refusing
keys, a summary and description on every endpoint, and every tool's title,
description and hints matching its endpoint. A new resource gets those
cases without writing them. Its own tests (`bun run test`; `bun run check`
runs it) are what only it knows:

- HTTP: every endpoint as the owner, with a key and with the session.
- Owner scoping: user A's key gets a 404 for user B's rows over HTTP,
  MCP and the CLI, and the rows stay untouched.
- MCP: tools/list carries its schemas; tools/call returns a success and a
  declared failure (`isError`).
- CLI: each command against the test backend, as text and as `--json`.

Copy `apps/backend/test/notes.test.ts` and `apps/cli/test/notes.test.ts`.
`makeTestBackend()` (`@app/backend/testing`) runs the real `AppRoutesLive`
over bun:sqlite with the committed migrations applied, and in-memory auth,
files and rate limits: `signIn(email)` returns a user with a session
cookie, `createAgentKey(backend, user)` mints a key, and `backend.fetch`
is the whole app. `test/support/mcp.ts` speaks JSON-RPC to it, and
`makeCli(backend, dir, env)` (`apps/cli/test/support/cli.ts`) runs the
real command tree against it. `mcp.test.ts`, `cli.test.ts`,
`docs.test.ts` and `doors.test.ts` cover the transport, the CLI's own
commands, the docs and the doors; a new resource never edits them.

Tests never read the environment. CI runs them with the repo secrets in
its env, so a test that did would pass locally and fail there. The
backend's `Config` resolves from `testConfig` in the harness, and the
CLI's from the `env` given to `makeCli`. A value a test asserts goes in
one of those, not in a default it hopes is unset.

## Web forms

One pattern, no drift: every form is react-hook-form + an Effect Schema
(Standard Schema resolver) + TanStack Query useMutation; field errors
render under their input, server errors in one alert. The only per-form
difference is the client a mutation calls: the contract bridge for
`/api/*` (`contractMutation`, see below), better-auth's client for
`/api/auth/*` (see `apps/web/src/routes/login`).

## Web data: the contract bridge

Every read and write against `/api/*` goes through
`apps/web/src/client/contract.ts` (`contractQuery`, `contractMutation`),
never through `Effect.runPromise` on the typed client inside a component:

- `data` is a `Result`: the endpoint's success, or a failure the contract
  declares (the endpoint's own errors plus its middlewares'). Match the
  failure with `Match.valueTags`, so a new contract error fails the build
  until every screen says something about it.
- `isError` and route `errorComponent`s mean the unexpected only:
  transport, decoding, defects. Declared failures never retry.
- The query cache holds JSON from a codec derived from the endpoint, and
  `select` decodes it, so rows and errors cross SSR as class instances.
  Never strip prototypes by hand. Verified by
  `apps/web/test/contract.test.ts` (bun test).
- Route loaders warm the cache and return nothing but plain JSON:
  `await queryClient.query(...)`, never `return` its value. `query()`
  applies `select`, so its value holds class instances, and SSR cannot
  serialize those as loader data. The page renders on the server, then
  hydration fails and it goes blank. A plain value only the server knows
  (the agent-keys page returns the site's origin) is fine.
- A mutation's `onSuccess` also runs for declared failures: check
  `Result.isSuccess` before resetting a form or invalidating.

## Migrations

`Drizzle.Schema` runs drizzle-kit generate inside the deploy: schema module
(`config/database/schema.ts`) is diffed against the latest committed
snapshot, and the D1 resource applies pending SQL per database
(`__alchemy_migrations` bookkeeping). Migration files under
`apps/backend/migrations/` are committed source: generate locally, commit,
every environment replays its own delta. Never hand-edit snapshots.

Better Auth's tables are not in that schema: `@alchemy.run/better-auth`
migrates them inside the deploy too (the `BetterAuthMigrate` action, which
runs on every new stage and whenever the auth schema changes) by
introspecting D1 through better-auth and kysely. D1 keeps internal
`_`-prefixed tables (`_cf_KV`) that refuse introspection with SQLITE_AUTH,
so both packages carry a patch that skips them (`patches/`, keyed in
`patchedDependencies` of the root `package.json`). The key is the exact
version: when you bump `better-auth` or `kysely`, rename the patch file
and its key to the new version, and regenerate the hunk if it no longer
matches. A stale key does not fail `bun install`; bun prints
`no longer applies` and installs the package unpatched.

## Worktrees (parallel agents and developers)

One command sets up an isolated worktree:

    bun run wt <name>           # ../<repo>-wt/<name>, branch <name>
    bun run wt --list           # existing worktrees
    bun run wt --remove <name>  # remove worktree + branch

It copies `.env` from the main checkout (untracked files do not follow
branches), runs `bun install`, and prints the exact commands. Inside a
worktree:

- Run `bun run dev --stage dev-<name>`: that stage's own D1, R2 bucket, and
  deterministic port. NEVER a bare `bun run dev` in a worktree: the default
  stage is shared across worktrees and the sessions would collide.
- If the root `.env` changed after the worktree was created, re-copy it.
- Commit and open PRs from the worktree as usual (same repository). Every
  PR gets its own isolated `pr-N` preview stage with the URL posted on the
  PR; closing the PR destroys the stage.
