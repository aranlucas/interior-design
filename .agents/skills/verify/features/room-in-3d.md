# Room in 3D

The user sees the room as a 3D model. It comes from measurements typed by hand, from an AI estimate, or from matched photos.

## Sub-features

- Manual layout: measurements, and photos on the walls.
- AI layout: an estimate from the photos.
- A design made from a chosen camera angle.
- Engines that are not set up say so.

## How to get to it (user POV)

Open a room with a photo and choose `3D room`. Choose a method, or `Use a manual layout`.

## Driving it with playwright-cli

Preconditions: Doctor passed and the helpers in [README.md](README.md) are defined.

1. Set a width of 6 metres by hand and save. Expect `saw: Room layout saved.` and `6`. Open the picture: the brick-red photo is on a wall of a room. A black or empty picture is a failure.

   ```sh
   v_room; v_press '3D room'; v_press 'Use a manual layout'
   v_page "await page.locator('.room-setup').getByLabel('Width (m)').fill('6'); await page.getByRole('button', { name: 'Save room layout', exact: true }).click(); return 'saving'"; v_text 'Room layout saved.'
   v_sql "SELECT json_extract(data, '$.model.width') FROM studio_rooms WHERE id = '$ROOM'"; v_pw screenshot 'canvas' --filename=manual-3d.png > /dev/null
   v_press 'Hide manual layout'
   ```

2. Ask for the engines that are not set up. Expect both messages and `true true`: the build buttons are off.

   ```sh
   v_text 'Photo reconstruction isn’t available on this server'; v_press 'Modal GPU'; v_text 'Modal isn’t configured on this server'
   v_page "const modal = await page.getByRole('button', { name: 'Build on Modal' }).isDisabled(); await page.getByRole('button', { name: 'Photo matching' }).click(); return modal + ' ' + await page.getByRole('button', { name: 'Build 3D room' }).isDisabled()"
   ```

3. Build with AI. Expect two more provider calls (a draft and a review), `ai-layout 1`, and a picture with walls, a window and an island.

   ```sh
   v_calls; v_press 'AI-assisted'; v_press 'Build AI room layout'; v_text 'AI-estimated layout from'; v_calls; v_last
   v_sql "SELECT json_extract(data, '$.reconstruction.result.kind'), json_extract(data, '$.reconstruction.result.fixtureCount') FROM studio_rooms WHERE id = '$ROOM'"
   v_page "await page.getByRole('button', { name: 'Capture this view', exact: true }).click(); await page.getByRole('img', { name: 'Room layout from the selected camera angle' }).waitFor(); return 'captured'"; v_pw screenshot 'canvas' --filename=ai-3d.png > /dev/null
   ```

4. Design from that angle. Expect `design 1: 48x32`, `"pictures":2` (the captured view and the photo) and `1`.

   ```sh
   v_brief BRIEF-angle; v_press 'Generate this view'; v_design 1; v_last
   v_sql "SELECT json_extract(data, '$.guide.key') IS NOT NULL FROM studio_designs ORDER BY seq DESC LIMIT 1"
   ```

## Gotchas

- The stand-in always returns the layout from `src/lib/ai-room-layout.fixture.ts`, whatever the photo shows.
- Launch points `COLMAP_BIN` at a missing file, so photo matching is off even where COLMAP is installed.
- Modal costs money. Never give the run a Modal token.
