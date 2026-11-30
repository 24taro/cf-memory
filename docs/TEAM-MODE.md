# Experimental team mode

The initial release supports the single-owner configuration. Team mode is
experimental. Review the [known security limitations](../SECURITY.md#trust-model)
before using it.

Single-owner mode needs none of this. Use team mode when several people share
one instance and each needs their own account and scopes.

In team mode the Worker accepts opaque OAuth access tokens and asks an
authorization server whether each one is live. You provide that server as
another Worker in the same Cloudflare account.

## Configuration

Work in the Git checkout that manages the Worker. To customize an existing npm
deployment, follow [Manage an npm deployment from Git](WEB-ACCESS.md#manage-an-npm-deployment-from-git).
Add the following values to the existing `vars` section in `wrangler.jsonc`,
and add the `AUTH` service binding to the top-level `services` array. Replace
the example URLs and Worker name with your own.

```jsonc
"vars": {
  "AUTH_ISSUER": "https://auth.example.com",
  "RESOURCE_URI": "https://<your worker>/mcp"
},
"services": [{ "binding": "AUTH", "service": "<your authorization Worker>" }]
```

Set `INTROSPECTION_SECRET` as a Worker **secret** in the original Cloudflare
account (32 characters or more). Configure the authorization Worker to expect
the same secret at `/introspect`. Redeploy the cf-memory Worker from the
checkout with the command for your deployment.

## What the authorization Worker must answer

The Worker calls `POST /introspect` on the `AUTH` binding with
`Authorization: Bearer <INTROSPECTION_SECRET>` and a form body `token=<token>`.
The answer is JSON:

```json
{ "active": true, "sub": "user:<id>", "scope": "notes:read notes:write", "aud": ["https://<your worker>/mcp"], "email": "person@example.com" }
```

- `aud` must contain `RESOURCE_URI`, or the token is refused.
- `sub` is `user:<id>` for a person or `machine:<name>` for automation. A
  machine token acts as the instance owner with the scopes its issuer grants.
- `email` must be a verified address. It links a person's first token to the
  row their invitation created.
- Scopes are `notes:read`, `notes:write` and `admin`.

Any failure, including the authorization Worker being unreachable, is treated
as "not authorised".

Invite each person in the cf-memory web interface. To let an invited person
use the web pages, allow their email in the Cloudflare Access policy as well.
OAuth tokens for MCP and REST are verified by the authorization Worker. The
fixed owner `API_TOKEN` continues to work. [Web pages behind Cloudflare Access](WEB-ACCESS.md)
