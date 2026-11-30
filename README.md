# cf-memory

[![CI](https://github.com/24taro/cf-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/24taro/cf-memory/actions/workflows/ci.yml) · [MIT License](LICENSE)

**Keep working across computers with Claude Code and Codex.** Connect both computers to the same cf-memory instance. Open a checkout with the same Git remote in a new session to pick up the previous session’s last reply. With hooks enabled, each prompt searches your notes and skills by keyword and brings matching context into the conversation.

[Quick start](README.md#quick-start) · [How it works](README.md#how-it-works) · [Data and retention](README.md#where-your-data-lives) · [日本語](README.ja.md)

| When you… | cf-memory… |
| --- | --- |
| Open a new session in a repository | Brings in your core memory and the previous session's last reply. |
| Ask about a past decision | Recalls related notes, and lets your agent search the stored conversation by keyword. |
| Switch between Claude Code and Codex | Gives both clients the same notes and conversation history when they connect to the same instance. |

One Worker, two D1 databases, and an R2 bucket. Search uses SQLite FTS5, works
in Japanese and English, and makes zero embedding or model calls. cf-memory
is an independent, MIT-licensed project.

The initial release supports one owner per instance using a fixed API token.
[Team mode](docs/TEAM-MODE.md) is experimental.

## Quick start

### Install from npm

On macOS or Linux (including WSL), use Node.js 22.12+ on the 22.x line, or
Node.js 24+, with npm. Install Claude Code 2.1.327+ or a Codex CLI with
`/hooks` support.

```bash
npm install -g cf-memory
cf-memory setup
```

You can also run `npx cf-memory setup`. If you choose npx, prefix the other
`cf-memory` commands below with `npx` too. Installing the package alone does
not deploy a Worker or change your clients.

- **Create a Worker.** Choose **Deploy on my Cloudflare account**. You need Bash, OpenSSL, curl and a Cloudflare account on Workers Paid. In the dashboard, open **Storage & databases → R2 → Overview** and complete the checkout if R2 is not yet active. Set up a `workers.dev` subdomain under **Workers & Pages**. Approve the Cloudflare login. If it covers several accounts, enter the target account ID at the prompt. Setup creates a Worker, two D1 databases and an R2 bucket. [Enable R2](https://developers.cloudflare.com/r2/get-started/) · [Configure workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#configure-workersdev) · [Find your account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id)
- **Connect another computer.** Choose **Connect this computer to an existing Worker**. Use the URL shown as **Server** at deployment and the owner's API token. Transfer the token privately and enter it at the hidden prompt. On the computer that deployed via npm, the URL is the `origin` in `~/.cf-memory/npm/deployment/.cf-memory.deployment.json` and the token is in `~/.cf-memory/npm/deployment/.cf-memory.secrets`. You can also connect to a Worker deployed from Git.
- **Start your client.** Restart Claude Code. For Codex, run `cf-memory codex` (or `npx cf-memory codex`), open `/hooks` and approve the cf-memory hooks. If you start Codex directly, run `eval "$(cf-memory env)"` first, or `eval "$(npx cf-memory env)"` for npx.

To deploy the Worker alone, run `cf-memory deploy`. To update an npm deployment,
run `npm install -g cf-memory@latest`, then `cf-memory deploy`; with npx use
`npx cf-memory@latest deploy`. Keep `~/.cf-memory/npm/deployment` on the
deployment computer when updating or resuming an interrupted setup. On each
connected computer, update the client hooks with `cf-memory connect` (or
`npx cf-memory@latest connect`). If Claude Code still references a marketplace
in an older Git checkout, review that entry before switching to npm.

### Install from Git

**Requirements.** Cloudflare Workers Paid with R2 enabled, Git, Bash,
Node.js 22.12+ (22.x) or 24+ with npm, OpenSSL, and curl. Use Claude Code
2.1.327 or later, or the Codex CLI with `/hooks` support. The handoff below
has been verified on Codex CLI 0.170.0 and 0.172.0.

In the Cloudflare dashboard, open **Workers & Pages** for the account you
want to use and make sure it has a `workers.dev` subdomain.
[Configure a `workers.dev` subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#configure-workersdev).

```bash
git clone https://github.com/24taro/cf-memory.git
cd cf-memory
```

If your Cloudflare login has access to one account, run `./install.sh`.
If it has access to multiple accounts, replace `YOUR_ACCOUNT_ID` with the ID
of the account you want to use.
[Find your Cloudflare account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id).

```bash
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID ./install.sh
```

Approve the Cloudflare login when prompted. The installer provisions the
storage, deploys the Worker, saves the API token, and connects the clients
it finds. Use `./install.sh --no-client` for the Worker alone.

Claude Code versions older than 2.1.327 on `PATH` stop installation before
deployment, even for Codex users. Update Claude Code, or run the installer
with `codex` available on `PATH` after removing the older `claude` from
that shell's search path.

- **Claude Code.** Restart it after installation.
- **Codex.** Load the two printed `export` lines in your shell before
  launching Codex. Run `/hooks` and approve the four cf-memory hooks.

### Try a handoff

Open Claude Code or Codex in a Git repository and use these two prompts in
separate sessions.

| Session | Prompt |
| --- | --- |
| First | Our smoke test is called Blue Lantern. Repeat that name in your final reply. |
| Next | What did we call our smoke test? Answer without using tools. |

Close the first session after its reply. Open the next one in the same
repository. The SessionStart hook brings in the previous reply, so the agent
can answer **Blue Lantern** from that context. Both clients can use the same
handoff when they connect to the same instance.

If the new session misses the name, run `cf-memory doctor` (or `npx cf-memory doctor`).
For a Git install, run `node cf-memory-agent/scripts/agent.mjs doctor` from the checkout.
Look for a reachable server in `auth.reachable` and check the installation details
under `clients` for the client you are using. In Codex, confirm approval in
`/hooks`, then repeat the two-session test to check that the hooks actually run.

For older conversations, ask the agent to search the log by keyword, such as
`log_search` for `Blue Lantern`. Save a decision as a note when you want it to
surface in future keyword Recall.

### Update or resume a Git installation

To update, pull the latest changes in the same checkout and run `./install.sh`
again. Keep `.cf-memory.secrets` and `.cf-memory.deployment.json`. They identify
the token, Worker, two D1 database IDs, and the R2 bucket's name, jurisdiction,
and creation time. The installer verifies storage before updating the Worker
and again before running migrations.
If you move to another checkout, copy both files and select the original
Cloudflare account. Update the registered Claude Code marketplace to the new
checkout before reconnecting Claude Code. See [Security](SECURITY.md) for token
rotation.

If the first install is interrupted, keep `.cf-memory.install-claim` and
any deployment and token files it created, then rerun from that checkout.
For an earlier setup with only `.cf-memory.secrets`, pass the original Worker
URL shown by your prior installer. The installer records the deployment
identity after it matches that URL and verifies your token.

```bash
./install.sh --existing-url https://cf-memory.your-subdomain.workers.dev
```

The installer reports MCP and hook status separately for each client.
If Codex prompts again after an update, review the hooks in `/hooks`.

## How it works

1. **Record.** Hooks keep prompt and reply text within per-entry size limits,
   plus one line per tool action and an excerpt of failed output. Text is
   scrubbed locally for common secret formats before it is sent.
2. **Recall.** On every prompt the hook searches your notes and skills by
   keyword and injects relevant matches. At session start it injects your core memory
   and the last reply of the previous session in the same repository.
3. **Search.** When the agent needs older context it searches the kept
   conversation itself (`log_search`, `log_read`) and saves what is worth
   keeping as a note (`notes_put`).

![The hook sends events and searches to your Worker. Matching notes return to the client before it answers. D1 stores the conversation log and memory. R2 holds skill attachments.](docs/how-it-works.png)

Search is keyword-only: SQLite FTS5 trigram indexes over notes and
conversations, with a substring fallback for one- and two-character queries.
It works for Japanese and English. When several notes match, recall also takes
view counts, curation stage, and the last update into account. Older notes can
move down the list and stay available for search. When a decision changes,
update the note or mark which note supersedes it.

## Where your data lives

The hooks send conversation data to your Worker. Your Cloudflare account stores
it in D1, and skill attachments live in R2. Recalled text becomes part of the
coding client's context and follows that client's model and data settings.
The browser UI loads Google Fonts and may request external images embedded in
notes.

Each computer connected through npm stores the owner token in
`~/.cf-memory/npm/connection.json`. The deployment computer also stores it in
`.cf-memory.secrets` under `~/.cf-memory/npm/deployment/` (npm) or in the
checkout (Git). Claude Code saves the token in the Authorization header of
its user MCP configuration (`~/.claude.json` by default, or `.claude.json`
in `CLAUDE_CONFIG_DIR`). Keep these files private. [Rotate the owner token](SECURITY.md#rotate-the-owner-token)

### Delete conversation logs

Prompts and final replies have no automatic expiry. Daily maintenance removes
tool-action lines and error excerpts older than `LOG_ACTION_RETENTION_DAYS`
(90 days by default). Individual log entries are managed in D1.

The separate Capture API stores short-lived source events when a client
explicitly sends them. The default retention is seven days from receipt.
Expired events are excluded from reads immediately and removed by daily
maintenance. Saved provenance can outlive its source event.

1. Close the connected clients while you clean up. Review their local queue at
   `~/.cf-memory/v3/spool/` (or `$CF_MEMORY_AGENT_HOME/spool/`). If you want to
   discard every queued, held, and rejected entry for both clients in that
   profile, delete the `spool` directory before restarting either client.
   Entries still queued locally can be uploaded again. Set
   `CF_MEMORY_LOG_ENABLED=false` to stop recording and uploading log entries.
   Automatic recall can still send search text from your prompts to the Worker.
   To pause that too, set `CF_MEMORY_RECALL_ENABLED=false` in each client's environment
   or set both keys to `false` in its agent profile (default `~/.cf-memory/v3/config.json`).
2. Find the entry ID with `log_search`. In Cloudflare, open the D1 console of
   the database bound as `LOGS` (`cf-memory-logs` by default). Run the `SELECT`
   first, then replace `123` with the row ID you verified. The database trigger
   removes the deleted row from the search index.

   ```sql
   SELECT rowid, user_id, client, kind FROM log_entries WHERE id = '<entry-id>';
   DELETE FROM log_entries WHERE rowid = 123 AND id = '<entry-id>';
   ```

   This removes the entry from the active database. Copies may still exist in
   [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
   backups, or notes you saved separately.

## Cost

Use the Workers Paid plan. Requests, D1 rows read and written, and R2 storage
and operations depend on your usage. Cloudflare publishes the included usage
and additional charges for each service.
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Uninstall

Close the clients first. On each computer, run the hook removal command for
the client you want to disconnect, then remove its MCP registration. The npm
uninstall command requires cf-memory 0.2.1 or later.

| Client | npm (add `npx` if needed) | Git (from the checkout) | Remove the MCP registration |
| --- | --- | --- | --- |
| Claude Code | `cf-memory uninstall --client claude-code` | `node cf-memory-agent/scripts/agent.mjs uninstall --client claude-code` | `claude mcp remove cf-memory --scope user` |
| Codex | `cf-memory uninstall --client codex` | `node cf-memory-agent/scripts/agent.mjs uninstall --client codex` | `codex mcp remove cf-memory` |

If you added the Codex environment exports or the `cf-memory env` invocation to
your shell profile, remove those lines and open a new shell. Once all local clients
are disconnected, delete `~/.cf-memory/npm/connection.json` to remove the npm
client's saved token. If you installed globally, run `npm uninstall -g cf-memory`.
Local queued logs and diagnostics remain under `~/.cf-memory/v3` by default.

**Removing the hosted instance** affects every connected computer. In the
original Cloudflare account, match the Worker name, both D1 database IDs and R2
bucket against `.cf-memory.deployment.json` in the Git checkout or
`~/.cf-memory/npm/deployment/`. Delete the Worker. If you also want to erase the
data, delete both D1 databases, then empty and delete the R2 bucket. Remove any
Access application or custom domain you created for this instance. Keep the
deployment record and `.cf-memory.secrets` while you still manage the Worker.
Delete those local files after retiring it.

## More

- Read and edit notes in a browser. [Cloudflare Access setup](docs/WEB-ACCESS.md)
- Share an instance with invited members using an OAuth authorization server. [Experimental team mode](docs/TEAM-MODE.md)
- Configure hooks and the local queue. [Agent plugin](cf-memory-agent/README.md)
- Move notes, skills, attachments, and provenance. [Back up and restore memory](cf-memory-agent/README.md#back-up-and-restore-memory)
- Review the trust model and report a problem. [Security policy](SECURITY.md)

## Develop

The local Worker uses both D1 databases and a development-only token.

```bash
npm ci
npm run db:apply:local
npm run db:logs:apply:local
if [ ! -e .dev.vars ]; then
  (umask 077; printf 'API_TOKEN=%s\n' "$(openssl rand -hex 32)" > .dev.vars)
fi
npm run dev
```

From another terminal, check the local instance with the development token.

```bash
sed -n 's/^API_TOKEN=/Authorization: Bearer /p' .dev.vars |
  curl -fsS -H @- http://localhost:8787/api/v1/whoami
```

Run the type check and the test suite after installing dependencies.

```bash
npm run typecheck
npm test -- --maxWorkers=1
```

## License

[MIT](LICENSE)
