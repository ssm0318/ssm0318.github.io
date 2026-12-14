# Overleaf source relay

This module is the narrow network bridge used by the static LaTeX tools.
The live site invokes it through an AWS Lambda adapter. It supports only
Overleaf `https://www.overleaf.com/read/<token>#<hash>` and
`https://www.overleaf.com/project/<id>/share#<token>` links. It uses
Overleaf's guest access flow and streams the source ZIP back to the browser.
If guest validation asks the user to join or sign in, the relay stops instead
of accepting the invitation.

The relay does not parse or consolidate LaTeX. That work happens in the
browser after the ZIP arrives.

## Security and privacy boundary

- Only `POST` and CORS preflight requests are accepted.
- Every submitted URL and redirect is restricted to the expected HTTPS
  Overleaf origin and route shape. The Worker is not a general proxy.
- Client cookies and credentials are never forwarded. Only the temporary
  anonymous Overleaf session used for this request is retained in memory.
- Upstream requests and downstream responses use `Cache-Control: no-store`.
- The Worker has no KV, R2, D1, Durable Object, analytics, or other persistent
  storage binding.
- Application errors contain a generated request ID and a fixed category; the
  code does not log project URLs, access hashes, cookies, response bodies, or
  archive bytes.
- CORS limits browser callers, but it is not authentication. Strict URL and
  redirect validation remains the actual outbound-request boundary.

The source ZIP necessarily transits Overleaf and this relay when link import
is used. Users who do not want that path can download the source ZIP
themselves and use the page's local ZIP-upload route, which never calls the
relay.

## Local development

Requirements:

- Node.js 22.12 or newer;
- project dependencies installed with `npm ci`; and
- Wrangler through `npx` (Wrangler may ask you to authenticate for remote
  features, but local development does not require a paid plan).

The checked-in configuration allows the production site origin plus Astro's
standard localhost origins. Start the Worker from the repository root:

```sh
npm run relay:dev
```

In another terminal, compile the relay URL into the local Astro page and start
the site:

```sh
PUBLIC_OVERLEAF_RELAY_URL=http://127.0.0.1:8787 npm run dev
```

If Wrangler prints a different local URL, use that value instead. The relay
suite can be run without contacting Overleaf:

```sh
npm run test:relay
```

## Free Cloudflare deployment

The Worker configuration uses only ordinary text variables and a
`workers.dev` endpoint. It does not declare a paid storage or service binding,
so it is suitable for a low-volume deployment on the Workers Free plan.
Cloudflare's quotas can change; check the current
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
and [platform limits](https://developers.cloudflare.com/workers/platform/limits/)
before relying on a particular request volume.

1. Sign in or create a Cloudflare account, then authenticate Wrangler when it
   prompts.
2. In `workers/overleaf-relay/wrangler.jsonc`, set `ALLOWED_ORIGINS` to a
   comma-separated list of exact origins. The production value for this site
   is `https://jaewonkim.me`. Origins have no trailing slash.
3. Keep `MAX_SOURCE_BYTES` at or below `104857600` (100 MiB).
4. Deploy from the repository root:

   ```sh
   npx wrangler deploy --config workers/overleaf-relay/wrangler.jsonc
   ```

5. Copy the HTTPS `workers.dev` endpoint printed by Wrangler.

`ALLOWED_ORIGINS` and `MAX_SOURCE_BYTES` are nonsecret configuration values.
Wrangler deploys the values under `vars` in the JSONC file; see Cloudflare's
[environment-variable documentation](https://developers.cloudflare.com/workers/configuration/environment-variables/).

## Connect the static site

Astro reads `PUBLIC_OVERLEAF_RELAY_URL` at build time. Set it to the deployed
HTTPS endpoint when building the GitHub Pages artifact:

```sh
PUBLIC_OVERLEAF_RELAY_URL=https://overleaf-source-relay.<account>.workers.dev npm run build
```

For GitHub Actions, store that URL as a repository or environment variable and
expose it to the build step, for example:

```yaml
- name: Build site
  run: npm run build
  env:
    PUBLIC_OVERLEAF_RELAY_URL: ${{ vars.PUBLIC_OVERLEAF_RELAY_URL }}
```

The URL is public configuration, not a credential. A site rebuild is required
after changing it. If it is absent, the page disables link import and keeps
local ZIP upload available.

## Operational notes

- Successful and error responses are explicitly `no-store`.
- The relay streams rather than unzips source archives and enforces a 100 MiB
  source limit. The browser repeats its own archive limits before processing.
- Free-plan quota exhaustion or an Overleaf protocol change fails closed. The
  user can still download a source ZIP from Overleaf and process it locally.
- Do not add generic proxy routes, account-cookie support, request-body logs,
  or persistent storage without a separate security review.
