import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as Match from "effect/Match";
import * as Result from "effect/Result";
import type { AgentKeyView } from "@app/backend/contract";
import type { ContractFailure } from "../../client/contract";
import { ConnectAgents } from "./agent-keys/-components/connect-agents";
import { CreateKeyForm } from "./agent-keys/-components/create-key-form";
import { RevokeKeyButton } from "./agent-keys/-components/revoke-key-button";
import { agentKeysQueryOptions } from "./agent-keys/-queries";

/**
 * The address people reach this site at, for the connect instructions: this
 * preview's or production's own origin. Read from the request while
 * rendering on the server, from the window after that, so a client-side
 * navigation costs no round trip.
 */
const siteOrigin = createIsomorphicFn()
  .server(() => new URL(getRequest().url).origin)
  .client(() => window.location.origin);

const authedRoute = getRouteApi("/_authed");

export const Route = createFileRoute("/_authed/agent-keys")({
  // Warms the cache and returns only plain data (see the demo route for why).
  // `now` is read once, here, so the server render and the hydration agree
  // on which keys have expired.
  loader: async ({ context }) => {
    await context.queryClient.query({ ...agentKeysQueryOptions(), staleTime: "static" });
    return { origin: siteOrigin(), now: Date.now() };
  },
  component: AgentKeys,
  errorComponent: AgentKeysError,
});

function AgentKeys() {
  const { origin, now } = Route.useLoaderData();
  const { appName } = authedRoute.useLoaderData();
  const { data } = useSuspenseQuery(agentKeysQueryOptions());
  if (Result.isFailure(data)) return <KeysRefused error={data.failure} />;
  const { agentKeys } = data.success;
  // A name for the MCP server entry in the client, e.g. "my-app".
  const slug =
    appName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "app";

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="text-3xl font-bold tracking-tight">Agent keys</h1>
      <p className="mt-2 leading-relaxed text-zinc-600 dark:text-zinc-400">
        A key lets an agent or a script act as you, through MCP, the CLI or the HTTP API: it can do with your notes everything you can. It cannot create, list or revoke
        keys; only this page can, signed in.
      </p>

      <CreateKeyForm />

      {agentKeys.length === 0 ? <p className="mt-6 text-sm text-zinc-500 dark:text-zinc-500">No keys yet. Create one above.</p> : null}

      <ul className="mt-6 flex flex-col gap-3">
        {agentKeys.map((agentKey) => (
          <KeyRow key={agentKey.id} agentKey={agentKey} now={now} />
        ))}
      </ul>

      <ConnectAgents origin={origin} appSlug={slug} />
    </main>
  );
}

// One fixed format, in UTC: the server renders this page and the browser
// hydrates it, and a locale- or timezone-dependent string would differ
// between the two. The CLI prints times the same way.
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

function KeyRow({ agentKey, now }: { agentKey: AgentKeyView; now: number }) {
  const revoked = agentKey.revokedAt !== null;
  const expired = agentKey.expiresAt !== null && Date.parse(agentKey.expiresAt) <= now;
  const expiry = agentKey.expiresAt === null ? " · never expires" : ` · ${expired ? "expired" : "expires"} ${when(agentKey.expiresAt)}`;
  return (
    <li className={`rounded-xl border border-zinc-200 p-4 dark:border-zinc-800 ${revoked || expired ? "opacity-60" : ""}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <strong>{agentKey.name}</strong>
          <p className="mt-1 font-mono text-xs text-zinc-500">{agentKey.prefix}…</p>
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-500">
            Created {when(agentKey.createdAt)} · {agentKey.lastUsedAt ? `last used ${when(agentKey.lastUsedAt)}` : "never used"}
            {agentKey.revokedAt ? ` · revoked ${when(agentKey.revokedAt)}` : ""}
            {expiry}
          </p>
        </div>
        {revoked ? (
          <span className="text-xs font-semibold text-zinc-500">Revoked</span>
        ) : expired ? (
          <span className="text-xs font-semibold text-zinc-500">Expired</span>
        ) : (
          <RevokeKeyButton id={agentKey.id} />
        )}
      </div>
    </li>
  );
}

function KeysRefused({ error }: { error: ContractFailure<"agentKeys", "listAgentKeys"> }) {
  const text = Match.valueTags(error, {
    Unauthorized: () => "Your session ended. Sign in again to manage keys.",
    ValidationError: (failure) => failure.message,
  });
  return (
    <main className="mx-auto max-w-2xl px-6 py-24">
      <h1 className="text-3xl font-bold tracking-tight">Your keys are out of reach.</h1>
      <p className="mt-2 text-zinc-600 dark:text-zinc-400">{text}</p>
    </main>
  );
}

function AgentKeysError() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-24">
      <h1 className="text-3xl font-bold tracking-tight">Could not load your keys.</h1>
      <p className="mt-2 text-zinc-600 dark:text-zinc-400">Check your connection and try again.</p>
    </main>
  );
}
