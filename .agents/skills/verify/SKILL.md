---
name: verify
description: Verify Roomform by running the local studio against a stand-in image provider, then driving a room from photo to generated design, brush edits, references, the 3D view and the spending cap in a headless browser. Use before shipping a change to src/; skip for docs-only or test-only changes.
---

# Verify Roomform

`npm run verify` covers the suites. This drives the studio by hand, as a user would. Only the paid AI provider is a stand-in: the server, the jobs and the SQLite store are real. It needs no secrets.

Run everything from the repository root in one zsh or bash shell. It needs the Node version in `.node-version`, npm, `curl`, `jq`, `lsof` and Google Chrome.

## Launch

The run uses a copy of your working tree, without ignored files and `.env*`. It has a temporary home folder and an empty environment, because the app reads its paid AI key from `~/.config/roomform/ai.json`. Ports are chosen after the install. Two runs can go side by side.

```sh
REPO=$PWD; EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d)}; RUN=$(mktemp -d); COPY=$RUN/app KEY=stand-in-$RANDOM$RANDOM PORT= URL= APP= GATE= GATEWAY= CHECKED=
v_iso() { env -i PATH="$PATH" LANG=en_US.UTF-8 HOME="${RUN:?}/home" CI=1 VARLOCK_TELEMETRY_DISABLED=1 "$@" < /dev/null; }
v_files() { (cd "$REPO" && comm -23 <(git -c core.quotePath=false ls-files -co --exclude-standard | sort -u) <(git -c core.quotePath=false ls-files -d | sort -u) | awk '/\.env\.(schema|example)$/ || !/(^|\/)\.env[^\/]*$/'); }
v_sums() { v_files | (cd "$1" && tr '\n' '\0' | xargs -0 shasum 2>&1); }
v_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
v_inside() { lsof -a -d cwd -Fpn 2> /dev/null | awk -v run="${RUN:?}/" '/^p/ { pid = substr($0, 2) } /^n/ && index($0 "/", run) { print pid }' | paste -sd, -; }
v_strays() { { ps -axww -o pid=,lstart=,command= | grep -F "${RUN:?}/" | grep -vF 'grep -F'; ps -ww -o pid=,lstart=,command= -p "$(v_inside)" 2> /dev/null; } | awk -v me=$$ '$1 != me' >> "$RUN/procs"; }
v_alive() { ps -ww -o pid=,lstart=,command= -p "$(awk '{print $1}' "$RUN/procs" | sort -u | paste -sd, -)" 2> /dev/null | grep -Fxf "$RUN/procs" | awk '{print $1}'; }
v_gateway() { cat > "$RUN/gateway.mjs" <<'JS'
import { createServer } from "node:http";
import { createRequire } from "node:module";
const [app, port, key] = process.argv.slice(2);
const { exampleAiRoomLayout } = await import(app + "/src/lib/ai-room-layout.fixture.ts");
const picture = await createRequire(app + "/")("sharp")({ create: { width: 48, height: 32, channels: 3, background: "#2e8b57" } }).png().toBuffer();
createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part.toString("latin1");
  const brief = body.match(/BRIEF-\w+|NOCREDIT|COSTLY/)?.[0];
  const [status, message, code] = request.headers.authorization !== `Bearer ${key}` ? [401, "not the key of this run"] : brief === "NOCREDIT" ? [429, "no credit", "insufficient_quota"] : [200];
  const reply = status !== 200 ? { error: { message, code } }
    : request.url.startsWith("/v1/images/") ? { created: 1, data: [{ b64_json: picture.toString("base64") }], usage: { input_tokens: 1, output_tokens: brief === "COSTLY" ? 400000 : 1000, total_tokens: 1 } }
    : request.url === "/v1/responses" ? { id: "r", object: "response", created_at: 1, model: "stand-in", status: "completed", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, output: [{ id: "m", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(exampleAiRoomLayout()), annotations: [] }] }] }
    : undefined;
  console.log(JSON.stringify({ url: request.url, status: reply ? status : 404, pictures: body.match(/Content-Type: image\/|data:image\//gi)?.length ?? 0, mask: body.includes('name="mask"'), brief }));
  response.writeHead(reply ? status : 404, { "content-type": "application/json" }).end(JSON.stringify(reply ?? { error: { message: "no such endpoint" } }));
}).listen(Number(port), "127.0.0.1");
JS
  exec env -i PATH="$PATH" node "$RUN/gateway.mjs" "$COPY" "$GATE" "$KEY"; }
v_app() { cd "$COPY" && exec env -i PATH="$PATH" HOME="$RUN/home" VARLOCK_TELEMETRY_DISABLED=1 ROOMFORM_LOCAL=true APP_URL="$URL" DATA_DIR="$RUN/data" COLMAP_BIN="$RUN/no-colmap" node "$COPY/node_modules/.bin/vite" --host 127.0.0.1 --port "$PORT" --strictPort; }
v_serve() { v_app >> "$EVIDENCE/app.log" 2>&1 < /dev/null & APP=$! ; for _ in $(seq 60); do v_strays; curl -sf -m 5 "$URL/api/health" && return; kill -0 $APP || return 1; sleep 1; done; return 1; }
v_launch() {
  [ -n "$RUN" ] && mkdir -p "$EVIDENCE" "$RUN/home/.config/roomform" "$COPY" && : > "$RUN/procs" || return 1
  echo '{"browser":{"launchOptions":{"args":["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1"]}}}' > "$RUN/browser.json"
  SUMS=$(v_sums "$REPO"); v_files | tar -C "$REPO" -cf "$RUN/copy.tar" -T - && tar -xf "$RUN/copy.tar" -C "$COPY" || return 1
  (cd "$COPY" && v_iso npm ci && v_iso npm install --silent --prefix "$RUN/cli" @playwright/cli@0.1.27) > "$EVIDENCE/install.log" 2>&1 || { tail -20 "$EVIDENCE/install.log"; return 1; }
  GATE=$(v_port); echo "{\"baseURL\":\"http://127.0.0.1:$GATE/v1\",\"apiKey\":\"$KEY\"}" > "$RUN/home/.config/roomform/ai.json"
  v_gateway > "$EVIDENCE/gateway.log" 2>&1 < /dev/null & GATEWAY=$!
  (cd "$COPY" && v_iso node -e 'require("sharp")({ create: { width: 90, height: 60, channels: 3, background: "#c0563b" } }).png().toFile(process.argv[1])' "$RUN/corner.png") || return 1
  PORT=$(v_port); URL=http://127.0.0.1:$PORT; v_serve
}
printf 'RUN=%q REPO=%q EVIDENCE=%q\n' "$RUN" "$REPO" "$EVIDENCE"; v_launch; echo " launch $?"
```

`{"ok":true}` and `launch 0` mean something answers; Doctor proves that it is this app. If Launch failed, read `install.log`, `gateway.log` and `app.log` in `$EVIDENCE`, clean up and stop. Never use a real AI key or Modal here: they cost money.

## Doctor

```sh
v_browser() { (cd "$EVIDENCE" && v_iso env PLAYWRIGHT_MCP_CONFIG="$RUN/browser.json" "$RUN/cli/node_modules/.bin/playwright-cli" -s="${RUN##*/}" "$@"); }
v_ready() { [ -n "$CHECKED" ] || { echo "STOP: Doctor has not passed" >&2; return 1; }; }
v_pw() { v_ready && v_browser "$@"; }
v_api() { v_ready && curl -s -w ' %{http_code}\n' "$@"; }
v_sql() { v_iso node --no-warnings -e 'const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]); for (const row of db.prepare(process.argv[2]).all()) console.log(Object.values(row).join(" "))' "$RUN/data/roomform.sqlite" "$1"; }
v_listeners() { v_strays; lsof -a -nP -iTCP -sTCP:LISTEN -p "$(v_alive | paste -sd, -)" -Fn | grep '^n' | sort -u; }
v_loopback() { [ "$(v_listeners | wc -l)" -ge 2 ] && ! v_listeners | grep -vE '^n(127\.0\.0\.1|\[::1\]):'; }
v_checks() {
  [ -n "$APP" ] && [ "$(lsof -t -nP -iTCP:$PORT -sTCP:LISTEN)" = "$APP" ] && echo "app is ours" &&
    [ -n "$GATEWAY" ] && [ "$(lsof -t -nP -iTCP:$GATE -sTCP:LISTEN)" = "$GATEWAY" ] && echo "provider is the stand-in" &&
    [ "$(jq -r '.baseURL + " " + .apiKey' "$RUN/home/.config/roomform/ai.json")" = "http://127.0.0.1:$GATE/v1 $KEY" ] && [ "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $KEY" "http://127.0.0.1:$GATE/v1/none")" = 404 ] && echo "app is set to use it" &&
    v_loopback && echo "loopback only" &&
    [ -n "$SUMS" ] && [ "$SUMS" = "$(v_sums "$REPO")" ] && [ "$SUMS" = "$(v_sums "$COPY")" ] && echo "copy is current" &&
    [ "$(curl -sf -m 10 "$URL/api/session" | jq -c '[.local, .generationConfigured, .viaZeroRouter]')" = '[true,true,true]' ] && echo "session is local" &&
    [ "$(curl -sf -m 10 "$URL/api/rooms" | jq length)" = "$(v_sql 'SELECT count(*) FROM studio_rooms')" ] && lsof -p $APP -Fn | grep -qF "$RUN/data/roomform.sqlite" && echo "data is this run's" &&
    v_browser open "$URL/rooms" > /dev/null && [ "$(v_browser --raw run-code "async page => { await page.locator('.room-type:enabled, .panel').first().waitFor({ timeout: 30000 }); return page.url().split('/rooms')[0] + ' ' + await page.title() }")" = "\"$URL Roomform\"" ] && echo "browser shows it"
}
v_doctor() { CHECKED=; v_checks > "$EVIDENCE/doctor.txt" 2>&1 && CHECKED=1; cat "$EVIDENCE/doctor.txt"; v_ready; }
v_doctor; echo "doctor $?"
```

Expect eight lines and `doctor 0`. The checks stop at the first that fails, and every later step refuses to run until all have passed.

## Drive

[features/README.md](features/README.md) lists each feature and holds the helpers they share. Run the files your change touches, or all of them for a change to `src/lib/storage.server.ts`, `src/hooks/use-studio.ts` or a dependency.

## Evidence

Everything goes in `$EVIDENCE`, outside the repository. Open every screenshot. Pair each action with the row, the provider request or the picture it changed.

## Clean up

This works after a crash too. In a new shell, first paste the `RUN=… REPO=… EVIDENCE=…` line that Launch printed first and go to `$REPO`.

```sh
v_inside() { lsof -a -d cwd -Fpn 2> /dev/null | awk -v run="${RUN:?}/" '/^p/ { pid = substr($0, 2) } /^n/ && index($0 "/", run) { print pid }' | paste -sd, -; }
v_strays() { { ps -axww -o pid=,lstart=,command= | grep -F "${RUN:?}/" | grep -vF 'grep -F'; ps -ww -o pid=,lstart=,command= -p "$(v_inside)" 2> /dev/null; } | awk -v me=$$ '$1 != me' >> "$RUN/procs"; }
v_alive() { ps -ww -o pid=,lstart=,command= -p "$(awk '{print $1}' "$RUN/procs" | sort -u | paste -sd, -)" 2> /dev/null | grep -Fxf "$RUN/procs" | awk '{print $1}'; }
v_stop() {
  [ -n "$RUN" ] && [ -f "$RUN/procs" ] || { echo "nothing to clean up: RUN is not set to a run folder"; return 1; }
  for _ in $(seq 20); do v_strays; [ -z "$(v_alive)" ] && break; v_alive | xargs kill 2> /dev/null; sleep 0.5; done
  v_strays; v_alive | xargs kill -9 2> /dev/null; sleep 0.5; v_strays
  [ -z "$(v_alive)" ] && echo "all processes stopped" && rm -rf "${RUN:?}"
}
v_stop; CHECKED=; ls "$EVIDENCE"; echo "evidence: $EVIDENCE"; git status --short
```

Expect `all processes stopped`. It stops only processes that were started from this run's own folder or that work inside it. Keep `$EVIDENCE`. The checkout must show only your own changes.

## Report

Give each command, its answer and the output that proves the change. Say that the AI provider was a stand-in. If Launch failed, quote its log. Real image quality, shared sign-in, COLMAP and Modal builds, and the Railway deployment stay unverified. `npm run test:smoke` checks the production build and its sign-in wall.
