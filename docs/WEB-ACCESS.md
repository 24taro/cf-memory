# Web pages behind Cloudflare Access

The Worker also serves web pages for reading and editing notes. They are closed
until you put Cloudflare Access in front of them: the API token is for agents,
and a browser signs in through Access.

You do not need a domain of your own. The `workers.dev` address works, as long
as the Access application covers only the `/access` path. An application that
covers the whole address would also block your agents' token requests to `/mcp`.

These steps use a Git checkout to keep your Wrangler configuration across
updates. If you deployed through npm, see [Manage an npm deployment from
Git](#manage-an-npm-deployment-from-git) before editing the configuration.

1. In the Cloudflare dashboard, go to Zero Trust → Access controls →
   Applications → Create new application → Self-hosted and private.

2. Under Public hostnames, choose Switch to custom input and enter your
   Worker's address followed by `/access`:

   ```
   cf-memory.<your-subdomain>.workers.dev/access
   ```

   Do not use Add Workers: it protects the whole Worker, `/mcp` included.

3. Under Access policies, choose Create new policy. Set the selector to Emails,
   choose the Allow action, enter your own address, name the policy and save it.
   Then choose Create. For a team, also allow each person who will use the web
   pages and invite them in cf-memory. Clients that use only MCP or REST use
   their own API or OAuth token.

4. Open the application again from the list and copy the Application Audience
   (AUD) Tag at the bottom of the Additional settings tab. Your team domain is
   `<your-team-name>.cloudflareaccess.com`; it is the host of the sign-in page.

5. Add three variables to `wrangler.jsonc` under `vars`:

   ```jsonc
   "ACCESS_TEAM_DOMAIN": "<your-team-name>.cloudflareaccess.com",
   "ACCESS_AUD": "<application audience tag>",
   "OWNER_EMAIL": "<the address you sign in with>"
   ```

   `OWNER_EMAIL` is required once `ACCESS_AUD` is set: without it every request
   fails.

6. Redeploy from the checkout (`./install.sh --no-client` for an original Git
   installation, or the command below for an npm-managed deployment). Then open
   `https://cf-memory.<your-subdomain>.workers.dev/access` and sign in.

Cloudflare Access protects the `/access` sign-in path and its children. For
browser sessions on protected pages, the Worker verifies the Access token's
signature, team domain and audience, then checks the person's membership.
Agents can still reach `/mcp` and the REST API using Bearer tokens.

## Manage an npm deployment from Git

On the **computer that originally deployed the Worker**, use a persistent Git
checkout of the source matching your installed npm version. The package
records this Git revision as `cfMemorySourceCommit`; for example,
`npm view cf-memory@0.2.0 cfMemorySourceCommit` prints the revision for 0.2.0.
Check out the matching revision and edit its `wrangler.jsonc`. Read the
original account ID from `account` in
`~/.cf-memory/npm/deployment/.cf-memory.deployment.json`. From the checkout,
run this with that ID:

```bash
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID \
  CF_MEMORY_INSTALL_DIR="$HOME/.cf-memory/npm/deployment" ./install.sh --no-client
```

This uses the original deployment record and token, and deploys the
configuration in your checkout. Keep your configuration changes when updating
that checkout and use the same command for future Worker updates. Switching
back to `cf-memory deploy` deploys the npm package's bundled configuration.
The connected clients can continue using the npm CLI.

## With a domain of your own

Give the Worker a hostname in `wrangler.jsonc`, and keep the `workers.dev`
address your agents already use:

```jsonc
"routes": [{ "pattern": "memory.example.com", "custom_domain": true }],
"workers_dev": true
```

Then add `memory.example.com` with the path `access` as a second public
hostname of the same Access application.
