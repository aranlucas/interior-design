import { expect, it } from "vitest";
import { initialLayoutDraft, reduceLayoutDraft } from "./ai-room-layout-draft";
import { exampleAiRoomLayout } from "./ai-room-layout.fixture";

it("undoes only the last furniture move and keeps earlier unsaved edits", () => {
  const layout = exampleAiRoomLayout();
  const moved = reduceLayoutDraft(initialLayoutDraft(layout), (draft) => ({
    ...draft,
    fixtures: [{ ...draft.fixtures[0], x: 1 }],
  }));
  const movedAgain = reduceLayoutDraft(moved, (draft) => ({
    ...draft,
    fixtures: [{ ...draft.fixtures[0], z: 4 }],
  }));

  const undone = reduceLayoutDraft(movedAgain, "undo");
  expect(undone.draft.fixtures[0]).toMatchObject({ x: 1, z: 3 });
  expect(undone.draft).not.toBe(layout);
  expect(reduceLayoutDraft(undone, "undo").draft).toBe(undone.draft);
});

it("returns to a clean draft after undoing the only edit and clears undo on replacement", () => {
  const layout = exampleAiRoomLayout();
  const edited = reduceLayoutDraft(initialLayoutDraft(layout), (draft) => ({
    ...draft,
    fixtures: [],
  }));
  expect(reduceLayoutDraft(edited, "undo").draft).toBe(layout);

  const saved = structuredClone(edited.draft);
  const replaced = reduceLayoutDraft(edited, saved);
  expect(reduceLayoutDraft(replaced, "undo").draft).toBe(saved);
});

it("keeps undo through a no-op and never revives discarded edits", () => {
  const layout = exampleAiRoomLayout();
  const moved = reduceLayoutDraft(initialLayoutDraft(layout), (draft) => ({
    ...draft,
    fixtures: [{ ...draft.fixtures[0], x: 1 }],
  }));
  const removed = reduceLayoutDraft(moved, (draft) => ({ ...draft, fixtures: [] }));
  const unchanged = reduceLayoutDraft(removed, (draft) => draft);
  expect(reduceLayoutDraft(unchanged, "undo").draft).toBe(moved.draft);

  const discarded = reduceLayoutDraft(unchanged, layout);
  expect(reduceLayoutDraft(discarded, "undo").draft).toBe(layout);
});

function savingLayout() {
  const edited = reduceLayoutDraft(initialLayoutDraft(exampleAiRoomLayout()), (draft) => ({
    ...draft,
    fixtures: [{ ...draft.fixtures[0], x: 1 }],
  }));
  return reduceLayoutDraft(edited, "saving");
}

it("keeps a move made during save and undoes it to the server's clean layout", () => {
  const saving = savingLayout();
  const moved = reduceLayoutDraft(saving, (draft) => ({
    ...draft,
    fixtures: [{ ...draft.fixtures[0], z: 4 }],
  }));
  const response = structuredClone(saving.draft);
  const received = reduceLayoutDraft(moved, response);

  expect(received.saved).toBe(response);
  expect(received.draft).toBe(moved.draft);
  expect(reduceLayoutDraft(received, "undo").draft).toBe(response);
});

it("keeps the latest undo step across a late response and clears it on the next save", () => {
  const saving = savingLayout();
  const removed = reduceLayoutDraft(saving, (draft) => ({ ...draft, fixtures: [] }));
  const scaled = reduceLayoutDraft(removed, (draft) => ({ ...draft, ceilingHeight: 3 }));
  const received = reduceLayoutDraft(scaled, structuredClone(saving.draft));
  expect(reduceLayoutDraft(received, "undo").draft).toBe(removed.draft);

  const response = structuredClone(scaled.draft);
  const saved = reduceLayoutDraft(reduceLayoutDraft(received, "saving"), response);
  expect(saved).toEqual(initialLayoutDraft(response));
  expect(saved.draft).toBe(response);
});

it("retains edits after a failed save and lets discard restore the original layout", () => {
  const saving = savingLayout();
  const removed = reduceLayoutDraft(saving, (draft) => ({ ...draft, fixtures: [] }));
  const failed = reduceLayoutDraft(removed, "failed");
  expect(failed.submitted).toBeUndefined();
  expect(failed.draft).toBe(removed.draft);
  expect(reduceLayoutDraft(failed, "undo").draft).toBe(saving.draft);
  expect(reduceLayoutDraft(failed, saving.saved)).toEqual(initialLayoutDraft(saving.saved));
});
