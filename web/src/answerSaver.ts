export interface AnswerState { draft: string; saved: string; saving: boolean; failure: unknown }

const PAUSE_MS = 2_000;

/** Saves one answer after a pause in typing. Saves run one at a time, so an older text cannot replace a newer one. */
export function answerSaver({ saved, send, onChange }: {
  saved: string; send: (text: string) => Promise<void>; onChange: (state: AnswerState) => void;
}) {
  let state: AnswerState = { draft: saved, saved, saving: false, failure: null };
  // The last request sent. A failed one has no text, because the server may or may not have kept it.
  let newest: { text: string | null; done: Promise<boolean> } = { text: saved, done: Promise.resolve(true) };
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update(change: Partial<AnswerState>) {
    state = { ...state, ...change };
    onChange(state);
  }
  function push(): Promise<boolean> {
    clearTimeout(timer);
    const text = state.draft.trim();
    if (text === newest.text) return newest.done;
    update({ saving: true, failure: null });
    const request: typeof newest = {
      text,
      done: send(text).then(() => {
        if (request === newest) update({ saved: text, saving: false });
        return true;
      }, failure => {
        request.text = null;
        if (request === newest) update({ failure, saving: false });
        return false;
      }),
    };
    newest = request;
    return request.done;
  }
  async function save(): Promise<boolean> {
    let last;
    do {
      last = newest;
      await last.done;
    } while (last !== newest);
    return push();
  }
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
      void push();
    },
  };
}
