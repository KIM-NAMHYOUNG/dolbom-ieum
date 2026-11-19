export interface Transcript {
  text: string;
  provider: string;
  ms: number;
  needsReview: boolean;
}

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
  return { text: value.text, provider: value.provider, ms: value.ms, needsReview: "needs_review" in value && value.needs_review === true };
}

export function canAutoSendTranscript(transcript: Transcript): boolean {
  return transcript.provider !== "fake" && !transcript.needsReview;
}
