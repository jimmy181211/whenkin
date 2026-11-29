# Cloudflare Workers deployment

The existing Worker serves both the React frontend and Express API. Deploy them together so the
browser continues to call same-origin `/api` routes. `wrangler.json` is shared with the retained
ChatGPT Sites build; no second application or duplicated backend is needed.

## First deployment

1. Run `pnpm exec wrangler login` and authorize the intended Cloudflare account.
2. Run `pnpm exec wrangler whoami` to verify the account.
3. Check whether a Worker named `whenkin` already exists. Do not overwrite an unrelated Worker.
4. Set the existing Neon connection as a Worker secret:

   ```sh
   pnpm exec wrangler secret put DATABASE_URL --config wrangler.json
   ```

   Enter the value through the prompt. Never place it in Git, browser code, or a command argument.
   Wrangler may offer to create the Worker before its first deployment.

5. Run `pnpm deploy:cloudflare`. Use the exact `workers.dev` URL returned by Wrangler.

Wrangler may ask you to choose a free account subdomain if the account has not used Workers before.
No custom domain or paid service is required by this configuration.

## Database and existing links

The Worker connects to the existing Neon PostgreSQL database. Moving hosting does not move, copy, or
delete database rows, and does not require transferring the database to Cloudflare.

Keep the old website available while checking the new deployment. An existing event's `/e/<id>` path
can be opened on the new origin because both deployments use the same database. Old links continue
to use the old hostname; they do not automatically redirect to the new site.

Verify the homepage, `/api/health`, `/api/retention`, direct event links, language switching, and
reply editing. Use disposable local data for destructive tests. Do not run production cleanup as
part of a hosting deployment.

## Updates and rollback

After testing the reviewed commit, run `pnpm deploy:cloudflare` again. Cloudflare retains deployed
versions for rollback. The old ChatGPT Sites deployment remains an independent fallback.

The existing GitHub workflow runs checks; pushing `main` alone does not deploy to your Cloudflare
account. Automatic deployment requires a separately configured Cloudflare Workers Builds connection
or GitHub deployment credentials. Do not commit credentials to enable it.
