import type { AiRoomLayout } from "./ai-room-layout";

type LayoutDraft = {
  saved: AiRoomLayout;
  draft: AiRoomLayout;
  previous?: AiRoomLayout;
  submitted?: AiRoomLayout;
};

export function initialLayoutDraft(layout: AiRoomLayout): LayoutDraft {
  return { saved: layout, draft: layout };
}

// A completed drag and each editor command supply one immutable update.
export type LayoutDraftAction =
  | AiRoomLayout
  | ((draft: AiRoomLayout) => AiRoomLayout)
  | "undo"
  | "saving"
  | "failed";

export function reduceLayoutDraft(state: LayoutDraft, action: LayoutDraftAction): LayoutDraft {
  if (action === "saving") return { ...state, submitted: state.draft };
  if (action === "failed") return { ...state, submitted: undefined };
  if (action === "undo") {
    return state.previous ? { saved: state.saved, draft: state.previous } : state;
  }
  if (typeof action !== "function") {
    // The cache publishes a new layout object when the save reaches the server.
    // Edits made since submission still belong to the next save.
    if (action !== state.saved && state.submitted && state.draft !== state.submitted) {
      return {
        saved: action,
        draft: state.draft,
        previous: state.previous === state.submitted ? action : state.previous,
      };
    }
    return initialLayoutDraft(action);
  }
  const draft = action(state.draft);
  return draft === state.draft ? state : { ...state, draft, previous: state.draft };
}
