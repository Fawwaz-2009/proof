# FAQ

The education surface, question-shaped because that is how beginners ask.
Task questions (rename, domain, add a feature) are answered where they
arise: `.env.example` comments, the repo's AGENTS.md, and comments at
the code in question. Concept questions live here.

Status: draft. Grows as decisions land.

## Identity

**How do I rename my product?**
Set `APP_NAME` (what people read) and `APP_SLUG` (the hostname prefix) in
`.env`, then redeploy. Every hostname re-derives; nothing in the database
holds an absolute URL. Agent keys keep working: their prefix comes from
the stack name (`proof_ak_` for `Proof`), which a product rename never
touches.

**What is the difference between the slug, the domain, and the name?**
A hostname has two parts: who you are and where you live. All three live
in env, because that is where a product rename happens: `APP_SLUG` is who
you are (the hostname prefix), `ROOT_DOMAIN` is where you live (the zone),
and `APP_NAME` is what people read. Change them in `.env`, redeploy, and
every hostname re-derives; nothing in code or the database carries the
old name or slug. Agent keys carry the stack name instead, which stays.

**Why can't I rename the stack name (`STACK` in `identity.ts`)?**
The stack name is the infrastructure's memory: the scope under which
alchemy remembers every resource it made. Rename it and the next deploy
finds an empty scope and builds a new, empty database and bucket beside
the old ones. Users, sessions, rows: orphaned. It is the one literal in
the repo; everything else derives from it or reads env. The agent-key
prefix derives from it (`Proof` makes `proof_ak_`), which is why a key
can never be stranded: the prefix changes only with the stack, and a new
stack starts with an empty database, so no issued key outlives it anyway.
Product renames happen in `APP_SLUG` and `APP_NAME`, never here.

## The loop

**What is a proof?**
The running preview of one pull request: the real app, isolated, on your
own host. Every PR ships with one, automatically. You do not review
diffs; you check the proof, mark it up, and merge ships it.

**How do multiple agents work at the same time without colliding?**
Each issue gets its own git worktree (`scripts/wt.ts`), its own branch,
its own stage. Dev ports are hashed from project and stage
(`config/domain.ts`), so two projects, two agents, one machine: no
clashes, no port registry.

**Do I need a domain to start?**
No. Cloudflare gives every account `<name>.<account>.workers.dev`, free,
name yours to choose. Day zero runs there. A custom domain is an upgrade:
set `ROOT_DOMAIN`, redeploy, everything re-derives. The moment you want
real email sign-in is the moment you bring a domain: Cloudflare only
sends email from addresses on a zone you control.

## Trust

**What can the CI token do?**
Deploy previews, and nothing else. The ceremony (`bun run
update-stack-secrets`) mints it in-stack, least-privilege. You never paste
a global key into a repo secret.

**When does production deploy?**
On merge to main, never before. The readiness gate blocks the merge from
a half-configured repo: production arms only when every secret checks
green. Production is always the stage literally named prod, deployed
only by deploy-prod.yml: stage logic (captured vs sent email, hostnames)
keys on that name, so never deploy another stage name to a real domain.

**Why is my first pull request red?**
The readiness check is the setup checklist wearing a CI hat. Until the
ceremony has run (domain, sender address, R2 credentials), it fails on
every PR by design, so a half-configured repo cannot reach production.
Previews still work from minute one: platform URLs, captured email. Once
the secrets exist, the check passes silently forever.

**Why does setup need a dashboard-born Cloudflare token?**
Two platform walls. A token created by an API or a tool cannot carry
token-creation rights, and the ceremony must mint the CI child token, so
the credential that runs it has to be born in the dashboard (My Profile >
API Tokens) and must itself include "Account API Tokens: Edit". The same
wall blocks OAuth alchemy logins: they can never carry token-creation
rights, so the admin profile must be an API token, however broad the
OAuth scope list looks.
The getting-started prompt checks for it after the dependency install and, if
it is missing, stops and walks you through the dashboard; the token never
enters the chat.

**Is it safe to re-run the ceremony?**
Yes: it is idempotent, and it is the expected way to change the domain,
sender, or app identity. One warning: re-running rotates the CI token and
the R2 keys, and every already-deployed stage keeps serving with the old
(now deleted) credentials until it is redeployed, which silently breaks
image signing and the sender. Redeploy every deployed stage afterwards.

## Craft

**Why does the demo have a note with an image?**
One entity, one image, the full path: the row in D1, the file in a
private R2 bucket, the link signed for the one person allowed to see it.
It is an exhibit: the shape every feature here takes, small enough to
replace without guilt.

**How do I name a new file, and when do I split one?**
Name it with the word on the screen, and give each thing a person can do a
file of its own, in a folder beside the thing: `notes.ts`, then
`notes/pinnable.ts`. It's how Basecamp builds Fizzy, where each button on a
card has its file. You and your agents then find code by reading the tree
instead of searching it. Start with one file and split at the second ability.
[file-tree.md](file-tree.md) has the rules and one ability written out.

**What is the view concept?**
One place authorizes and applies business rules; a pure function then
projects the domain row into a wire shape that arrives usable. The
canonical case is the image: no exposed keys, no second endpoint, no
re-validation. It only easily works because Effect makes the pipeline
compose.

**Why is the template the repository itself?**
No scaffold CLI, no snapshot to keep in sync: the repository carries the
template flag, and `gh repo create --template` copies it with fresh
history. A release is just a commit to main; what worked on the site
yesterday is what a new app clones today.

**Why is there no component library pre-installed?**
A starter should not choose your UI library. The demo uses plain Tailwind
classes, and no components ship in the box. What does ship is the shadcn/ui
wiring (`components.json`, the `cn` util, theme variables), so the day you
want it: `npx shadcn add <component>` just works, and a theme you design at
ui.shadcn.com/create applies with `npx shadcn apply --preset <code>`. The
reverse also works: `npx shadcn preset resolve` prints the create-page URL
for the theme your project already carries.

**How should I build forms?**
React Hook Form is included. The demo note form (`-components/note-form.tsx`)
shows the pattern: a schema validates client-side through Effect Schema's
Standard Schema interface (the same library that types the wire contract),
react-hook-form drives the fields, and the create mutation lives inside
the component that owns the form. The delete button
(`-components/delete-note-button.tsx`) is the small case: its mutation and
its error display live beside its two lines of UI. Supporting UI lives in
the dash-prefixed `-components` folder next to the route, which TanStack
Router excludes from the route tree.

## Agents

**Why agent keys and not OAuth?**
A key is one row, one hash and one header, and it works the same for an
MCP client, the CLI, curl and CI. MCP's OAuth flow means running an
authorization server inside the app: discovery documents, client
registration, consent, token refresh and revocation, each one more
surface to secure and test, and clients implement the dance unevenly. A
key costs the person one copy and paste, is revoked per agent from the
Agent keys page, and asks a fresh clone for no new credential or setup
step. What a key cannot do is scope itself: it acts as the account on
every resource agents operate, and never on keys or on anything like a
profile or billing you add, which stay behind the browser session. When
the app needs third-party
clients acting for people who never see a key, OAuth is the upgrade, and
it plugs into one place: the `AgentAuthenticated` middleware, which turns
a credential into the current user.

**Why do agent keys have no scopes?**
Because nothing needs them yet, and every scope is a rule each door must
honor. A key acts as its owner on the resources agents operate and on
nothing else: keys, and anything like a profile or billing you add, stay
behind the browser session, so a leaked key cannot mint another or lock
the owner out. What bounds a leak today is revocation, an optional expiry,
keys that never work on another stage, and a format secret scanners
recognise. The room for scopes is already there: every door resolves a
key through one function, `agentKeyOwner`
(`src/middlewares/authentication.ts`), and that is where a scope check
goes, before the domain runs.

**Why does MCP live in the backend Worker?**
Because the tools must call the domain, and the domain lives there, built
at init from the D1 binding, the bucket and the auth instance. A separate
MCP Worker would reach the domain over a binding or HTTP: a second hop, a
second auth check, a second deploy unit, and a second place for owner
scoping to drift. Inside the backend a tool handler is one line that calls
the controller's own domain method. It also costs nothing new: no Worker,
binding or Cloudflare product, and the website already forwards `/api/*`,
so `/api/mcp` is public on every stage without touching the web app.

**Why is the MCP endpoint stateless?**
A Worker isolate cannot keep a server running between requests, and two
requests can land on two isolates. So each request builds a fresh server
for the key's owner, answers, and is gone. Clients on the 2026-07-28
protocol are stateless by design; older ones expect `initialize` to open
a session, so the endpoint replays an `initialize` before each of their
requests and ignores the session id they echo. The tools keep nothing per
session (no subscriptions, no resources), so the replay loses nothing.
Real sessions would need Durable Objects, a Cloudflare product the stack
does not use.

**Why do the doors share the domain code?**
Because the domain is where the rules are. Owner scoping, the checks on
what is really uploaded, and the uniform 404s are written once in
`domain/notes.ts`, and they hold for HTTP, MCP and the CLI because all
three call it: a door that re-implemented them would drift, and an agent
would find the door where a rule is missing. The CLI is a client of the
HTTP API (the typed client derived from the contract), and each MCP tool
is cut from a contract endpoint, so the names, descriptions and schemas
an agent sees are the ones in the docs.

**Why are the tools and commands written per resource, not generated?**
Half of each is generated already. `endpointTool` takes a tool's name,
title, description, schemas and hints from its endpoint, and a command's
flags validate with the contract's field schemas and print with the
endpoint's success schema. What stays hand-written is what generates
badly: which domain method a tool calls (generating it means calling the
app over HTTP from inside itself, or reaching into the controllers), and
how a command reads and prints (a generated CLI takes `--payload-title`
and prints raw JSON). Per resource that is a tools file of about 30 lines and a
commands file of about 60, copied from notes, plus one line in each index.

**Are the API docs public on production?**
Yes, on every stage. They render the contract, which the website's
browser bundle already ships, so hiding them would hide nothing anyone
cannot read from the JavaScript. They show shapes, never data: every
operation still needs an agent key or a session, and the page holds no
credentials (to try a request, you paste your own key). The page is served
on the session's origin, so its one script, Scalar from jsDelivr, is
pinned by an integrity hash: the browser runs those bytes or none. Public
docs are
what make an integration self-serve: point a person or an agent at
`/api/docs` and they can build against it. If an app ever adds endpoints
whose existence is itself sensitive, gate the docs routes on the session
instead of removing them.

## The two phases

**Why does alchemy have two phases?**
Because resources and requests live in different worlds. Resources (the
D1 binding, the R2 bucket, the auth instance) exist at deploy time and at
cold start: that is the init phase, where `worker.ts` reads config,
builds every service once, and provides them into the router. Requests
arrive later, one at a time: that is the runtime phase, where each
request gets a context (who is calling, the request itself). A service
built in init closes over its resources; a request handler closes over
the built services. The type system enforces the split: init may not ask
for a request, and handlers may not reach for resources directly.

**Why does domain code yield services instead of importing them?**
The yield chain is the provisioning chain. When `domain/notes.ts`
declares `yield* AppDatabase`, it is not calling anything: it is
registering a requirement that flows up to the init phase, where the
database binding exists and the service gets built. Importing and
calling directly would bypass that chain, and the code would die at the
discharge edge (`HttpRouter.toHttpEffect`) with a type error listing
exactly what nobody provided. Three rules keep you safe: never import a
resource outside `config/`, never call a service without yielding it,
and when a requirement is missing at the discharge edge, add a
`Layer.provide` upstream rather than casting.
