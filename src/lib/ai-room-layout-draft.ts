import type { AiRoomLayout } from "./ai-room-layout";

type LayoutDraft = {
  saved: AiRoomLayout;
  draft: AiRoomLayout;
  previous?: AiRoomLayout;
};

export function initialLayoutDraft(layout: AiRoomLayout): LayoutDraft {
  return { saved: layout, draft: layout };
}

// A completed drag and each editor command supply one immutable update.
// Replacing the layout (save, discard or reload) starts a new editing session.
export type LayoutDraftAction = AiRoomLayout | ((draft: AiRoomLayout) => AiRoomLayout) | "undo";

export function reduceLayoutDraft(state: LayoutDraft, action: LayoutDraftAction): LayoutDraft {
  if (action === "undo") {
    return state.previous ? { saved: state.saved, draft: state.previous } : state;
  }
  if (typeof action !== "function") return initialLayoutDraft(action);
  const draft = action(state.draft);
  return draft === state.draft ? state : { saved: state.saved, draft, previous: state.draft };
}
