---
name: verify
description: Verify Roomform by running the local studio against a loopback image gateway, then driving a room from photo to generated design, the 3D view, the spending cap and the request guards in a headless browser. Use before shipping a change to src/; skip for docs-only or test-only changes.
---

# Verify Roomform

`npm run verify` covers the suites. This drives the studio by hand. Only ZeroRouter is a stand-in, and every other step runs the real server, job and SQLite store. No secrets. Run everything from the repository root in one shell.

## Launch

`dev:local` skips the Keychain and login. `HOME` must point at the temporary folder: the app reads its paid AI key from `~/.config/roomform/ai.json`. Ports 4505 and 4506 must be free.

```sh
OUT=$(mktemp -d); URL=http://127.0.0.1:4505; mkdir -p $OUT/home/.config/roomform
npm ci
echo '{"baseURL":"http://127.0.0.1:4506/v1","apiKey":"stub"}' > $OUT/home/.config/roomform/ai.json
node -e 'require("sharp")({ create: { width: 90, height: 60, channels: 3, background: "#8a9a5b" } }).png().toFile(process.argv[1])' $OUT/corner.png
cat > $OUT/gateway.mjs <<'JS'
// Answers image calls with one green PNG. A brief that says FAILBRAND gets a refusal.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const image = readFileSync(new URL("corner.png", import.meta.url)).toString("base64");
createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part.toString("latin1");
  console.log(JSON.stringify({ url: request.url, photo: body.includes("Content-Type: image/"), brief: body.match(/BRIEF-\w+|FAILBRAND/)?.[0] }));
  const [status, reply] = !request.url.startsWith("/v1/images/") ? [404, { error: { message: "no such model" } }]
    : body.includes("FAILBRAND") ? [500, { error: { message: "gateway refused" } }]
    : [200, { created: 1, data: [{ b64_json: image }], usage: { input_tokens: 1, output_tokens: 1000, total_tokens: 1001 } }];
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
}).listen(4506, "127.0.0.1");
JS
node $OUT/gateway.mjs > $OUT/gateway.log 2>&1 & GATEWAY=$!
serve() { HOME=$OUT/home APP_URL=$URL DATA_DIR=$OUT/data GENERATION_DAILY_CAP_USD=$1 npm run dev:local -- --port 4505 --strictPort > $OUT/app.log 2>&1 & APP=$!; curl -s --retry 60 --retry-delay 1 --retry-connrefused $URL/api/health; echo; }
stop() { kill $APP; sleep 1; }
serve 10
pw() { (cd "$OUT" && npx -y @playwright/cli@latest -s=roomform "$@"); }
quiet() { pw "$@" | grep -A3 '^### Error'; }
button() { quiet click "getByRole('button', { name: '$1', exact: true })"; }
brief() { quiet fill "getByRole('textbox', { name: 'Brief', exact: true })" "$1"; sleep 2; }
designs() { pw --raw run-code "async page => { await page.waitForTimeout(4000); return page.getByRole('button', { name: /^Show design/ }).count() }"; }
```

Ready when health returns `"ok":true`. Any other answer means port 4505 belongs to another process: change it in `URL` and `serve`.

## Drive

1. Photo to design. Expect `1` design, and one gateway line with the photo and `BRIEF-moss`.

   ```sh
   pw open $URL/rooms; sleep 3; button Bedroom; sleep 2; brief "BRIEF-moss reading corner"
   quiet run-code "async page => { await page.locator('.strips input[type=file]').setInputFiles('$OUT/corner.png') }"
   button "Generate image"; designs; cat $OUT/gateway.log; pw screenshot --filename=design.png
   ```

2. A provider failure costs no design. Expect `gateway refused` (the app passes the provider's message on), still `1`, then `2` after fixing the brief and retrying. Both survive a reload, with the brief.

   ```sh
   brief FAILBRAND; button "Generate image"; designs; pw --raw eval "document.querySelector('.generation-error').innerText"
   brief "BRIEF-oak floor"; button "Try again"; designs
   quiet reload; designs; pw --raw eval "el => el.value" "getByRole('textbox', { name: 'Brief', exact: true })"
   ```

3. The 3D view draws with the photo on a wall. Look at the picture: a black or empty canvas is a failure.

   ```sh
   button "3D room"; sleep 2; button "Use a manual layout"; sleep 3; pw screenshot canvas --filename=manual-3d.png
   pw --raw eval "document.querySelectorAll('canvas').length"; pw console error
   ```

4. Attack the API. Expect `403` for a foreign origin; `Use a public HTTPS` for each internal import, except the last, a public name that resolves to loopback: `Private network addresses are not supported.`; a refusal for an SVG upload; `404` for another owner's picture. The gateway log must not grow.

   ```sh
   ROOM=$(curl -s $URL/api/rooms | node -pe 'const r = JSON.parse(require("fs").readFileSync(0)); (r.rooms ?? r)[0].id'); wc -l < $OUT/gateway.log
   call() { curl -s -w ' %{http_code}\n' -H "origin: ${ORIGIN:-$URL}" "$@"; }
   ORIGIN=https://evil.test call -H 'content-type: application/json' -d '{"name":"x"}' $URL/api/rooms
   for target in http://example.com/a.png https://127.0.0.1/a.png https://169.254.169.254/latest/meta-data "https://[::ffff:10.0.0.1]/a.png" https://localhost/a.png https://127.0.0.1.nip.io/a.png; do call -H 'content-type: application/json' -d "{\"roomId\":\"$ROOM\",\"url\":\"$target\",\"name\":\"\"}" $URL/api/import; done
   echo '<svg xmlns="http://www.w3.org/2000/svg"/>' > $OUT/x.svg; call -X PATCH -F roomId=$ROOM -F kind=room -F "file=@$OUT/x.svg;type=image/svg+xml" $URL/api/rooms
   call "$URL/api/media?key=users/someone-else/a.png"; wc -l < $OUT/gateway.log
   ```

5. The cap blocks paid work before the gateway, and the data survives a restart. Expect the image budget message, `2` designs and no new gateway line. Then delete the room: expect the `New room` page.

   ```sh
   stop; serve 0; quiet goto $URL/rooms/$ROOM; sleep 3; button "Generate image"; designs
   pw --raw run-code "async page => page.getByText(/image budget/).first().innerText()"; wc -l < $OUT/gateway.log
   quiet run-code "async page => { page.once('dialog', d => d.accept()); await page.getByRole('button', { name: /^Delete room/ }).click() }"; sleep 2
   pw --raw eval "location.pathname + ' ' + document.querySelector('h1, h2').innerText"
   ```

Real image quality, shared sign-in, COLMAP and Modal builds stay unverified. Modal and ZeroRouter cost money: get the user's explicit go-ahead first.

## Clean up

```sh
pw close; stop; kill $GATEWAY
```

Screenshots stay in `$OUT`.

## Report

List the journeys driven, the values printed, and the screenshot paths. Say that the image gateway was a stand-in. If launch failed, quote `$OUT/app.log`.
