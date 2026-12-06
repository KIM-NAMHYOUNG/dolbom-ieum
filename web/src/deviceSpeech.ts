export async function playLocalKoreanSpeech(text: string, signal: AbortSignal, onPlaying?: () => void): Promise<void> {
  signal.throwIfAborted();
  const engine = window.speechSynthesis;
  if (!engine || typeof SpeechSynthesisUtterance === "undefined") {
    throw new Error("이 브라우저에서 질문을 읽을 수 없어요. 담당자에게 음성 읽기 서버 연결을 요청해 주세요.");
  }
  const findVoice = () => engine.getVoices().find(voice => voice.localService && /^ko(?:[-_]|$)/i.test(voice.lang));
  let voice = findVoice();
  if (!voice && !engine.getVoices().length) {
    // Chromium can initially return an empty list while loading the OS voices.
    await new Promise<void>(resolve => {
      function finish() {
        clearTimeout(timer);
        engine.removeEventListener("voiceschanged", changed);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      function changed() { if (findVoice()) finish(); }
      const timer = setTimeout(finish, 1200);
      engine.addEventListener("voiceschanged", changed);
      signal.addEventListener("abort", finish, { once: true });
    });
    signal.throwIfAborted();
    voice = findVoice();
  }
  if (!voice) throw new Error("기기에서 한국어 읽기 음성을 찾지 못했어요. 한국어 음성을 설치하거나 음성 읽기 서버를 연결해 주세요.");

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  await new Promise<void>((resolve, reject) => {
    function finish(error?: Error, cancel = false) {
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      utterance.onstart = utterance.onend = utterance.onerror = null;
      if (cancel) engine.cancel();
      if (error) reject(error);
      else resolve();
    }
    function aborted() { finish(new DOMException("Cancelled", "AbortError"), true); }
    function timeout() { finish(new Error("기기의 음성 읽기가 멈췄어요. 스피커 출력을 확인하고 다시 재생해 주세요."), true); }
    let timer = setTimeout(timeout, 6000);
    utterance.onstart = () => {
      clearTimeout(timer);
      timer = setTimeout(timeout, Math.max(15000, text.length * 650));
      onPlaying?.();
    };
    utterance.onend = () => finish();
    utterance.onerror = () => finish(new Error("기기에서 질문을 읽지 못했어요. 소리 출력을 확인한 뒤 다시 재생해 주세요."));
    signal.addEventListener("abort", aborted, { once: true });
    try { engine.speak(utterance); }
    catch { finish(new Error("기기의 음성 읽기를 시작하지 못했어요. 다시 재생해 주세요.")); }
  });
}
