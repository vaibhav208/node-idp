# Registering the GitHub App (once)

The platform creates each app's repository and pushes its code through a **GitHub App** owned by the org `GITHUB_ORG` (not through your personal login). The App's key stays in a file on your machine; nothing about it goes into git.

Without these settings the API still runs; `POST /apps` simply isn't available (the log says so).

## Steps

1. GitHub → org **node-idp-apps** → Settings → Developer settings → GitHub Apps → **New GitHub App**.
2. Name: anything unique (e.g. `node-idp-platform`). Homepage URL: the platform repo URL. Untick **Webhook → Active**.
3. **Repository permissions** (verified by a real run on 2026-12-13, except that Variables was missing and had to be added afterwards):
   - Administration: Read and write (**keep it**: GitHub requires it to set a repo's OIDC subject template and to delete a repository; reviewed in Phase 8, it cannot be dropped)
   - Repository creation: Read and write (create repos in the org)
   - Contents: Read and write (push code)
   - Actions: Read and write (list pipeline runs for the app page)
   - Variables: Read and write (repo variables)
   - Secrets: Read and write (optional per-app secrets; without it Apply still works, just without secrets)
   - Environments: Read and write
   - Workflows: Read and write (push the generated workflow later)
   - Metadata: Read-only (always on)
4. Where can it be installed: **Only on this account**. Create it.
5. On the App page note the **App ID** (a number). Under **Private keys → Generate a private key**: a `.pem` file downloads.
6. Move the key where the platform reads it, readable only by you:
   ```bash
   mkdir -p .secrets && mv ~/Downloads/<the-file>.pem .secrets/github-app.pem && chmod 600 .secrets/github-app.pem
   ```
7. App page → **Install App** → install on the org, choosing **All repositories** (it must reach repos that don't exist yet). The installation ID is the number at the end of the URL of the installation's settings page (`.../settings/installations/<id>`).
8. Fill `.env` (values only, no notes after them): `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, and keep `GITHUB_APP_PRIVATE_KEY_FILE=.secrets/github-app.pem`.
9. Restart the API (`pnpm start:api`). It should no longer log "GitHub App not configured".

If you change the App's permissions later, GitHub asks the org owner to **accept** the new permissions on the installation page; until then calls fail with 403.

Never paste the key's contents anywhere (chat, issues, logs).

## Try it

Signed in as an admin or developer, upload a ZIP (the app's `package.json` at its top level):

```bash
# in the browser's dev tools or with curl and your session cookie; the web UI comes in Phase 5
curl -X POST "http://127.0.0.1:5173/api/apps?name=hello-two" \
  -H "Content-Type: application/zip" -H "Origin: http://127.0.0.1:5173" \
  -H "Cookie: <your session cookie>" --data-binary @app.zip
```

The new public repo appears in the org with the code, the OIDC subject template is set, and the app is recorded in the platform database. Uploaded `.github/workflows/` files are dropped on purpose: pipelines come from the platform's modules.
