from collections.abc import Callable
from datetime import datetime, timedelta
from hashlib import sha256
import logging

from app.dialogue import machine
from app.dialogue.listening import Listener
from app.dialogue.machine import (
    AgendaItem, Checking, Confirming, DialogueEnded, DialogueState, Ended, ElderSaid, EndRequested, Greeting, Heard,
    NoResponse, RaiseAlert, Reading, Say, SayKind,
)
from app.domain.answers import conversation_intent, is_unclear_count_answer
from app.dialogue.planner import plan_agenda
from app.dialogue.phrasing import TemplatePhraser
from app.dialogue.preparation import PreparationConflict, ReplyPreparations
from app.dialogue.natural_fastpath import GREETING_ECHO, anticipated_acknowledgments
from app.domain.changes import KOREA_TIME, evaluate_changes
from app.domain.models import (
    Alert, AlertSource, AlertStatus, CallAlert, Session, SessionState, Speaker, Turn, UpcomingCheckin, Weekday,
)
from app.domain.registry import Registry
from app.domain.welfare import WelfareCatalog, WelfareOffer, WelfareTip, offer_in
from app.facts.checks import screen
from app.facts.extract import extract_facts
from app.io.llm import LLM
from app.questionnaire import QuestionBank
from app.safety.emergency import EmergencyHit, Lexicon
from app.store import SessionRecord, Store

SessionView = dict[str, object]
logger = logging.getLogger(__name__)


class UnknownClient(Exception):
    pass


class UnknownSession(Exception):
    pass


class InvalidReply(Exception):
    pass


class UnknownAlert(Exception):
    pass


class InvalidAlertTransition(Exception):
    pass


class InvalidExtractionRetry(Exception):
    pass


def transition_alert[A: (Alert, CallAlert)](alert: A, status: AlertStatus) -> A:
    if alert.status == status:
        return alert
    following = {
        AlertStatus.NEW: AlertStatus.ACKNOWLEDGED,
        AlertStatus.ACKNOWLEDGED: AlertStatus.RESOLVED,
    }
    if following.get(alert.status) != status:
        raise InvalidAlertTransition(alert.id)
    return alert.model_copy(update={"status": status})


class CheckinService:
    def __init__(self, store: Store, registry: Registry, lexicon: Lexicon, phraser,
                 llm: LLM | None, extract_prompt: str, max_silences: int,
                 clock: Callable[[], datetime], new_id: Callable[[], str], *,
                 prepared_wait_s: float = 30,
                 on_prepared: Callable[[str, tuple[tuple[str, str], ...]], None] | None = None,
                 question_bank: QuestionBank | None = None,
                 on_prompt: Callable[[tuple[str, ...]], None] | None = None,
                 ai_screen: Callable[[str], EmergencyHit | None] | None = None,
                 listener: Listener | None = None,
                 welfare: WelfareCatalog | None = None):
        self.store = store
        self.registry = registry
        self.lexicon = lexicon
        self.phraser = phraser
        self.llm = llm
        self.extract_prompt = extract_prompt
        self.max_silences = max_silences
        self.clock = clock
        self.new_id = new_id
        self.preparations = ReplyPreparations()
        self.prepared_wait_s = prepared_wait_s
        self.on_prepared = on_prepared
        self.question_bank = question_bank
        self.on_prompt = on_prompt
        self.ai_screen = ai_screen
        self.listener = listener
        self.welfare = welfare

    def _record(self, session_id: str) -> SessionRecord:
        try:
            return self.store.sessions[session_id]
        except KeyError as exc:
            raise UnknownSession(session_id) from exc

    def _view(self, record: SessionRecord) -> SessionView:
        return {
            **record.session.model_dump(mode="json"),
            "awaiting_reply": record.session.state == SessionState.IN_PROGRESS,
            "alerts": [self.store.alerts[alert_id].model_dump(mode="json")
                       for alert_id in record.alert_ids],
            "facts": [f.model_dump(mode="json") for f in record.facts],
            "rejected_facts": record.rejected_facts,
            "extraction": record.extraction,
            "extraction_note": record.extraction_note,
            **({"interview_review_status": record.interview_review.status} if record.interview_review else {}),
            "asked_questions": [{"turn_index": index, "id": item.question_id,
                "version": item.questionnaire_version, "text": item.question, "source_ids": list(item.source_ids)}
                for index,item in record.asked_items.items() if item.question_id is not None],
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
        says = [action for action in actions if isinstance(action, Say)]
        for (turn, source), action in zip(spoken, says):
            record.session = record.session.model_copy(update={"turns": [*record.session.turns, turn]})
            record.phrasing_sources[turn.index] = source
            if action.domain is not None and action.question is not None and action.item is not None and (
                action.kind in (SayKind.QUESTION, SayKind.CLARIFY, SayKind.REPROMPT, SayKind.REPEAT, SayKind.WAIT)
            ):
                reference = self.question_bank.by_text(action.question) if self.question_bank else None
                record.asked_items[turn.index] = AgendaItem(
                    action.domain, action.question, action.item, action.reason, action.period,
                    reference.id if reference else None, self.question_bank.version if reference else None,
                    tuple(ref.source_id for ref in reference.refs) if reference else (),
                )
        for action in actions:
            if isinstance(action, RaiseAlert):
                alert = Alert(
                    id=self.new_id(), client_id=record.session.client_id,
                    session_id=record.session.id, severity=action.severity, source=action.source,
                    rule_id=action.rule_id,
                    evidence_quotes=[action.evidence_quote] if action.evidence_quote else [],
                )
                self._add_alert(record, alert)
        if isinstance(record.dialogue.phase, Ended):
            record.session = record.session.model_copy(update={
                "state": record.dialogue.phase.outcome, "ended_at": self.clock(),
            })
            record.extraction = "pending"

    def _add_alert(self, record: SessionRecord, alert: Alert):
        self.store.alerts[alert.id] = alert
        record.alert_ids.append(alert.id)

    def _completed(self, client_id: str) -> list[SessionRecord]:
        # A fall or skipped meal reported before stopping early still counts toward change rules.
        # An interview goes on after an emergency, so its other answers count too.
        return sorted(
            (r for r in self.store.sessions.values()
             if r.session.client_id == client_id and r.session.ended_at is not None
             and (r.session.state in (SessionState.COMPLETED, SessionState.STOPPED)
                  or (r.session.interviewer and r.session.state == SessionState.ESCALATED))),
            key=lambda r: r.session.ended_at,
        )

    def _turn(self, record: SessionRecord, speaker: Speaker, text: str):
        turn = Turn(index=len(record.session.turns), speaker=speaker, text=text, at=self.clock())
        record.session = record.session.model_copy(update={"turns": [*record.session.turns, turn]})

    def welfare_offers(self, client_id: str | None = None) -> list[WelfareOffer]:
        """Tips told so far, oldest first. The caller must hold Store.lock."""
        if self.welfare is None:
            return []
        offers = [offer_in(record, self.welfare) for record in self.store.sessions.values()
                  if client_id in (None, record.session.client_id)]
        return sorted((offer for offer in offers if offer and offer.offered_at), key=lambda offer: offer.offered_at)

    def welfare_today(self, client_id: str) -> tuple[WelfareTip | None, bool]:
        """The client's tip for today and whether it was already told. The caller must hold Store.lock."""
        if self.welfare is None:
            return None, False
        today = self.clock().astimezone(KOREA_TIME).date()
        told = [(offer.offered_at.astimezone(KOREA_TIME).date(), offer.tip_id)
                for offer in self.welfare_offers(client_id)]
        return self.welfare.for_day(self.store.plans[client_id], today, told), any(day == today for day, _ in told)

    def plan_agenda(self, client_id: str) -> tuple[AgendaItem, ...]:
        if client_id not in self.store.plans:
            raise UnknownClient(client_id)
        with self.store.lock:
            tip, told = self.welfare_today(client_id)
            completed = self._completed(client_id)
            previous_facts = tuple(
                fact for visit in completed if visit.extraction == "done"
                for fact in sorted(visit.facts, key=lambda fact: fact.evidence_turn if fact.evidence_turn is not None else -1)
            )
        agenda = plan_agenda(self.registry, self.store.plans[client_id], previous_facts)
        if self.question_bank and any(self.question_bank.by_text(item.question) is None for item in agenda):
            raise InvalidReply("출처가 연결되지 않은 안부 질문이 있어요.")
        if tip is None or told:
            return agenda
        return (*agenda, AgendaItem(None, tip.spoken, reason="welfare", welfare_id=tip.id))

    def start(self, client_id: str) -> SessionView:
        agenda = self.plan_agenda(client_id)
        state, actions = machine.start(agenda)
        record = SessionRecord(Session(
            id=self.new_id(), client_id=client_id, state=SessionState.IN_PROGRESS,
            started_at=self.clock(),
        ), state, agenda)
        spoken = self._speak([], actions)
        with self.store.lock:
            with self.store.transaction(record.session.id):
                self._apply(record, actions, spoken)
                self.store.sessions[record.session.id] = record
            self._warm_expected(record)
            return self._view(record)

    def _warm_expected(self, record: SessionRecord):
        if self.on_prompt is None or not isinstance(record.dialogue.phase, (machine.Greeting, Checking)):
            return
        current = machine.entry(record.dialogue.phase, record.agenda)
        following = machine.entry(machine.advance(record.dialogue.phase, record.agenda), record.agenda)
        if following.question is None:
            return
        current_text = current.question or record.session.turns[-1].text
        if self.listener is None and isinstance(self.phraser, TemplatePhraser):
            candidates = (following.question,)
        else:
            candidates = tuple(f'{ack} {following.question}'
                               for ack in anticipated_acknowledgments(current_text, self.registry))
        if candidates:
            try:
                self.on_prompt(candidates)
            except Exception:
                pass

    def _hear(self, dialogue: DialogueState, agenda: list[AgendaItem], turns: list[Turn],
              text: str) -> tuple[EmergencyHit | None, Reading]:
        hit = self.lexicon.match(text)
        # Any hit on a confirm answer ends the call, and only the rules may do that.
        if hit or isinstance(dialogue.phase, (Confirming, Ended)):
            return hit, Reading()
        # Both requests run at once, and a suspected emergency does not wait for the reading.
        question = machine.entry(dialogue.phase, agenda).question
        reading = self.listener.start(question, turns, text) if self.listener else Reading
        hit = self.ai_screen(text) if self.ai_screen else None
        if hit or self.listener is None:
            return hit, Reading()
        heard = reading()
        if isinstance(dialogue.phase, Greeting) and heard.heard in (Heard.ANSWER, Heard.OFF_TOPIC):
            heard = Reading(Heard.ANSWER, GREETING_ECHO)
        return None, heard

    def _reply_actions(self, dialogue: DialogueState, agenda: list[AgendaItem], text: str, hit: EmergencyHit | None,
                       reading: Reading):
        unclear = False
        if isinstance(dialogue.phase, Checking):
            item = agenda[dialogue.phase.cursor]
            specification = next((entry for entry in self.registry[item.domain].items
                                  if entry.key == item.item), None) if item.domain else None
            unclear = bool(specification and specification.kind == "count" and "몇" in item.question
                           and is_unclear_count_answer(text))
        event = ElderSaid(text, hit, self.lexicon.is_negative(text), unclear, conversation_intent(text), reading)
        return machine.step(dialogue, event, agenda, self.max_silences)

    @staticmethod
    def _reply_fingerprint(record: SessionRecord) -> str:
        content = record.session.model_dump_json() + repr(record.dialogue) + repr(record.agenda)
        return sha256(content.encode("utf-8")).hexdigest()

    def prepare_reply(self, session_id: str, text: str, expected_turn: int, prepared_id: str):
        text = text.strip()
        if not 1 <= len(text) <= 500:
            raise InvalidReply("Text must contain 1..500 characters after stripping")
        record = self._locked_record(session_id)
        with record.turn_lock:
            with self.store.lock:
                if not record.session.turns or record.session.turns[-1].index != expected_turn:
                    raise PreparationConflict("질문이 바뀌었어요.")
                dialogue, agenda = record.dialogue, record.agenda
                if isinstance(dialogue.phase, Ended):
                    raise DialogueEnded()
                job, owner = self.preparations.reserve(
                    prepared_id, session_id, self._reply_fingerprint(record), text,
                )
                turns = [*record.session.turns, Turn(index=len(record.session.turns),
                          speaker=Speaker.ELDER, text=text, at=self.clock())]
        if owner:
            spoken = None
            try:
                _, job.actions = self._reply_actions(dialogue, agenda, text,
                                                     *self._hear(dialogue, agenda, turns[:-1], text))
                spoken = tuple((turn.text, source) for turn, source in self._speak(turns, job.actions))
                if self.on_prepared is not None and self.preparations.matching(
                    job.id, session_id, job.fingerprint, text,
                ) is job:
                    try:
                        self.on_prepared(job.id, spoken)
                    except Exception:
                        pass  # Optional audio warming cannot fail a valid reply.
            finally:
                self.preparations.complete(job, spoken)
        else:
            job.finished.wait(self.prepared_wait_s)
        return {"prepared_id": job.id, "ready": job.finished.is_set() and job.spoken is not None}

    def cancel_preparation(self, session_id: str, prepared_id: str):
        self._locked_record(session_id)
        self.preparations.cancel(prepared_id, session_id)

    def reply(self, session_id: str, text: str, prepared_id: str | None = None) -> SessionView:
        text = text.strip()
        if not 1 <= len(text) <= 500:
            raise InvalidReply("Text must contain 1..500 characters after stripping")
        record = self._locked_record(session_id)
        with record.turn_lock:
            hit, reading = self._hear(record.dialogue, record.agenda, record.session.turns, text)
            with self.store.lock:
                prepared = self.preparations.matching(
                    prepared_id, session_id, self._reply_fingerprint(record), text,
                )
                state, actions = self._reply_actions(record.dialogue, record.agenda, text, hit, reading)
                checkpoint = self.store.checkpoint(session_id)
                self._turn(record, Speaker.ELDER, text)
                record.dialogue = state
                turns = record.session.turns
            return self._finish(record, turns, actions, checkpoint, prepared=prepared)

    def end(self, session_id: str) -> SessionView:
        record = self._locked_record(session_id)
        with record.turn_lock:
            with self.store.lock:
                if isinstance(record.dialogue.phase, Ended):
                    return self._view(record)
                checkpoint = self.store.checkpoint(session_id)
                record.dialogue, actions = machine.step(
                    record.dialogue, EndRequested(), record.agenda, self.max_silences,
                )
                turns = record.session.turns
            return self._finish(record, turns, actions, checkpoint)

    def no_response(self, session_id: str) -> SessionView:
        record = self._locked_record(session_id)
        with record.turn_lock:
            with self.store.lock:
                checkpoint = self.store.checkpoint(session_id)
                record.dialogue, actions = machine.step(
                    record.dialogue, NoResponse(), record.agenda, self.max_silences
                )
                turns = record.session.turns
            return self._finish(record, turns, actions, checkpoint)

    def _locked_record(self, session_id: str) -> SessionRecord:
        with self.store.lock:
            return self._record(session_id)

    def _finish(self, record: SessionRecord, turns: list[Turn], actions, checkpoint, *, prepared=None) -> SessionView:
        try:
            if prepared is not None:
                prepared.finished.wait(self.prepared_wait_s)
            used = (prepared is not None and prepared.finished.is_set() and prepared.spoken is not None
                    and prepared.actions == actions
                    and self.preparations.matching(prepared.id, record.session.id,
                                                  prepared.fingerprint, prepared.text) is prepared)
            spoken = ([(Turn(index=len(turns) + index, speaker=Speaker.AI, text=text, at=self.clock()), source)
                       for index, (text, source) in enumerate(prepared.spoken)] if used else self._speak(turns, actions))
            with self.store.lock:
                self._apply(record, actions, spoken)
                self.store.persist(record.session.id)
                view = self._view(record)
                if used:
                    view["speech_token"] = prepared.id
                self.preparations.discard_session(record.session.id)
                self._warm_expected(record)
                return view
        except BaseException:
            with self.store.lock:
                self.store.restore(checkpoint)
            raise

    def view(self, session_id: str) -> SessionView:
        with self.store.lock:
            return self._view(self._record(session_id))

    def clients(self):
        with self.store.lock:
            return [plan.model_dump(mode="json") for plan in self.store.plans.values()]

    def upcoming_checkins(self) -> list[UpcomingCheckin]:
        today = self.clock().astimezone(KOREA_TIME).date()
        weekdays = {day: index for index, day in enumerate(Weekday)}
        with self.store.lock:
            attempted_today = {
                record.session.client_id for record in self.store.sessions.values()
                if record.session.ended_at is not None
                and record.session.ended_at.astimezone(KOREA_TIME).date() == today
            }
            upcoming = []
            for plan in self.store.plans.values():
                if not plan.checkin_weekdays:
                    continue
                first = today + timedelta(days=1) if plan.client.id in attempted_today else today
                interval = min((weekdays[day] - first.weekday()) % 7 for day in plan.checkin_weekdays)
                upcoming.append(UpcomingCheckin(
                    client_id=plan.client.id, alias=plan.client.alias,
                    scheduled_for=first + timedelta(days=interval),
                ))
        return sorted(upcoming, key=lambda checkin: (checkin.scheduled_for, checkin.alias, checkin.client_id))

    def sessions(self, client_id: str):
        with self.store.lock:
            if client_id not in self.store.plans:
                raise UnknownClient(client_id)
            return [self._view(r) for r in reversed(self.store.sessions.values())
                    if r.session.client_id == client_id]

    def alerts(self, client_id: str | None = None):
        with self.store.lock:
            return [a.model_dump(mode="json") for a in reversed(self.store.alerts.values())
                    if client_id is None or a.client_id == client_id]

    def update_alert(self, alert_id: str, status: AlertStatus):
        with self.store.lock:
            alert = self.store.alerts.get(alert_id)
            if alert is None:
                raise UnknownAlert(alert_id)
            record = self._record(alert.session_id)
        # A status update must not checkpoint the elder half of an unfinished turn.
        with record.turn_lock:
            with self.store.lock:
                alert = self.store.alerts.get(alert_id)
                if alert is None:
                    raise UnknownAlert(alert_id)
                updated = transition_alert(alert, status)
                if updated is not alert:
                    with self.store.transaction(alert.session_id):
                        self.store.alerts[alert_id] = updated
                return updated

    def retry_extraction(self, session_id: str) -> SessionView:
        with self.store.lock:
            record = self._record(session_id)
            if record.extraction == "done":
                return self._view(record)
            if record.session.ended_at is None or record.session.state == SessionState.IN_PROGRESS:
                raise InvalidExtractionRetry("안부가 끝난 뒤 다시 정리할 수 있어요.")
            if self.llm is None or record.extraction == "skipped":
                raise InvalidExtractionRetry("이 안부는 다시 정리할 수 없어요. LLM 연결과 발화를 확인해 주세요.")
            if record.extraction not in ("failed", "pending"):
                raise InvalidExtractionRetry("다시 정리할 안부를 찾을 수 없어요.")
            if not record.extracting:
                with self.store.transaction(session_id):
                    record.extraction = "pending"
                    record.extraction_note = None
            return self._view(record)

    def _check_changes(self, client_id: str):
        history = []
        for record in self._completed(client_id):
            # Commit alerts in observation order even if background extractions finish out of order.
            if record.extraction == "pending":
                break
            # A retried earlier extraction may change later streaks. Replay all available
            # observations, keeping reviewed IDs/statuses only for still-valid matches.
            previous = {
                self.store.alerts[alert_id].rule_id: self.store.alerts[alert_id]
                for alert_id in record.alert_ids
                if self.store.alerts[alert_id].source == AlertSource.CHANGE_RULE
            }
            record.alert_ids = [alert_id for alert_id in record.alert_ids
                                if self.store.alerts[alert_id].source != AlertSource.CHANGE_RULE]
            matches = evaluate_changes(self.registry, record.session, record.facts, history) \
                if record.extraction == "done" else ()
            kept = set()
            for match in matches:
                quotes = [fact.evidence_quote for fact in match.evidence if fact.evidence_quote]
                existing = previous.get(match.rule_id)
                alert = existing.model_copy(update={"severity": match.severity, "evidence_quotes": quotes}) \
                    if existing else Alert(
                        id=self.new_id(), client_id=client_id, session_id=record.session.id,
                        severity=match.severity, source=AlertSource.CHANGE_RULE,
                        rule_id=match.rule_id, evidence_quotes=quotes,
                    )
                self._add_alert(record, alert)
                kept.add(match.rule_id)
            for rule_id, alert in previous.items():
                if rule_id not in kept:
                    # SessionDatabase preserves the old row with active=False on commit.
                    self.store.alerts.pop(alert.id, None)
            record.changes_checked = record.extraction == "done"
            history.append((record.session, record.facts))

    def _extraction_records(self, record: SessionRecord) -> tuple[str, ...]:
        return tuple(dict.fromkeys([
            record.session.id, *(item.session.id for item in self._completed(record.session.client_id)),
        ]))

    def run_extraction(self, session_id: str):
        with self.store.lock:
            record = self._record(session_id)
            if record.extraction != "pending" or record.extracting:
                return
            if self.llm is None:
                with self.store.transaction(*self._extraction_records(record)):
                    record.extraction = "skipped"
                    record.extraction_note = "LLM이 연결되지 않아 사실 추출을 건너뛰었어요."
                    self._check_changes(record.session.client_id)
                return
            if not any(t.speaker == Speaker.ELDER for t in record.session.turns):
                with self.store.transaction(*self._extraction_records(record)):
                    record.extraction = "skipped"
                    record.extraction_note = "어르신 발화가 없어 정리할 내용이 없어요."
                    self._check_changes(record.session.client_id)
                return
            with self.store.transaction(session_id):
                record.extracting = True
                record.extraction_note = None
            session = record.session
            offer = offer_in(record, self.welfare) if self.welfare else None
            plain_reply = offer.reply_turn if offer and offer.answer in ("yes", "no") else None
        stage = "extract"
        try:
            result = extract_facts(self.llm, self.registry, session, self.extract_prompt,
                                   asked_items=record.asked_items, ignored_turn=plain_reply)
            stage = "screen"
            screened = screen(result.facts, session, self.registry)
        except Exception as exc:
            safe_messages = {"Invalid structured completion", "Codex completion failed", "Codex completion timed out",
                             "Codex output exceeded its limit", "Codex process could not run", "Empty completion"}
            code = str(exc) if str(exc) in safe_messages else "provider_or_extraction_failure"
            logger.warning("Checkin extraction failed: stage=%s type=%s code=%s", stage, type(exc).__name__, code)
            with self.store.lock:
                with self.store.transaction(*self._extraction_records(record)):
                    record.extraction = "failed"
                    record.extraction_note = "사실 추출에 실패했어요."
                    record.extracting = False
                    self._check_changes(session.client_id)
        else:
            with self.store.lock:
                with self.store.transaction(*self._extraction_records(record)):
                    record.facts = screened.kept
                    record.rejected_facts = len(screened.rejected)
                    record.extraction = "done"
                    record.extraction_note = None
                    record.extracting = False
                    self._check_changes(session.client_id)
        finally:
            with self.store.lock:
                if record.extracting:
                    record.extracting = False
                    record.extraction_note = "정리가 중단되었어요. 다시 정리해 주세요."
