# Evidence for pull request #16 (agent doors)

Captured on the PR's own preview, https://proof-pr-16.fawwaz.dev, signed in with the capture-stage dev codes
(`123456@dev.example.com` and `654321@dev.example.com`). Every key is redacted: in the screenshots the key shown
once is masked in the page before capture, and in the transcripts keys read `ak_[REDACTED]`. Presigned image URLs
have their credential, signature and account host redacted. Both keys were revoked or belong to the throwaway preview stage.

- `agent-keys-created.png`: the Agent keys page right after creating a key (shown once, masked here).
- `agent-keys-revoked.png`: the same key after Revoke.
- `api-docs.png`, `api-docs-show-note.png`: the Scalar page at /api/docs.
- `mcp.txt`: MCP JSON-RPC over HTTP (initialize, tools/list, tools/call success and failures, the stateless protocol).
- `cli.txt`: the CLI against the preview (login, whoami, notes create with an image, list, show, delete).
- `owner-scoping.txt`: a second user's key against the first user's note over HTTP, MCP and the CLI.
- `revoked.txt`: the revoked key over MCP and the CLI, and a valid key refused on key management.

This branch only carries these files for the review; it can be deleted once the PR is decided.
