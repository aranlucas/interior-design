# Design from a photo

The user makes a room, adds a photo of it, describes the change and gets a new picture of the room.

## Sub-features

- Room types, photo upload, a brief that saves itself.
- A generated design made from the photo and the brief.
- A provider failure that keeps the brief and can be tried again.
- Freestyle, which needs no photo.

## How to get to it (user POV)

Open `/rooms`, choose a room type, drop a photo, write in `Brief` and choose `Generate image`. The design appears under `Designs`.

## Driving it with playwright-cli

Preconditions: Doctor passed and the helpers in [README.md](README.md) are defined.

1. Make a kitchen in the browser. Expect `Kitchen` and the same name in the database.

   ```sh
   v_page "await page.goto('$URL/rooms'); await page.locator('.room-type:enabled, .panel').first().waitFor(); if (await page.locator('.room-type').count() === 0) await page.getByRole('button', { name: 'New room', exact: true }).click(); await page.getByRole('button', { name: 'Kitchen', exact: true }).click(); await page.waitForURL('**/rooms/*-*'); return await page.getByRole('combobox', { name: 'Room', exact: true }).locator('option:checked').innerText()"
   ROOM=$(v_page "return page.url().split('/').pop()" | jq -r .); v_sql "SELECT name FROM studio_rooms WHERE id = '$ROOM'"
   ```

2. Add the photo and generate. Expect `design 1: 48x32`, a line with `"url":"/v1/images/edits","status":200,"pictures":1` and `BRIEF-moss`, and `1`. Open the screenshot: the stage is green.

   ```sh
   v_brief BRIEF-moss
   v_page "await page.locator('.strips input[type=file]').setInputFiles('$RUN/corner.png'); await page.getByRole('button', { name: 'Show corner', exact: true }).waitFor(); return 'photo added'"
   v_press 'Generate image'; v_design 1; v_last; v_count; v_pw screenshot --filename=design.png > /dev/null
   ```

3. Let the provider refuse. Expect the text about no API credits, `"status":429`, and still `1`.

   ```sh
   v_brief NOCREDIT; v_press 'Generate image'; v_text 'has no API credits available'; v_last; v_count
   ```

4. Correct the brief and try again. Expect `design 2: 48x32`, `BRIEF-oak` and `2`. After a reload the brief is still `BRIEF-oak` and both designs are listed.

   ```sh
   v_brief BRIEF-oak; v_press 'Try again'; v_design 2; v_last; v_count
   v_open; v_page "return [await page.getByRole('textbox', { name: 'Brief', exact: true }).inputValue(), await page.getByRole('button', { name: /^Show design/ }).count()]"
   ```

5. Generate without a photo. Expect `"url":"/v1/images/generations"`, `"pictures":0` and `3`.

   ```sh
   v_press Freestyle; v_brief BRIEF-sauna; v_press 'Generate freestyle'; v_design 3; v_last; v_count
   ```

## Gotchas

- The browser makes the photo smaller and turns it into JPEG before the upload.
- An empty studio shows the room types at once. Otherwise they are behind `New room`.
