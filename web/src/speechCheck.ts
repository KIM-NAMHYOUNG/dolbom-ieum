export interface SpeechPrompt { id: string; ask: string; emergency: boolean }
export interface SpeechScore { cer: number; caught: boolean }
export type SpeechResult = SpeechScore & { said: string; heard: string };
export type SpeechResults = Record<string, SpeechResult | undefined>;

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

export function summarize({ prompts, results }: { prompts: SpeechPrompt[]; results: SpeechResults }) {
  const answered = prompts.flatMap(prompt => {
    const result = results[prompt.id];
    return result ? [{ ...prompt, ...result }] : [];
  });
  const emergencies = answered.filter(({ emergency }) => emergency);
  const ordinary = answered.filter(({ emergency }) => !emergency);
  const count = (rows: SpeechResult[]) => `${rows.filter(({ caught }) => caught).length} / ${rows.length}`;
  return {
    answered, done: answered.length,
    cer: answered.length ? percent(answered.reduce((sum, { cer }) => sum + cer, 0) / answered.length) : "-",
    caught: emergencies.length ? count(emergencies) : "-",
    falseAlarms: ordinary.length ? count(ordinary) : "-",
  };
}

export function report({ prompts, results }: { prompts: SpeechPrompt[]; results: SpeechResults }): string {
  const { answered, done, cer, caught, falseAlarms } = summarize({ prompts, results });
  return [
    `말투 측정 ${done}/${prompts.length}개`, `글자 오류율 평균 ${cer}`, `응급 답을 알아챔 ${caught}`, `일상 답을 응급으로 의심 ${falseAlarms}`, "",
    ["질문", "실제 말", "들린 말", "오류율", "응급 의심"].join("\t"),
    ...answered.map(row => [row.ask, row.said, row.heard, percent(row.cer), row.caught ? "예" : "아니요"].map(cell => cell.replace(/\s+/g, " ")).join("\t")),
  ].join("\n");
}
