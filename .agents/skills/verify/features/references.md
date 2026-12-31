# References

The user adds furniture or inspiration, by picture or by product link. Selected references go to the provider with the room photo.

## Sub-features

- Adding a picture as a product.
- Including and excluding a reference.
- Importing from a link, which must never reach a private address.

## How to get to it (user POV)

Choose `Add` next to `References`. Choose `Link` or `Image`, then `Add reference`. A click on the small picture includes or excludes it.

## Driving it with playwright-cli and curl

Preconditions: Doctor passed and the helpers in [README.md](README.md) are defined.

1. Add a chair by picture. Expect `Exclude Chair` and `Chair product`.

   ```sh
   v_room; v_press Add
   v_page "await page.getByRole('button', { name: 'Image', exact: true }).click(); await page.locator('dialog input[type=file]').setInputFiles('$RUN/corner.png'); await page.getByRole('textbox', { name: /^Name/ }).fill('Chair'); await page.getByRole('button', { name: 'Add reference', exact: true }).click(); await page.locator('dialog').waitFor({ state: 'detached' }); return page.locator('.ref-toggle').getAttribute('aria-label')"
   v_sql "SELECT json_extract(value, '$.name'), json_extract(value, '$.kind') FROM studio_rooms, json_each(data, '$.assets') WHERE studio_rooms.id = '$ROOM' ORDER BY json_each.key DESC LIMIT 1"
   ```

2. Generate with it, then without it. Expect `"pictures":2`, then `"pictures":1`.

   ```sh
   v_brief BRIEF-chair; v_press 'Generate image'; v_design 1; v_last
   v_press 'Exclude Chair'; v_press 'Generate image'; v_design 2; v_last
   ```

3. Import from addresses that are not public. Expect `Use a public HTTPS product or image URL.` and `400` six times, and `2`: the room still holds only the photo and the chair.

   ```sh
   for target in http://shop.test/a.png https://127.0.0.1/a.png https://169.254.169.254/latest/meta-data 'https://[::ffff:10.0.0.1]/a.png' https://localhost/a.png https://user:pass@shop.test/a.png; do v_send POST import -H 'Content-Type: application/json' -d "{\"roomId\":\"$ROOM\",\"url\":\"$target\",\"name\":\"\"}"; done
   v_sql "SELECT json_array_length(data, '$.assets') FROM studio_rooms WHERE id = '$ROOM'"
   ```

4. Upload a file type that is not allowed. Expect `Upload a JPG, PNG or WebP smaller than 2.5 MB.` and `400`.

   ```sh
   v_send PATCH rooms -F roomId="$ROOM" -F kind=product -F "file=@$RUN/corner.png;type=image/svg+xml"
   ```

## Gotchas

- A successful import needs a public website, so it stays unverified here. So does a public name that points to a private address. `pnpm exec vitest run --project unit src/lib/product-import.test.ts` covers both with stand-ins.
