# Roomform features

| Feature                                     | Covers                                                                        |
| ------------------------------------------- | ----------------------------------------------------------------------------- |
| [Design from a photo](design-from-photo.md) | New room, upload, generated design, provider failure, retry, no photo         |
| [Change a design](change-design.md)         | Brush edit, final render, saving, deleting                                    |
| [References](references.md)                 | Product photos in a design, and links the importer must refuse                |
| [Room in 3D](room-in-3d.md)                 | Manual layout, AI layout, designing from a camera angle, engines that are off |
| [Limits and storage](limits-and-storage.md) | Spending cap, restart, foreign requests, deleting a room                      |

## Baseline

Launch and Doctor from [SKILL.md](../SKILL.md) have passed in this shell. The files do not depend on each other: each makes its own room. Define these helpers first:

```sh
v_page() { v_pw --raw run-code "async page => { $1 }"; }
v_press() { v_page "await page.getByRole('button', { name: '$1', exact: true }).click(); return 'pressed: $1'"; }
v_text() { v_page "await page.getByText('$1').first().waitFor({ timeout: 20000 }); return 'saw: $1'"; }
v_brief() { v_page "await page.getByRole('textbox', { name: 'Brief', exact: true }).fill('$1'); await page.locator('.panel-foot [role=status]').getByText('Saved').waitFor(); return 'saved: $1'"; }
v_design() { v_page "await page.getByRole('button', { name: 'Show design $1', exact: true }).and(page.locator('[aria-pressed=true]')).waitFor({ timeout: 30000 }); await page.waitForFunction(() => document.querySelector('.canvas img[alt=Design]')?.naturalWidth); return 'design $1: ' + await page.locator('.canvas img[alt=Design]').evaluate(one => one.naturalWidth + 'x' + one.naturalHeight)"; }
v_send() { local method=$1 route=$2; shift 2; v_api -X "$method" -H "Origin: $URL" "$URL/api/$route" "$@"; }
v_room() { ROOM=$(v_send POST rooms -H 'Content-Type: application/json' -d '{"type":"Bedroom"}' | sed 's/ 200$//' | jq -r .id); v_send PATCH rooms -F roomId="$ROOM" -F kind=room -F name=corner -F "file=@$RUN/corner.png;type=image/png" | tail -c 5; v_open; }
v_open() { v_page "await page.goto('$URL/rooms/$ROOM'); await page.getByRole('button', { name: 'Show corner', exact: true }).waitFor(); return 'room is open'"; }
v_delete() { v_page "await page.evaluate(() => { window.confirm = text => { window.asked = text; return true; }; }); const answer = page.waitForResponse(r => r.request().method() === 'DELETE'); await page.getByRole('button', { name: '$1' }).click(); return (await answer).status() + ' ' + await page.evaluate(() => window.asked)"; }
v_count() { v_ready && v_sql "SELECT count(*) FROM studio_designs WHERE room_seq = (SELECT seq FROM studio_rooms WHERE id = '$ROOM')"; }
v_calls() { v_ready && grep -c '"url":"/v1/\(images\|responses\)' "$EVIDENCE/gateway.log"; }
v_last() { v_ready && tail -1 "$EVIDENCE/gateway.log"; }
```

`$RUN/corner.png` is the room photo, brick red, 90x60. Every picture from the stand-in is green, 48x32, so you can tell them apart. The stand-in writes one line per request to `gateway.log`. It reacts to words in the brief: `NOCREDIT` is refused, and `COSTLY` uses 12 dollars of output.

## Proof rules

- A picture in the page is not proof. Read the provider request with `v_last` and the stored design with `v_count`.
- A refused step must leave nothing behind: no new design, and no new line in `gateway.log` where the app must refuse first.
- A line that starts with `STOP`, or an empty line where a value is expected, is a failure.
- The studio shows a change before the server has stored it. `v_delete` answers the question with yes, waits for the server and prints both.
- Never sleep for a fixed time. `v_text` and `v_design` wait.
