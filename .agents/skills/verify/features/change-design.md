# Change a design

A finished design can be changed in one spot with a brush, rendered again at the highest quality, saved as a favourite, or deleted.

## Sub-features

- Brush edit: only the painted area may change.
- Final render of a chosen design.
- Saved designs and the filter for them.
- Deleting a design with its picture.

## How to get to it (user POV)

Select a design. The buttons above the picture are `Brush edit this design`, `Render final at maximum detail` and `Save design`. The delete button is on the small picture under `Designs`.

## Driving it with playwright-cli

Preconditions: Doctor passed and the helpers in [README.md](README.md) are defined.

1. Start with one design. Expect `design 1: 48x32`.

   ```sh
   v_room; v_brief BRIEF-base; v_press 'Generate image'; v_design 1
   ```

2. Paint over the middle and describe the change. Expect `design 2: 48x32`, a line with `"mask":true` and `BRIEF-rug`, and `edit`.

   ```sh
   v_press 'Brush edit this design'
   v_page "const area = page.getByLabel('Design brush editor'); await page.locator('dialog button.primary:enabled').waitFor(); const box = await area.boundingBox(); await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 30, box.y + 20, { steps: 5 }); await page.mouse.up(); await page.getByRole('textbox', { name: 'Change', exact: true }).fill('BRIEF-rug'); await page.screenshot({ path: 'brush.png' }); await page.getByRole('button', { name: 'Generate edit', exact: true }).click(); return 'painted'"
   v_design 2; v_last; v_sql "SELECT json_extract(data, '$.mode') FROM studio_designs ORDER BY seq DESC LIMIT 1"
   ```

3. Render the final. Expect `design 3: 48x32`, `"pictures":1`, `"mask":false` and `final max`.

   ```sh
   v_press 'Render final at maximum detail'; v_design 3; v_last
   v_sql "SELECT json_extract(data, '$.mode'), json_extract(data, '$.generation.quality') FROM studio_designs ORDER BY seq DESC LIMIT 1"
   ```

4. Save it and filter. Expect `1` in the database and only `Show design 3` in the list.

   ```sh
   v_press 'Save design'; v_press 'Saved 1'; v_sql "SELECT json_extract(data, '$.starred') FROM studio_designs ORDER BY seq DESC LIMIT 1"
   v_page "return page.getByRole('button', { name: /^Show design/ }).evaluateAll(all => all.map(one => one.getAttribute('aria-label')))"
   ```

5. Delete the first design. Expect `200` for its picture, `200 Delete this design?`, then `404` and `2`.

   ```sh
   v_open; PICTURE=$(v_sql "SELECT json_extract(data, '$.key') FROM studio_designs WHERE room_seq = (SELECT seq FROM studio_rooms WHERE id = '$ROOM') ORDER BY seq LIMIT 1")
   v_api -o /dev/null "$URL/api/media?key=$PICTURE"
   v_delete 'Delete design 1'
   v_api -o /dev/null "$URL/api/media?key=$PICTURE"; v_count
   ```

## Gotchas

- `Generate edit` without a painted area or a text shows a message and sends nothing.
- The designs keep their numbers only until one is deleted.
