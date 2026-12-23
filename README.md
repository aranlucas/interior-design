# Roomform

An interior design studio built with TanStack Start + Router, React, Vercel AI SDK, and direct OpenAI image editing. [Roomform](https://roomform.up.railway.app) runs as one Railway service with SQLite on a persistent volume.

Create a room, upload listing/camera photos, collect product photos or IKEA links, select references, and generate or refine a photorealistic visualization — from photos, a 3D guide, or freestyle with no photo at all. Original architecture remains the prompt's authority. Results include history, downloads, brush edits, before/after videos and a before/after slider.

## Secrets

Varlock resolves `SESSION_SECRET` and the OIDC client secret from Bitwarden Secrets Manager. `.env.schema` contains references, never secret values. Supply `BITWARDEN_ACCESS_TOKEN` securely to the process or Railway service. Use a project-scoped machine token. Production uses `varlock run` at boot; secrets are not embedded into the build.

On macOS, save the bootstrap token in your login Keychain once:

```bash
npm run secrets:store
```

Paste the token at Varlock’s masked prompt. Varlock stores it under service `varlock`, account `roomform:local:BITWARDEN_ACCESS_TOKEN`. The tracked `.env.keychain` contains a native `keychain()` reference and is imported only on macOS outside local mode. macOS may ask you to authorize Varlock’s native Keychain access.

The Vite integration loads and validates config for `npm run dev` and `npm run build`; `npm start` resolves secrets at boot through `varlock run`. Keep SSR in `init-only` mode so resolved secrets stay out of build artifacts. Configuration and generated type declarations are defined in [`.env.schema`](.env.schema). On Railway or other non-macOS hosts, supply `BITWARDEN_ACCESS_TOKEN` through the platform's secret environment settings; that value takes precedence over the Keychain resolver. See [Varlock’s macOS Keychain guide](https://varlock.dev/plugins/macos-keychain/) for storage and access management.

`npm run dev:local` skips Keychain and Bitwarden resolution, makes credentials optional, and bypasses login. Production bundles disable that bypass. Unit tests mock `varlock/env` and do not load live secrets.

## Development

Node 24.8+. Install with `npm ci`, then run `npm run dev:local` for a local studio without Bitwarden or login. SQLite data defaults to `.data/`; generation is disabled unless you configure [AI access](#ai-access). Override `DATA_DIR` or `APP_URL` as needed. When using `tailscale serve`, set `APP_URL` to the exact browser origin (for example, `https://host.tailnet.ts.net:8443`); its hostname is allowed by Vite and mutations require that origin.

For the regular secrets-backed setup, save the bootstrap token in macOS Keychain or supply `BITWARDEN_ACCESS_TOKEN` in the environment, set `APP_URL` to the browser origin registered with the Auth client and `ALLOWED_USER_SUBS` to your shared Auth user ID, then run `npm run dev`. Validate with [`npm run verify`](#reliability-validation). Use `npm run fmt` to format and `npm run build` to build.

Photo reconstruction requires **COLMAP 4.x** on the server. On macOS, install it with `brew install colmap`; optionally set `COLMAP_BIN` to an executable path. The existing Railway configuration does not install COLMAP, so provision it in the production container before enabling automatic reconstruction. Local photo matching runs on the CPU. The optional Modal GPU method runs independently of the local COLMAP installation.

If COLMAP aborts with the FAISS `inverted_list_context` error, Roomform retries once with a fresh feature database and the direct CPU matcher. It reduces the number of image features and matches one pair at a time to limit memory use. This can produce a sparser point cloud. The server remembers the fallback for that executable until restart.

Normal tests mock reconstruction jobs. To exercise the real engine, use a directory of overlapping `.jpeg`, `.png`, or `.webp` photos.

```bash
ROOMFORM_COLMAP_TEST_IMAGES=/absolute/path/to/photos npx vitest run src/lib/colmap-runner.integration.test.ts
```

To force direct matching from the first attempt on Homebrew COLMAP, set `COLMAP_BIN="$PWD/scripts/colmap-brute-force.sh"` for the test or local server. The wrapper selects COLMAP’s slower, more memory-intensive CPU brute-force matcher. It requires `colmap` on your PATH.

### Dense reconstruction in Roomform

Choose **3D room → Modal GPU → Build on Modal** with 3–12 overlapping photos of the same room (32 MB combined). Move between shots and keep the furniture stationary. This sends the room images, including any embedded metadata, to the server operator’s Modal workspace. Product references, room notes and filenames stay on the server. GPU usage consumes Modal credits and may incur charges independently of the OpenAI image cap. Cancellation requests termination of the remote call. A server restart can leave a call running until its timeout.

If standard COLMAP matching fails on 3–6 photos of identical dimensions, the worker tries LoFTR within the same job. This takes extra time and assumes a shared camera and lens. Use the same zoom throughout. The fallback requires at least 15 reconstructed points visible in three or more views. It then compares textured patches in pairs of views and keeps points whose depth agrees in both directions. Expect gaps, especially on blank walls. It cannot recover a room from unrelated angles.

The preview shows up to 200,000 sampled points and recovered camera angles. **Fill gaps** projects the cloud into up to three camera views, interpolates nearby depths and adds photo-textured triangles. Select another photo to change the primary view. This local estimate can show seams and cannot recover fully hidden geometry. **Show original points** turns it off. **Download PLY** saves the full colored point cloud. The result has no physical scale and may have gaps on blank walls and reflective surfaces. A successful rebuild replaces the prior preview and download.

Deploy the private worker once per workspace and again when its code changes. It scales to zero when idle. Use the same Modal environment for deployment and the server.

```bash
uvx --python 3.11 modal@1.7.1 token new
uvx --python 3.11 modal@1.7.1 deploy scripts/gpu/dense.py
npm run dev:local
```

Local development can use the signed-in CLI profile. Renew an expired profile with the first command. For hosting, set the server secrets `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` for the workspace containing `roomform-dense`. Hosting needs no Python installation or GPU. To redeploy automatically after worker changes on main, configure the same two secret names in GitHub Actions with a deployment credential. The Deploy Modal reconstruction workflow can also be run manually on main. With no secrets it logs a notice and skips deployment. Without credentials the Modal build button is disabled. A failed build logs one `Modal reconstruction failed` line with the build ID (`requestId`), the Modal call ID (`callId`), the stage, the cause and the error type. Open the call in Modal for the full error.

### Standalone GPU jobs on Modal

Run these from the project root with uv and an authenticated Modal profile. If needed, sign in with `uvx --python 3.11 modal@1.7.1 token new`. Each command starts one temporary job with a single GPU (L4, A10G or L40S), an eight-minute function timeout and no configured retries. Jobs consume workspace credits and can incur charges once credits run out. Neither the app nor CI runs these commands automatically.

```bash
# Render six views of a synthetic living room with Blender Cycles.
uvx --python 3.11 modal@1.7.1 run scripts/gpu/render.py

# Recover camera poses and fuse multi-view depth estimates into .data/room.ply.
uvx --python 3.11 modal@1.7.1 run scripts/gpu/dense.py
```

The renderer requires an empty output folder. Use `--folder` to choose a different one for subsequent runs. By default it writes `.data/sample-room/view-1.jpeg` through `view-6.jpeg`. Upload these to a Roomform room or set `ROOMFORM_COLMAP_TEST_IMAGES="$PWD/.data/sample-room"` for the integration test above. The dense job uploads the images in that directory to Modal. To process other photos, pass `--folder /path/to/photos --output .data/another-room.ply` after `dense.py`. Use a dedicated directory with 3–12 overlapping JPEG, PNG or WebP files totaling at most 32 MiB. All matching files, including embedded metadata, are sent. Existing output files are preserved.

Open the colored PLY point cloud in a viewer such as MeshLab. It has no physical scale and can have gaps on smooth or occluded surfaces. Standalone jobs do not import their results into Roomform.

## AI access

Create `~/.config/roomform/ai.json` under the server account, restrict access to that account (`chmod 600`), and restart Roomform. On Railway, use `/data/roomform-ai.json` on the persistent volume. The server checks that path only when the home directory file is absent. Restrict access to volume backups because they include this credential. Without it AI features are disabled. Previous AI environment settings are ignored.

```json
{ "baseURL": "https://router.example.com/v1", "apiKey": "dedicated ZeroRouter app key" }
```

ZeroRouter receives photos, prompts, references and masks. Roomform pins `@openai/gpt-6.3-astra` for layout planning and review and `@openai/gpt-image-2.6-sunburst` for image generation and edits. Check gateway access with `GET /v1/models?type=openai`. Routing failures never switch to direct access. For explicit direct OpenAI access, use only `{"openaiApiKey":"direct OpenAI key"}` in the file.

## Railway

The `roomform` service in the `roomform-storage` project deploys from `main`. To change infrastructure, link the production environment with `railway link -p roomform-storage -e production -s roomform`, edit `.railway/railway.ts`, and review `railway config plan --verbose` before running `railway config apply`. Keep the existing `roomform-sqlite` volume mounted at `/data`. Railway manages runtime variables separately. Rotate both Modal variables together before the deployment credential expires.

Railway skips automatic deployments for empty pushes and changes limited to GitHub Actions workflows or Dependabot configuration. Any other changed file triggers deployment, including documentation, lockfiles and `.railway/` files. Use **Deploy Latest Commit** in Railway to redeploy manually.

After deployment, verify `https://roomform.up.railway.app/api/health` returns 200, unsigned requests to `/api/reconstruct` return 401 and the sign-in redirect uses the registered callback below.

CI boots the bundled server with temporary local configuration and production mode, checks the health endpoint, and confirms anonymous reconstruction requests return 401. Railway sets `ROOMFORM_LOCAL=true` only for the production build so Vite can bundle without resolving runtime credentials. Never set it as a service variable. At startup, `npm start` validates the runtime configuration through Varlock. Before deploying, supply `BITWARDEN_ACCESS_TOKEN`, `AUTH_CLIENT_ID`, `ALLOWED_USER_SUBS`, and `APP_URL` (see [Authentication](#authentication)).

Mount a persistent volume at `/data`, set `DATA_DIR=/data`, and use one replica. The service configuration lives in [`.railway/railway.ts`](.railway/railway.ts). The app uses SQLite in WAL mode. Room changes run in short synchronous transactions. Image generation takes place outside those transactions. Back up the persistent volume before migrating or removing it.

Images live as SQLite blobs. Memory-heavy generation, brush edits, and reconstruction share one server-wide processing slot. Image inputs have a 32 MB aggregate budget checked from SQLite blob lengths before loading. Variations use serial single-image provider calls and are saved one at a time. See the [memory investigation](docs/image-memory-investigation.md) for evidence and remaining limits; the former production service had a 1 GB ceiling, and 500 MB is not a supported capacity claim.

### Upgrading an existing room database

Stop the previous server and take a consistent backup of the volume before the first start. Include SQLite's WAL files in a volume snapshot. Run one server version at a time.

On first access to each workspace, Roomform converts that owner's `rooms.json` object into separate room and design rows in `roomform.sqlite`. The first request can take longer in a large workspace. SQLite commits all the new rows and removal of the old object together. A failed conversion leaves the original data available for a retry. Other owners migrate when they open their own workspaces. Media keys, sign-in identities and usage history stay in place. No migration command is required.

The old server reads only the previous format. For a rollback, stop the new server and restore the matching pre-upgrade backup before starting the old version. Save a copy of the current volume first if you need to recover edits made after the backup.

### Dense preview storage

Large new dense previews use a gzip-compressed `.points-v1.gz` object. Existing JSON previews continue to work and stay unchanged. The original PLY is stored separately and downloads at its original precision. A server rollback after saving one of these previews must retain the reader introduced in [#61](https://github.com/aranlucas/interior-design/pull/61) (`5de13ec`). That version also supports the previous JSON API and can continue writing new previews as JSON.

## Authentication

Roomform uses [shared Better Auth](https://auth.aranlucas.workers.dev) as its sole identity provider. Roomform is an OpenID Connect client and has no local accounts or passwords. In [Auth operator](https://auth.aranlucas.workers.dev/account/operator), choose **Create client** for a confidential web client with authorization code, HTTP Basic (`client_secret_basic`), PKCE and `openid profile email`. Set `APP_URL` to the non-loopback HTTPS origin and register exactly `<APP_URL>/api/auth/callback/sidequest`. The production callback registered with shared Auth is `https://roomform.up.railway.app/api/auth/callback/sidequest`. Logout is local and needs no post-logout URL. Use a separate registered HTTPS origin for authenticated development or `npm run dev:local` on loopback without credentials.

Set `AUTH_CLIENT_ID` in the service environment and store the matching `AUTH_CLIENT_SECRET` in the Bitwarden entry referenced by `.env.schema`. Keep a stable random `SESSION_SECRET` of at least 32 characters in Bitwarden. `openid-client` checks state, nonce, signature, expiry and audience. Roomform pins the issuer to `https://auth.aranlucas.workers.dev/api/auth` and the ID-token algorithm to RS256. UserInfo must match the verified subject.

**Existing sessions are signed out once.** Back up the volume before deployment. Startup adds `roomform_sessions` to `roomform.sqlite` and leaves legacy Better Auth tables untouched. New sessions store a keyed hash of a random token, the shared subject, display name, optional email and expiry. Provider tokens are discarded after sign-in.

Set `ALLOWED_USER_SUBS` in the service environment to the exact, case-sensitive shared Auth user IDs separated by spaces or commas. While signed in to shared Auth, open [your session](https://auth.aranlucas.workers.dev/api/auth/get-session) and copy only `user.id` (the OIDC `sub`). Keep the rest of that response private. Include your own ID first. For an existing deployment, set this variable **before deploying**, deploy and verify sign-in, then remove Roomform's old `AUTH_ALLOWED_EMAILS` and any `AUTH_ISSUER` override. Room ownership still uses `sub`, so the authentication change requires no owner remapping.

Outside local development, a missing or empty list admits nobody. Unlisted accounts get a 403 at sign-in. Roomform checks the list again on every request with a seven-day SQLite session and an opaque Secure, HttpOnly cookie, so revocations apply as soon as the updated environment takes effect. Browser mutations require the configured app origin. Local bypass requires a loopback Vite host and refuses legacy auth settings, including `DEV_AUTH_BYPASS`.

## Working with room photos and 3D guides

Roomform keeps the stage image and its thumbnail separate. The browser prepares a JPEG thumbnail up to 256 px across during photo uploads. For imported references, older photos and designs missing a preview, the browser creates one as the image nears the visible strip. New generations, final renders and brush edits get a server-made JPEG up to 320 px across. If the encoder cannot make one, the browser can still fetch the original once and save a preview up to 640 px across. Generation, downloads and reconstruction keep using the originals.

The studio loads the 3D controls and saved scene when you first open **3D room**. You can switch back to the photo or design and return to an unsaved layout in the same room. Save your changes before leaving the room or reloading.

See [Studio performance](docs/studio-performance.md) for local measurements and how to repeat the checks.

Open **3D room → Build 3D room** to reconstruct overlapping photos with COLMAP. Use several closer angles of the same unchanged room, with details visible in multiple photos. The result is a sparse, partial cloud of colored points and recovered camera positions, with gaps on blank walls and unseen areas. It has no known physical scale and is not a solid mesh or measurement tool. No OpenAI key or external image service is needed.

If alignment fails, **Help match photo details** accepts at least 12 distinct corresponding points in a pair of photos, using pointer or keyboard input. Matches undergo geometric verification and do not guarantee reconstruction. **Use a manual layout** offers an editable photo-covered rectangular room as a fallback. **Create AI finish** generates a separate 2D image with inferred areas labeled; it does not add measured geometry.

For a solid approximate model, choose **AI-assisted → Build AI room layout**. It sends up to eight room photos, spread across the full upload sequence, to OpenAI vision with `store: false` using the direct API key or the configured ZeroRouter connection. The model estimates walls, openings, fixtures, large furniture and surface material categories, then reviews the draft against the original photos in a second vision request. Saved room measurements guide scale when unambiguous. Both requests use high reasoning effort; the second pass adds latency and API cost. Local checks reject invalid outlines, overlapping openings, floating doorways, furniture outside the footprint (including rotated boxes) and elements above the ceiling. Inferred surfaces appear amber; even photo-visible elements have estimated positions and dimensions. The preview uses material-specific roughness, generic wood/tile floor patterns and shaped sofas, beds and tables. These are approximate renderings, not recovered photo textures. Existing saved layouts remain readable without material or camera fields. The model also estimates where each photo was taken (position, height, direction, field of view, using the 35 mm-equivalent focal length as a hint when present; the browser reads it from EXIF before upload compression strips metadata) and the left-to-right order of fixtures in each photo. When that perceived order strongly contradicts the estimated positions, the plan is mirrored automatically and the change is listed in assumptions. Camera estimates are AI guesses, not recovered poses; the mode recovers no depth maps.

The 3D view offers **View from photo N** presets, an **Eye level** preset, a field-of-view slider, and a ceiling that appears only while the camera is inside the room. **Edit layout** lets you select, drag, rotate and delete fixtures, mirror the plan, rescale the whole estimate from one measured wall, and place product references as colored boxes at their confirmed size. Saved edits replace the build's stored layout after the same validation as an AI build; capture is disabled until edits are saved or discarded. API work runs remotely; local rendering needs no CUDA, model weights or COLMAP.

Build status survives reloads. One memory-heavy job runs at a time per server, with a 12-minute deadline for reconstruction; COLMAP uses up to four CPU threads. Cancellation stops its child process and removes temporary images and feature databases. A failed rebuild keeps the previous successful result; changed input photos mark it outdated. After a server restart, the next status request marks an interrupted build failed so it can be retried.

For AI layouts, **Capture this view → Generate this view** sends a clean JPEG of the chosen 3D camera as the first image, followed by the original source photos in evidence order, selected references, and an optional prior design. The prompt describes the saved layout in prose and lists where each wall opening, fixture and placed product falls in the captured image, projected from the saved camera in code, rather than sending raw coordinates. Eye-level interior captures are rendered as interior photographs; elevated and cutaway captures keep their composition. Placed products are mapped to their reference images, and their photos are sent automatically. The capture supplies camera/layout; source photos supply appearance evidence. This replaces the photo-only layout pre-pass, but does not guarantee adherence or physical fit.

Each guided design retains its guide and validated layout snapshot after reconstruction rebuilds. **Compare** shows guide versus design; **3D guide and source evidence** exposes retained constraints. Deleting the design removes those artifacts. Ownership, current reconstruction, source photos and capture dimensions are validated at generation: changed photos or a running/replaced build require rebuilding and a fresh capture. **Generate from photo** remains available.

Stored AI layouts use plan coordinates (+x right when facing +z). [`toSceneLayout`](src/lib/ai-room-layout-geometry.ts) converts once to Three.js coordinates, including fixture rotation and wall openings; stored evidence must retain its original convention to avoid mirrored geometry.

## Image generation

Modes are **Redesign** (restyle/refurnish while preserving architecture), **Stage** (furnish an empty room), **Paint** (change colors and finishes only), **Empty** (remove movable furniture), **Sketch** (render a drawing or 3D screenshot), and **Freestyle** (compose without a photo). Outdoor room types preserve fixed structures, boundaries, paving and permanent plantings. Optional people/pets and lighting controls affect the scene. Designs support history, starring, downloads, brush edits, a comparison slider and client-side before/after video export.

**Image settings** saves quality and size per room. Current defaults and supported choices live in [`image-settings.ts`](src/lib/image-settings.ts). The default is `gpt-image-2.6-sunburst` for detailed generation and editing, verified against the [OpenAI image generation guide](https://developers.openai.com/api/docs/guides/image-generation) on November 5, 2026. New rooms draft at Medium quality and **Match photo** framing, so a portrait or 4:3 photo is never recomposed to 16:9. **Render final** (the sparkle action on a design) re-renders that design alone at Max quality and the largest size for its aspect ratio, keeping its content unchanged. PNG output and existing sizes are retained. Complexity uses the API default (`high`). Prompts follow the [GPT Image 2.6 prompting guide](https://developers.openai.com/api/docs/guides/image-prompting): separate requested edits from preservation constraints, retain source camera and product identities, and treat estimated plans as subordinate to source evidence and confirmed measurements. Outputs above `2560x1440` are experimental. **Match photo** and captured 3D guides preserve source aspect ratio within API pixel limits; freestyle uses its orientation choice. Designs record requested model, quality and size, plus the full prompt sent to the image model (shown under the design's details) for debugging and evaluation. Prompts are stored as separate objects, one per run and shared by its variations, so the per-user room data that status polls re-read stays small. Filmstrips use stored JPEG previews. The stage, downloads and brush edits use the full PNG. Single-image runs also record reported output-token usage; displayed image-output cost uses the documented $30 per million output tokens for GPT Image 2.5 and 2.6 Sunburst/Flare and excludes input tokens. Transient rate limits retry twice with backoff, while exhausted credits stop immediately. Brush edits keep the source design's size and quality, can include up to four references (sent after the design image), record usage and cost, and use the same retries.

Runs request 1, 2, 4 or 8 variations using serial single-image provider calls. Each image records its own reported usage and cost. This repeats input billing per variation and takes longer than a batched call. If any variation fails, the whole job fails and intermediate media are removed; completed provider calls may still be charged. A per-user lease and a server-wide processing slot remain held until settlement, including cleanup. Busy requests return 409 before image loading, rather than joining an in-memory queue. The [memory investigation](docs/image-memory-investigation.md) records evidence and remaining capacity limits.

`GENERATION_DAILY_CAP_USD` (default $10) caps each user's recorded image cost over any 24 hours; `0` blocks paid image work. Generation, final renders and brush edits that start at or above the cap return 429 before any provider call. A ledger records each billed image call, including calls from jobs that later fail, and keeps it when designs or rooms are deleted. A job that starts under the cap runs to completion, so spend can exceed the cap by one job. Only the output cost the app already displays counts: input tokens, models without a known price, the placement pre-pass and AI room layouts are not counted, and the sign-in allowlist is their only gate.

Room measurements and editable product dimensions guide scale; client-supplied room measurements take precedence over estimates. Redesign and Stage generations with at least one product reference first attempt a structured vision placement plan with Astra, falling back to prompt-only guidance on failure (failures are logged). Other modes, outdoor rooms and captured AI layouts skip that pre-pass. Empty mode sends no reference images; Paint mode treats references as color and material swatches only. Product sizes are related to familiar objects (door widths, counter and door heights), and with room measurements, to each measured side, since the target wall is unknown.

To compare prompt changes, `src/lib/generation-eval.integration.test.ts` runs a case file through real generation and a vision-model judge, writing images, prompts and scores per label. It is skipped unless `ROOMFORM_EVAL_CASES` is set and requires configured AI access, and every run is billed; see the file header for the case format. Pixel dimensions are never physical measurements, and AI output does not guarantee product fit.

Product import reads metadata and images from public HTTPS pages, including Shopify variant images and size choices. Confirm or edit imported dimensions before generation. Requests reject non-public IP ranges, pin validated DNS results and recheck redirects. Pages that block access or require JavaScript need an uploaded photo; there is no automatic Zillow import or general web scraper.

## Reliability validation

See [the behavior audit](docs/reliability-audit.md) for findings and scope. CI runs the existing checks/tests, a production build without external secrets, and `npm run test:e2e` using published `e2e` and its web engine. The browser journey creates a room, autosaves a brief, renames it, verifies persistence after reload, and deletes it. A second journey uploads a photo, generates designs, recovers from a provider failure and checks the history after reload. The browser tests use an isolated `.data/e2e` SQLite database, the existing development auth bypass and a temporary home directory whose `ai.json` points at a loopback provider, so they never read your AI key or make a paid call. CI uploads browser failure evidence.

Run `npm run verify` for the same checks locally. It chains `check`, `test`, `lint`, `fmt:check`, a credential-free build, `test:smoke` and `test:e2e`, and takes 20–35 seconds on a recent laptop. Use Node 26 (see `.node-version`), run `npm ci`, then run `npm run test:e2e:install` once. The installer downloads the web engine's pinned Chromium headless shell. On Linux, it may need package-manager privileges to install missing browser libraries. `test:smoke` starts the existing `.output` build in production mode with throwaway data, so build first when you run it alone. Use `ROOMFORM_LOCAL=true npm run build` for that build and `ROOMFORM_LOCAL=true npm exec -- varlock load --agent` to inspect the credential-free config.

`verify` does not cover real AI providers, shared Auth sign-in, COLMAP or Modal reconstruction, or a Railway deployment. The GPU worker's CPU geometry test is separate because it needs Python packages. Use Python 3.10–3.14; this PyCOLMAP release has no wheels for other versions:

```bash
python3 -m venv .data/stereo
.data/stereo/bin/pip install modal==1.7.1 pycolmap==4.2.1 opencv-python-headless==5.1.0.95 pillow==11.3.0
.data/stereo/bin/python scripts/gpu/test_dense.py
```
