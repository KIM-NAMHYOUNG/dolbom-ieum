"""Browser voice check-ins, text call simulation, and an unconfigured PSTN port.

No PSTN account, dialer, recording transport or provider callback is configured.
Future adapters implement the provider port and connect verified provider events
to this call/session relationship; this module never sends a real call.
"""

from datetime import datetime, timedelta
from threading import RLock
from typing import Protocol

from app.call_store import CallConflict, CallDetail, CallEvent, CallPersistence, CallRecord, CallStore
from app.dialogue.service import CheckinService, UnknownAlert, UnknownClient, transition_alert
from app.domain.models import AlertSource, AlertStatus, CallAlert, SessionState, Severity


class TelephonyNotConfigured(Exception):
    pass


class TelephonyProvider(Protocol):
    name: str
    configured: bool

    def dial(self, contact_reference: str) -> str: ...
    def hangup(self, provider_call_id: str) -> None: ...


class UnconfiguredTelephony:
    name, configured = 'none', False

    def dial(self, contact_reference: str) -> str:
        raise TelephonyNotConfigured('실제 전화 서비스와 발신 번호가 연결되지 않았어요.')

    def hangup(self, provider_call_id: str) -> None:
        raise TelephonyNotConfigured('실제 전화 서비스가 연결되지 않았어요.')


class UnknownCall(Exception):
    pass


class DemoCallsDisabled(Exception):
    pass


class InvalidCallSchedule(Exception):
    pass


_TERMINAL = {'completed','stopped','no_answer','escalated','cancelled'}


class CallService:
    def __init__(self, checkin: CheckinService, database: CallStore, clock, new_id, *, demo_enabled: bool):
        self.checkin, self.database, self.clock, self.new_id = checkin,database,clock,new_id
        self.demo_enabled = demo_enabled
        self.provider: TelephonyProvider = UnconfiguredTelephony()
        self.lock = database.lock
        self.persistence = CallPersistence(checkin.store.database,database.engine)
        checkin.store.database = self.persistence
        # Phone mutations acquire this RLock before calling the existing service,
        # so raw session APIs cannot interleave between its staged turn and commit.
        saved_calls = database.all()
        self._active_links = {call.id: call.session_id for call in saved_calls if call.status not in _TERMINAL}
        self._alerts = {call.id: call.alert for call in sorted(
            (call for call in saved_calls if call.alert), key=lambda call: call.ended_at)}
        with checkin.store.lock:
            for call in saved_calls:
                if call.session_id:
                    record = checkin.store.sessions.get(call.session_id)
                    if record is None or record.session.client_id != call.client_id:
                        raise ValueError('Saved call refers to a missing or different client session')
                    record.turn_lock = RLock()
        for call in saved_calls:
            if call.session_id:
                self.get(call.id)

    def has_active_calls(self) -> bool:
        """Do not wait for the call lock or LLM when checking the reset gate.

        The replace-only snapshot tracks queued calls independently of sessions.
        Linked sessions can also end through the browser API, before any call GET
        reconciles its row. The runtime still checks sessions and pending extraction
        under Store.lock after this advisory, lock-free read.
        """
        links = self._active_links
        for session_id in links.values():
            if session_id is None:
                return True
            record = self.checkin.store.sessions.get(session_id)
            if record is None or record.session.state == SessionState.IN_PROGRESS:
                return True
        return False

    def _remember(self, call):
        links = dict(self._active_links)
        if call.status in _TERMINAL:
            links.pop(call.id, None)
        else:
            links[call.id] = call.session_id
        self._active_links = links
        if call.alert is not None:
            self._alerts = {**self._alerts, call.id: call.alert}

    def alerts(self, client_id=None) -> list[CallAlert]:
        """Read the replace-only snapshot, so a phone turn waiting on the LLM never delays staff alerts."""
        return [alert for alert in reversed(self._alerts.values()) if client_id in (None, alert.client_id)]

    def update_alert(self, alert_id: str, status: AlertStatus) -> CallAlert:
        with self.lock:
            call_id = next((alert.call_id for alert in self._alerts.values() if alert.id == alert_id), None)
            if call_id is None:
                raise UnknownAlert(alert_id)
            call = self._call(call_id)
            alert = transition_alert(call.alert, status)
            if alert is not call.alert:
                updated = call.model_copy(update={'alert':alert,'revision':call.revision+1})
                self.database.commit(updated,call.revision)
                self._remember(updated)
            return alert

    def status(self):
        return {'configured':False,'live_calling':False,'provider':'none',
                'demo_available':self.demo_enabled,'web_available':True,'recording_available':False,
                'message':'웹 음성 안부를 사용할 수 있어요. 예약 알림은 이 웹 화면을 열어 둔 동안에만 울려요. 실제 전화망은 연결되지 않았어요.'}

    def _client(self, client_id):
        with self.checkin.store.lock:
            if client_id not in self.checkin.store.plans:
                raise UnknownClient(client_id)

    def _call(self, call_id):
        call = self.database.get(call_id)
        if call is None:
            raise UnknownCall(call_id)
        return call

    def _demo(self):
        if not self.demo_enabled:
            raise DemoCallsDisabled('모의 통화는 모의 시연 모드에서만 사용할 수 있어요.')

    def _allowed(self, call):
        if call.mode == 'demo':
            self._demo()

    def _event(self, kind, note, at):
        return CallEvent(id=self.new_id(),type=kind,at=at,note=note)

    def _session(self, call):
        if not call.session_id:
            return None
        record = self.checkin._locked_record(call.session_id)
        if record.session.client_id != call.client_id:
            raise ValueError('Call client does not match conversation client')
        return record

    def _detail(self, call):
        return CallDetail(call=call,session=self.checkin.view(call.session_id) if call.session_id else None)

    def _synced(self, call, view):
        index = view['turns'][-1]['index'] if view['turns'] else None
        status = call.status if view['awaiting_reply'] else view['state']
        if index == call.last_turn_index and status == call.status:
            return call
        now = self.clock()
        ended = datetime.fromisoformat(view['ended_at'].replace('Z','+00:00')) if view['ended_at'] else None
        duration = max(0,int((ended-call.started_at).total_seconds())) if ended and call.started_at else None
        terminal = status in _TERMINAL
        finished = ('웹 음성 안부를 마쳤어요.' if call.mode == 'web'
                    else '모의 통화를 마쳤어요. 실제 전화 발신은 하지 않았어요.')
        if status == 'stopped':
            finished = '질문을 다 마치기 전에 안부를 끝냈어요.'
        note = (finished if terminal
                else '연결된 안부의 대화 내용이 갱신됐어요.')
        return call.model_copy(update={'status':status,'revision':call.revision+1,'last_turn_index':index,
            'ended_at':ended,'duration_seconds':duration,
            'events':[*call.events,self._event(status if terminal else 'session_updated',note,ended or now)]})

    def list(self, client_id):
        self._client(client_id)
        with self.lock:
            rows = [self.get(call.id).call for call in self.database.all() if call.client_id == client_id]
            return sorted(rows,key=lambda call:(call.created_at,call.id),reverse=True)

    def get(self, call_id):
        with self.lock:
            call = self._call(call_id)
            record = self._session(call)
            if record is None:
                return self._detail(call)
            with record.turn_lock:
                view = self.checkin.view(call.session_id)
                updated = self._synced(call,view)
                if updated != call:
                    with self.checkin.store.lock:
                        self.database.commit(updated,call.revision)
                self._remember(updated)
                return CallDetail(call=updated,session=view)

    def create_demo(self, client_id, request_id):
        self._demo()
        self._client(client_id)
        with self.lock:
            now = self.clock()
            call = CallRecord(id=f'demo-call-{self.new_id()}',client_id=client_id,created_at=now,
                              events=[self._event('queued','모의 통화를 준비했어요. 실제 발신은 하지 않아요.',now)])
            created = self.database.create(call,request_id)
            self._remember(created)
            return self.get(created.id)

    def create_web(self, client_id, request_id, scheduled_for=None):
        self._client(client_id)
        now = self.clock()
        if scheduled_for is not None:
            if scheduled_for.tzinfo is None or scheduled_for.utcoffset() is None:
                raise InvalidCallSchedule('예약 시각에 시간대를 포함해 주세요.')
            if scheduled_for > now + timedelta(days=30):
                raise InvalidCallSchedule('웹 안부는 30일 이내로 예약해 주세요.')
        with self.lock:
            note = ('웹 음성 안부를 예약했어요. 이 화면이 열려 있을 때 예약 알림이 울려요.'
                    if scheduled_for and scheduled_for > now else '웹 음성 안부를 준비했어요.')
            call = CallRecord(id=f'web-call-{self.new_id()}',client_id=client_id,created_at=now,
                              mode='web',provider='browser',scheduled_for=scheduled_for,
                              recording_note='웹 음성 안부는 녹음하지 않고 대화 원문만 보관해요.',
                              events=[self._event('queued',note,now)])
            created = self.database.create(call,request_id)
            self._remember(created)
            return self.get(created.id)

    @staticmethod
    def _revision(call, revision):
        if call.revision != revision:
            raise CallConflict('통화 기록이 바뀌었어요. 최신 내용을 다시 열어 주세요.')

    def start(self, call_id, revision):
        with self.lock:
            call = self._call(call_id)
            self._allowed(call)
            if call.session_id:
                return self.get(call_id)
            self._revision(call,revision)
            if call.status != ('ringing' if call.mode == 'web' else 'queued'):
                raise CallConflict('시작할 수 없는 통화예요.')
            created_id = None
            held_locks = []
            committed = False
            try:
                with self.persistence.stage(new_locks=held_locks) as pending:
                    view = self.checkin.start(call.client_id)
                    created_id = view['id']
                    record = self.checkin._locked_record(created_id)
                    now = self.clock()
                    note = ('웹 음성 안부를 받았어요.' if call.mode == 'web'
                            else '모의 대화를 연결했어요. 실제 전화망 연결은 아니에요.')
                    updated = call.model_copy(update={'status':'in_progress','revision':call.revision+1,
                        'session_id':created_id,'last_turn_index':view['turns'][-1]['index'],'started_at':now,
                        'events':[*call.events,self._event('connected',note,now)]})
                    with record.turn_lock, self.checkin.store.lock:
                        self.database.commit(updated,call.revision,pending)
                        committed = True
                        self._remember(updated)
                return CallDetail(call=updated,session=view)
            except BaseException:
                if created_id is not None and not committed:
                    with self.checkin.store.lock:
                        self.checkin.store.restore({created_id:(None,{})})
                raise
            finally:
                for lock in reversed(held_locks):
                    lock.release()

    def _mutate(self, call_id, revision, text=None, *, end=False, no_response=False):
        with self.lock:
            detail = self.get(call_id)
            call = detail.call
            self._allowed(call)
            if end and call.status in _TERMINAL:
                return detail
            self._revision(call,revision)
            if end and call.status in {'queued','ringing'}:
                now = self.clock()
                note = ('웹 음성 안부를 취소했어요.' if call.mode == 'web' else '시작 전 모의 통화를 취소했어요.')
                updated = call.model_copy(update={'status':'cancelled','revision':call.revision+1,
                    'ended_at':now,'duration_seconds':0,
                    'events':[*call.events,self._event('cancelled',note,now)]})
                self.database.commit(updated,call.revision)
                self._remember(updated)
                return self._detail(updated)
            if call.status != 'in_progress':
                raise CallConflict('진행 중인 안부가 아니에요.')
            record = self._session(call)
            with record.turn_lock:
                # A browser/raw session operation may have won the turn lock after get().
                detail = self.get(call_id)
                call = detail.call
                if end and call.status in _TERMINAL:
                    return detail
                self._revision(call,revision)
                with self.checkin.store.lock:
                    checkpoint = self.checkin.store.checkpoint(call.session_id)
                committed = False
                try:
                    with self.persistence.stage() as pending:
                        view = (self.checkin.end(call.session_id) if end else self.checkin.no_response(call.session_id)
                                if no_response else self.checkin.reply(call.session_id,text))
                        updated = self._synced(call,view)
                        with self.checkin.store.lock:
                            self.database.commit(updated,call.revision,pending)
                            committed = True
                            self._remember(updated)
                    return CallDetail(call=updated,session=view)
                except BaseException:
                    if not committed:
                        with self.checkin.store.lock:
                            self.checkin.store.restore(checkpoint)
                    raise

    def reply(self, call_id, revision, text):
        return self._mutate(call_id,revision,text)

    def end(self, call_id, revision):
        return self._mutate(call_id,revision,end=True)

    def no_response(self, call_id, revision):
        return self._mutate(call_id,revision,no_response=True)

    def _web_transition(self, call_id, revision, event):
        with self.lock:
            call = self._call(call_id)
            if call.mode != 'web':
                raise CallConflict('웹 음성 안부에서만 사용할 수 있어요.')
            target, allowed, note = {
                'ringing': ('ringing', {'queued'}, '웹 안부 알림이 울리고 있어요.'),
                'missed': ('no_answer', {'ringing'}, '웹 안부 알림을 받지 못했어요. 대화는 시작되지 않았어요.'),
                'declined': ('cancelled', {'queued','ringing'}, '웹 안부 알림을 거절했어요.'),
            }[event]
            if call.status == target and call.events and call.events[-1].type == event:
                return self._detail(call)
            self._revision(call,revision)
            if call.status not in allowed or call.session_id is not None:
                raise CallConflict('지금은 처리할 수 없는 웹 안부 상태예요.')
            now = self.clock()
            if event == 'ringing' and call.scheduled_for is not None and call.scheduled_for > now:
                raise CallConflict('아직 웹 안부 예약 시각이 되지 않았어요.')
            updated = call.model_copy(update={'status':target,'revision':call.revision+1,
                'ended_at':now if target in _TERMINAL else None,
                'duration_seconds':0 if target in _TERMINAL else None,
                'alert':CallAlert(id=self.new_id(),client_id=call.client_id,call_id=call.id,severity=Severity.WATCH,
                                  source=AlertSource.NO_ANSWER,rule_id=f'no_answer.{event}') if target in _TERMINAL else None,
                'events':[*call.events,self._event(event,note,now)]})
            self.database.commit(updated,call.revision)
            self._remember(updated)
            return self._detail(updated)

    def ring(self, call_id, revision):
        return self._web_transition(call_id,revision,'ringing')

    def missed(self, call_id, revision):
        return self._web_transition(call_id,revision,'missed')

    def decline(self, call_id, revision):
        return self._web_transition(call_id,revision,'declined')
