# Limits and storage

Each user has a budget for pictures in any 24 hours. Rooms live in one SQLite file, and only the owner's own pages may change them.

## Sub-features

- The spending cap, checked before the provider is called.
- Rooms, designs and spending that survive a restart.
- Requests from another site, and pictures of another owner, are refused.
- Deleting a room with everything in it.

## How to get to it (user POV)

The cap shows as a message when the user chooses `Generate image`. `Delete room` is the bin at the top right.

## Driving it with playwright-cli and curl

Preconditions: Doctor passed and the helpers in [README.md](README.md) are defined.

1. Spend 12 dollars with one picture, then ask for another. The cap is 10. Expect `design 1: 48x32`, `saw: You have reached the image budget of $10.00`, the same number twice, and `1`.

   ```sh
   v_room; v_brief COSTLY; v_press 'Generate image'; v_design 1; v_calls
   v_press 'Generate image'; v_text 'You have reached the image budget of $10.00'; v_calls; v_count
   ```

2. Restart the server. Expect `doctor 0`, the brief `COSTLY`, `1`, and the budget message again.

   ```sh
   v_restart() { v_ready && CHECKED= && v_scan restart && while kill -0 "$APP" 2> /dev/null; do sleep 0.2; done && v_serve && v_doctor; }
   v_restart; echo "doctor $?"; v_open; v_page "return page.getByRole('textbox', { name: 'Brief', exact: true }).inputValue()"; v_count
   v_press 'Generate image'; v_text 'You have reached the image budget of $10.00'
   ```

3. Forget the spending. Expect `design 2: 48x32`: the budget was the only thing in the way.

   ```sh
   v_ready && v_sql 'DELETE FROM generation_usage'; v_brief BRIEF-after; v_press 'Generate image'; v_design 2
   ```

4. Act as another site, and ask for another owner's picture. Expect `Cross-site requests are not allowed.` and `403`, `Origin not allowed. 403`, and `Not found 404` although that picture is stored. The room is still there: `1`.

   ```sh
   v_other() { v_api -X DELETE -H 'Origin: https://evil.test' -H 'Content-Type: application/json' -d "{\"roomId\":\"$ROOM\"}" "$@" "$URL/api/rooms"; }
   v_other; v_other -H 'Sec-Fetch-Site: same-origin'
   v_ready && v_sql "INSERT OR REPLACE INTO objects VALUES ('users/someone-else/a.png', x'00', 'image/png')"; v_api "$URL/api/media?key=users/someone-else/a.png"
   v_sql "SELECT count(*) FROM studio_rooms WHERE id = '$ROOM'"
   ```

5. Delete the room. Expect a number above `0`, `200 Delete “Bedroom”?` (a number may follow the name), then `0 0`: no room and no stored picture is left.

   ```sh
   v_sql "SELECT count(*) FROM objects WHERE key LIKE '%$ROOM%'"
   v_delete 'Delete room'
   v_sql "SELECT (SELECT count(*) FROM studio_rooms WHERE id = '$ROOM'), (SELECT count(*) FROM objects WHERE key LIKE '%$ROOM%')"
   ```

## Gotchas

- The budget belongs to the user, not to the room. Do step 3 before you drive another feature.
- `dev:local` and this run have one user and no sign-in. `pnpm run test:smoke` checks the sign-in wall of the production build.
