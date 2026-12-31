# Roomform

[Open Roomform](https://roomform.lucasarango.space/) (invited accounts) · [Start a local studio](#development) (no sign-in)

Upload room photos, collect product references and try different layouts or finishes. Start from a photo, a 3D guide or a written brief. Roomform uses TanStack Start, React, the Vercel AI SDK and OpenAI image editing. The hosted studio runs on Railway with SQLite on a persistent volume.

![A pencil sketch of a room resolves into a sunlit interior with an olive armchair.](public/cover.jpg)

Pixel dimensions are never physical measurements, 3D reconstructions have no known physical scale, and AI output does not guarantee product fit.

## Development

Use the Node version in `.node-version`.

```bash
pnpm install --frozen-lockfile
pnpm run dev:local   # no secrets or login
```

SQLite data defaults to `.data/`; override it with `DATA_DIR`. When using `tailscale serve`, set `APP_URL` to the exact browser origin.

`pnpm run dev` gets development secrets from Infisical on macOS through Varlock's plugin, using a login in the Keychain (set up in the maintainer's homelab repo). Without that login, set `NO_INFISICAL=true` and supply the values in [`.env.schema`](.env.schema) yourself. It also needs `APP_URL` and `ALLOWED_USER_SUBS` (see [Authentication](#authentication)).

## AI access

AI features are disabled until you create `~/.config/roomform/ai.json` under the server account, restrict it with `chmod 600`, and restart. On Railway, use `/data/roomform-ai.json`; restrict access to volume backups because they include this credential.

```json
{ "baseURL": "https://router.example.com/v1", "apiKey": "dedicated ZeroRouter app key" }
```

ZeroRouter receives photos, prompts, references and masks. For direct OpenAI access, use only `{"openaiApiKey":"direct OpenAI key"}`.

`GENERATION_DAILY_CAP_USD` (default $10) caps each user's recorded image cost over any 24 hours; `0` blocks paid image work. A job that starts under the cap runs to completion. Input tokens, models without a known price, the placement pre-pass and AI room layouts are not counted. If one variation fails the whole job fails, and completed provider calls may still be charged.

## 3D reconstruction

Local photo reconstruction needs **COLMAP 4.x** (`brew install colmap`, or set `COLMAP_BIN`). The Railway configuration does not install it. To test the real engine, use a directory of overlapping photos:

```bash
ROOMFORM_COLMAP_TEST_IMAGES=/absolute/path/to/photos pnpm exec vitest run src/lib/colmap-runner.integration.test.ts
```

**Build on Modal** needs the private GPU worker, deployed once per workspace and again when its code changes:

```bash
uvx --python 3.11 modal@1.7.1 token new
uvx --python 3.11 modal@1.7.1 deploy scripts/gpu/dense.py
```

Set `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` on the server; the same names in GitHub Actions redeploy the worker from `main`. A build sends room images, including embedded metadata, to that Modal workspace and may incur charges independently of the image cap. A server restart can leave a call running until its timeout.

`scripts/gpu/render.py` and `scripts/gpu/dense.py` also run as standalone paid jobs with `modal run`. `dense.py` uploads every matching photo in its input folder, including metadata.

## Authentication

Roomform uses [shared Better Auth](https://auth.lucasarango.space) as its sole identity provider. In [Auth operator](https://auth.lucasarango.space/account/operator), create a confidential web client with authorization code, HTTP Basic (`client_secret_basic`), PKCE and `openid profile email`. Register exactly `<APP_URL>/api/auth/callback/sidequest`, where `APP_URL` is a non-loopback HTTPS origin.

Set `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, `APP_URL` and a stable random `SESSION_SECRET` of at least 32 characters. Set `ALLOWED_USER_SUBS` to the exact shared Auth user IDs, separated by spaces or commas. To find yours, open [your session](https://auth.lucasarango.space/api/auth/get-session) and copy only `user.id`; keep the rest private. A missing or empty list admits nobody.

## Railway

The `roomform` service deploys from `main`. Production secrets sync from self-hosted Infisical. To change infrastructure, run `railway link -p roomform-storage -e production -s roomform`, edit `.railway/railway.ts`, and review `railway config plan --verbose` before `railway config apply`.

- Keep the `roomform-sqlite` volume mounted at `/data`, set `DATA_DIR=/data`, and use one replica.
- Never set `ROOMFORM_LOCAL` as a service variable. It is only for the production build.
- Rotate both Modal variables together before the deployment credential expires.
- After deployment, check that `/api/health` returns 200 and unsigned requests to `/api/reconstruct` return 401.

Back up the volume, including SQLite's WAL files, before migrating, removing or upgrading it. Stop the old server first and run one version at a time. The first start of a newer version converts old `rooms.json` data on access, and the old server cannot read the result: to roll back, stop the new server and restore the matching pre-upgrade backup, after copying the current volume if you need later edits. A rollback after saving a large dense preview must keep the reader from [#61](https://github.com/aranlucas/interior-design/pull/61).

## Validation

Run `pnpm run test:e2e:install` once, then `pnpm run verify` (20–35 seconds). The browser tests never read your AI key or make a paid call. `verify` does not cover real AI providers, shared Auth sign-in, reconstruction, or a Railway deployment. When running `test:smoke` alone, first build with `ROOMFORM_LOCAL=true pnpm run build`.

`src/lib/generation-eval.integration.test.ts` compares prompt changes with real, billed generation; see its header.

The GPU worker's CPU geometry test needs Python 3.10–3.14:

```bash
python3 -m venv .data/stereo
.data/stereo/bin/pip install modal==1.7.1 pycolmap==4.2.1 opencv-python-headless==5.1.0.95 pillow==11.3.0
.data/stereo/bin/python scripts/gpu/test_dense.py
```

## Local code checks

Run `pnpm run lint` for repository-wide correctness checks. Husky checks staged
source files and applies the complete Oxforge preset to new files. Use
`pnpm run lint:strict` to see outstanding findings across existing files.
