# Evidence for pull request #16 (agent doors)

Captured on the PR's own preview, https://proof-pr-16.fawwaz.dev, at commit 39f3e40, signed in through the real
login page with capture-stage dev codes (`161803@dev.example.com` as user A, `141421@dev.example.com` as user B:
on a capture stage the six digits are the code, and no mail is sent). Every secret is redacted: in the screenshots
the key shown once is masked in the page before capture; in the transcripts keys read `proof_ak_[REDACTED]` and
session cookies `[REDACTED]`. Presigned image URLs have their account host, bucket, credential and signature
redacted. Both keys were revoked and both sessions signed out afterwards.

- `agent-keys-created.png`: the Agent keys page right after creating a key that expires in 30 days (shown once, masked here).
- `agent-keys-revoked.png`: the same key after Revoke.
- `api-docs.png`, `api-docs-show-note.png`: the Scalar page at /api/docs, loaded under its integrity hash.
- `mcp.txt`: MCP JSON-RPC over HTTP: initialize, tools/list, tools/call success and failures, the stateless
  protocol, an unsupported MCP-Protocol-Version (400) and a body over 1 MB (413).
- `mcp-client.txt`: Claude Code's MCP health check against the preview, in a throwaway config directory.
- `cli.txt`: the CLI against the preview: login, whoami, notes create with an image, list, show, delete; an image
  of exactly 10 MB and one byte more; a saved key and APP_AGENT_KEY refused for another site.
- `owner-scoping.txt`: user B's key against user A's note over HTTP, MCP and the CLI.
- `revoked.txt`: the revoked key over MCP and the CLI, a valid key refused on key management, and a write from
  another page of the site refused on the browser session.

This branch only carries these files for the review; it can be deleted once the PR is decided.
