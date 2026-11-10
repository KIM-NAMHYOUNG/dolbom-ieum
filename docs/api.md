# M1 API 계약

서버(server/)와 웹 화면(web/)은 이 문서로만 만난다. 바꿀 때는 이 문서를 먼저 고친다.
모든 경로는 `/api/health`를 빼고 HTTP Basic 인증(비밀번호 `DEMO_PASSCODE`)을 거친다.
시각은 모두 시간대가 붙은 ISO 8601 문자열이다. 화면은 한국 시각으로 바꿔 보여준다.

## 데이터 모양

`server/app/domain/models.py`의 타입을 JSON으로 그대로 내보낸다.

```ts
type SessionState = "scheduled" | "in_progress" | "completed" | "escalated" | "no_answer";
type Severity = "urgent" | "warning" | "watch";
type Certainty = "confirmed" | "inferred" | "unconfirmed";
type Period = "today" | "since_last" | "earlier";
type Extraction = "not_started" | "pending" | "done" | "failed" | "skipped";

interface Turn { index: number; speaker: "ai" | "elder"; text: string; at: string | null }

interface Fact {
  session_id: string; domain: string; item: string;
  value: number | boolean | string | null;
  certainty: Certainty; period: Period;
  evidence_turn: number | null; evidence_quote: string | null;
}

interface Alert {
  id: string; client_id: string; session_id: string;
  severity: Severity; source: "emergency_rule" | "change_rule" | "no_answer";
  rule_id: string; evidence_quotes: string[];
  status: "new" | "acknowledged" | "resolved";
}

interface SessionView {
  id: string; client_id: string; state: SessionState;
  started_at: string | null; ended_at: string | null;
  turns: Turn[];
  awaiting_reply: boolean;        // 진행 중이면 true. 끝나면 false
  alerts: Alert[];
  facts: Fact[];                  // 세 가지 검사를 통과한 사실만
  rejected_facts: number;         // 검사에서 버린 사실 수
  extraction: Extraction;
  extraction_note: string | null; // 예: "LLM이 연결되지 않아 사실 추출을 건너뛰었어요."
}
```

`GET /api/domains`는 `data/domains.yaml`의 영역 목록을 `DomainSpec` 모양 그대로 준다.
화면은 여기서 영역 이름(`label`), 항목 이름(`items[].label`), 단위(`unit`), 척도 설명(`anchors`)을 읽는다.

`GET /api/clients`는 `SupportPlan` 목록을 준다. 대상자 정보는 `plan.client`에 있다.

## 경로

| 방법 | 경로 | 본문 | 응답 | 오류 |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | 없음 | `{ok, stt, tts, llm}` | 없음 |
| GET | `/api/domains` | 없음 | `DomainSpec[]` | 없음 |
| GET | `/api/clients` | 없음 | `SupportPlan[]` | 없음 |
| GET | `/api/clients/{client_id}/sessions` | 없음 | `SessionView[]` (최근 것이 먼저) | 404 대상자 없음 |
| POST | `/api/sessions` | `{client_id}` | `SessionView` (첫 AI 인사가 들어 있음) | 404 대상자 없음 |
| GET | `/api/sessions/{session_id}` | 없음 | `SessionView` | 404 |
| POST | `/api/sessions/{session_id}/reply` | `{text}` (1~500자) | `SessionView` | 404, 409 끝난 세션, 422 |
| POST | `/api/sessions/{session_id}/no-response` | 없음 | `SessionView` | 404, 409 끝난 세션 |
| GET | `/api/alerts?client_id=` | 없음 | `Alert[]` (최근 것이 먼저) | 없음 |

`reply`와 `no-response`의 응답에는 방금 생긴 AI 발화가 `turns` 끝에 붙어 있다.
세션이 끝나면 `awaiting_reply`가 false가 되고, 서버가 뒤에서 사실 추출을 시작한다.
화면은 `extraction`이 `pending`인 동안 2초마다 `GET /api/sessions/{id}`로 다시 읽는다.

## 대화 흐름 (v0.1)

1. 인사. AI가 인사하고 안부를 여쭤도 되는지 묻는다.
2. 영역별 확인. `data/domains.yaml`에 적힌 영역 순서대로 각 영역의 첫 질문을 한 번씩 묻는다.
3. 마무리. 더 하실 말씀이 있는지 묻는다.
4. 종료. 인사하고 `completed`로 닫는다.

어느 단계에서든 아래로 갈 수 있다.

- 응급 표현이 확실하면 고정 안내문을 말하고 `escalated`로 닫는다. 긴급(urgent) 알림이 생긴다.
- 응급 표현이 애매하면 확인 질문을 한다. 대답이 분명한 부정이면 하던 대화로 돌아가고, 아니면 안내문으로 넘어간다.
- 대답이 없으면(`no-response`) 한 번 다시 묻고, 두 번째에는 `no_answer`로 닫는다. 주의(watch) 알림이 생긴다.
