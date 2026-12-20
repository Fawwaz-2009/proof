/**
 * How to use a key from each door, with this site's own address filled
 * in. `<key>` stays a placeholder: the secret is shown once, above, and
 * never written into the page.
 */
export function ConnectAgents({ origin, appSlug }: { origin: string; appSlug: string }) {
  const doors = [
    {
      title: "MCP (Claude Code, or any MCP client)",
      text: "Streamable HTTP with the key as a bearer token. The notes tools act as you.",
      command: `claude mcp add --transport http ${appSlug} ${origin}/api/mcp --header "Authorization: Bearer <key>"`,
    },
    {
      title: "CLI (from a clone of the repo)",
      text: "login reads the key from stdin or a hidden prompt and keeps it in a file only you can read.",
      command: `bun run cli login --url ${origin}\nbun run cli notes list`,
    },
    {
      title: "HTTP",
      text: "The same endpoints the site uses, documented from the contract.",
      command: `curl -H "Authorization: Bearer <key>" ${origin}/api/notes`,
    },
  ];

  return (
    <section className="mt-12">
      <h2 className="text-xl font-bold tracking-tight">Connect an agent</h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Every door reaches the same notes, scoped to you. The API reference is at{" "}
        <a href="/api/docs" className="font-semibold underline underline-offset-4">
          /api/docs
        </a>
        .
      </p>
      <div className="mt-4 flex flex-col gap-4">
        {doors.map((door) => (
          <div key={door.title} className="rounded-xl border border-zinc-200 p-5 dark:border-zinc-800">
            <strong className="text-sm">{door.title}</strong>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{door.text}</p>
            <pre className="mt-3 rounded-lg bg-zinc-100 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere dark:bg-zinc-900">{door.command}</pre>
          </div>
        ))}
      </div>
    </section>
  );
}
