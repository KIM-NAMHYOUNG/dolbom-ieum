export interface Transcript {
  text: string;
  provider: string;
  ms: number;
  needsReview: boolean;
}

export class NoSpeechError extends Error {}

export function parseTranscript(value: unknown): Transcript {
  if (
    typeof value !== "object" || value === null ||
    !("text" in value) || typeof value.text !== "string" ||
    !("provider" in value) || typeof value.provider !== "string" ||
    !("ms" in value) || typeof value.ms !== "number" ||
    !Number.isInteger(value.ms) || value.ms < 0 ||
    ("needs_review" in value && typeof value.needs_review !== "boolean")
  ) {
    throw new Error("서버의 음성 인식 응답을 읽을 수 없습니다. 다시 눌러 주세요.");
  }
  if (value.provider === "fake") {
    throw new Error("음성 인식 서버가 시험 모드예요. 담당자에게 실제 음성 인식 연결을 요청해 주세요.");
  }
  const text = value.text.trim();
  if (!text) throw new NoSpeechError("녹음에서 알아들을 수 있는 말씀이 없어요. 마이크를 확인하고 다시 말씀해 주세요.");
  return { text, provider: value.provider, ms: value.ms, needsReview: "needs_review" in value && value.needs_review === true };
}

export function canAutoSendTranscript(transcript: Transcript): boolean {
  return transcript.provider !== "fake" && !transcript.needsReview;
}
