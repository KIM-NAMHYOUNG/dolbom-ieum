from collections.abc import Callable
from datetime import datetime

from app.dialogue import machine
from app.dialogue.machine import Ended, ElderSaid, NoResponse, RaiseAlert, Say
from app.domain.models import Alert, Session, SessionState, Speaker, Turn
from app.domain.registry import Registry
from app.facts.checks import screen
from app.facts.extract import extract_facts
from app.io.llm import LLM, LLMError
from app.safety.emergency import Lexicon
from app.store import SessionRecord, Store

SessionView = dict[str, object]


class UnknownClient(Exception):
    pass


class UnknownSession(Exception):
    pass


class InvalidReply(Exception):
    pass


class CheckinService:
    def __init__(self, store: Store, registry: Registry, lexicon: Lexicon, phraser,
                 llm: LLM | None, extract_prompt: str, max_silences: int,
                 clock: Callable[[], datetime], new_id: Callable[[], str]):
        self.store = store
        self.registry = registry
        self.lexicon = lexicon
        self.phraser = phraser
        self.llm = llm
        self.extract_prompt = extract_prompt
        self.max_silences = max_silences
        self.clock = clock
        self.new_id = new_id

    def _record(self, session_id: str) -> SessionRecord:
        try:
            return self.store.sessions[session_id]
        except KeyError as exc:
            raise UnknownSession(session_id) from exc

    def _view(self, record: SessionRecord) -> SessionView:
        return {
            **record.session.model_dump(mode="json"),
            "awaiting_reply": record.session.state == SessionState.IN_PROGRESS,
            "alerts": [a.model_dump(mode="json") for a in record.alerts],
            "facts": [f.model_dump(mode="json") for f in record.facts],
            "rejected_facts": record.rejected_facts,
            "extraction": record.extraction,
            "extraction_note": record.extraction_note,
        }

    def _speak(self, turns: list[Turn], actions) -> list[tuple[Turn, str]]:
        spoken: list[tuple[Turn, str]] = []
        for action in actions:
            if isinstance(action, Say):
                phrased = self.phraser.phrase(action, [*turns, *(turn for turn, _ in spoken)])
                spoken.append((Turn(index=len(turns) + len(spoken), speaker=Speaker.AI,
                                    text=phrased.text, at=self.clock()), phrased.source))
        return spoken

    def _apply(self, record: SessionRecord, actions, spoken: list[tuple[Turn, str]]):
        for turn, source in spoken:
            record.session = record.session.model_copy(update={"turns": [*record.session.turns, turn]})
            record.phrasing_sources[turn.index] = source
        for action in actions:
            if isinstance(action, RaiseAlert):
                alert = Alert(
                    id=self.new_id(), client_id=record.session.client_id,
                    session_id=record.session.id, severity=action.severity, source=action.source,
                    rule_id=action.rule_id,
                    evidence_quotes=[action.evidence_quote] if action.evidence_quote else [],
                )
                record.alerts.append(alert)
                self.store.alerts.append(alert)
        if isinstance(record.dialogue.phase, Ended):
            record.session = record.session.model_copy(update={
                "state": record.dialogue.phase.outcome, "ended_at": self.clock(),
            })
            record.extraction = "pending"

    def _turn(self, record: SessionRecord, speaker: Speaker, text: str):
        turn = Turn(index=len(record.session.turns), speaker=speaker, text=text, at=self.clock())
        record.session = record.session.model_copy(update={"turns": [*record.session.turns, turn]})

    def start(self, client_id: str) -> SessionView:
        if client_id not in self.store.plans:
            raise UnknownClient(client_id)
        agenda = tuple(machine.AgendaItem(d.id, d.questions[0]) for d in self.registry.values())
        state, actions = machine.start(agenda)
        record = SessionRecord(Session(
            id=self.new_id(), client_id=client_id, state=SessionState.IN_PROGRESS,
            started_at=self.clock(),
        ), state, agenda)
        spoken = self._speak([], actions)
        with self.store.lock:
            self._apply(record, actions, spoken)
            self.store.sessions[record.session.id] = record
            return self._view(record)

    def reply(self, session_id: str, text: str) -> SessionView:
        text = text.strip()
        if not 1 <= len(text) <= 500:
            raise InvalidReply("Text must contain 1..500 characters after stripping")
        event = ElderSaid(text, self.lexicon.match(text), self.lexicon.is_negative(text))
        record = self._locked_record(session_id)
        with record.turn_lock:
            with self.store.lock:
                state, actions = machine.step(record.dialogue, event, record.agenda, self.max_silences)
                self._turn(record, Speaker.ELDER, text)
                record.dialogue = state
                turns = record.session.turns
            return self._finish(record, turns, actions)

    def no_response(self, session_id: str) -> SessionView:
        record = self._locked_record(session_id)
        with record.turn_lock:
            with self.store.lock:
                record.dialogue, actions = machine.step(
                    record.dialogue, NoResponse(), record.agenda, self.max_silences
                )
                turns = record.session.turns
            return self._finish(record, turns, actions)

    def _locked_record(self, session_id: str) -> SessionRecord:
        with self.store.lock:
            return self._record(session_id)

    def _finish(self, record: SessionRecord, turns: list[Turn], actions) -> SessionView:
        spoken = self._speak(turns, actions)
        with self.store.lock:
            self._apply(record, actions, spoken)
            return self._view(record)

    def view(self, session_id: str) -> SessionView:
        with self.store.lock:
            return self._view(self._record(session_id))

    def clients(self):
        with self.store.lock:
            return [plan.model_dump(mode="json") for plan in self.store.plans.values()]

    def sessions(self, client_id: str):
        with self.store.lock:
            if client_id not in self.store.plans:
                raise UnknownClient(client_id)
            return [self._view(r) for r in reversed(self.store.sessions.values())
                    if r.session.client_id == client_id]

    def alerts(self, client_id: str | None = None):
        with self.store.lock:
            return [a.model_dump(mode="json") for a in reversed(self.store.alerts)
                    if client_id is None or a.client_id == client_id]

    def run_extraction(self, session_id: str):
        with self.store.lock:
            record = self._record(session_id)
            if record.extraction != "pending" or record.extracting:
                return
            if self.llm is None:
                record.extraction = "skipped"
                record.extraction_note = "LLM이 연결되지 않아 사실 추출을 건너뛰었어요."
                return
            if not any(t.speaker == Speaker.ELDER for t in record.session.turns):
                record.extraction = "skipped"
                record.extraction_note = "어르신 발화가 없어 정리할 내용이 없어요."
                return
            record.extracting = True
            session = record.session
        try:
            result = extract_facts(self.llm, self.registry, session, self.extract_prompt)
            screened = screen(result.facts, session, self.registry)
        except LLMError:
            with self.store.lock:
                record.extraction = "failed"
                record.extraction_note = "사실 추출에 실패했어요."
                record.extracting = False
        else:
            with self.store.lock:
                record.facts = screened.kept
                record.rejected_facts = len(screened.rejected)
                record.extraction = "done"
                record.extracting = False
