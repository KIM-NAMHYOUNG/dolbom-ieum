export interface AnswerState { draft: string; saved: string; saving: boolean; failure: unknown }

const PAUSE_MS = 2_000;

/** Saves one answer after a pause in typing. Saves run one at a time, so an older text cannot replace a newer one. */
export function answerSaver({ saved, send, onChange }: {
  saved: string; send: (text: string) => Promise<void>; onChange: (state: AnswerState) => void;
}) {
  let state: AnswerState = { draft: saved, saved, saving: false, failure: null };
  let sending: string | null = null;
  let queue = Promise.resolve(true);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update(change: Partial<AnswerState>) {
    state = { ...state, ...change };
    onChange(state);
  }
  async function push(): Promise<boolean> {
    clearTimeout(timer);
    const text = state.draft.trim();
    if (text === state.saved) return true;
    sending = text;
    update({ saving: true, failure: null });
    try {
      await send(text);
      update({ saved: text });
      return true;
    } catch (failure) {
      update({ failure });
      return false;
    } finally {
      sending = null;
      update({ saving: false });
    }
  }
  const save = () => queue = queue.then(push);
  return {
    type(draft: string) {
      update({ draft });
      clearTimeout(timer);
      timer = setTimeout(save, PAUSE_MS);
    },
    /** Resolves to whether the latest text is on the server. */
    save,
    /** Sends unsent text without waiting for an earlier save, because the page may be closing. */
    flush() {
      if (state.draft.trim() !== (sending ?? state.saved)) void push();
    },
  };
}
