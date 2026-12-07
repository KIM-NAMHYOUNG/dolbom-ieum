from itertools import repeat
import json
from time import monotonic

from fastapi.testclient import TestClient
import pytest

from app.io.llm import LLM, ScriptedProvider
from app.main import create_app
from app.settings import Settings
from test_ai_screen import FakeClaude, prepare, reply, start

GRANDCHILD = "손주가 어제 왔다 갔어"
TWO_PILLS = "혈압약을 두 알 먹어도 돼요?"
MEAL = "요즘 하루에 몇 끼 정도 드세요?"
PILL = "오늘 드셔야 할 약은 챙겨 드셨어요?"
FALL = "지난번 통화 이후로 넘어지신 적은 없으세요?"
NOTE = "그건 제가 답해 드리기 어려워요. 물어보신 말씀은 담당 선생님 화면에 남겨 둘게요."


@pytest.fixture
def claude():
    fake = FakeClaude()
    fake.readings = {GRANDCHILD: ("off_topic", "손주가 다녀갔군요."), TWO_PILLS: ("asks", "")}
    yield fake
    fake.close()


def settings(claude):
    return Settings(dev_no_auth=True, emergency_ai=True, emergency_ai_api_key="test-key", listen_ai=True,
                    emergency_ai_base_url=claude.url, emergency_ai_timeout_s=0.5)


@pytest.fixture
def client(claude):
    with TestClient(create_app(settings(claude))) as client:
        yield client


def at_meal(client):
    session_id = start(client)
    assert said(client, session_id, "그래요") == f"네, 하나씩 여쭤볼게요. {MEAL}"
    return session_id


def said(client, session_id, text):
    return reply(client, session_id, text)["turns"][-1]["text"]


def test_an_answer_is_echoed_before_the_next_question(client, claude):
    claude.readings["입맛이 없어서 저녁은 걸러"] = ("answer", "저녁은 거르시는군요.")
    assert said(client, at_meal(client), "입맛이 없어서 저녁은 걸러") == f"저녁은 거르시는군요. {PILL}"


def test_a_clear_answer_is_echoed_without_asking_claude(client, claude):
    session_id = at_meal(client)
    before = len(claude.requests)
    assert said(client, session_id, "두 끼 먹어요") == f"하루 두 끼 드시는군요. {PILL}"
    assert len(claude.requests) == before + 1  # only the emergency check


def test_talk_about_something_else_brings_the_question_back_once(client):
    session_id = at_meal(client)
    assert said(client, session_id, GRANDCHILD) == f"손주가 다녀갔군요. 한 번만 더 여쭐게요. {MEAL}"
    assert said(client, session_id, GRANDCHILD) == PILL


def test_a_question_back_is_left_for_staff(client):
    session_id = at_meal(client)
    assert said(client, session_id, TWO_PILLS) == f"{NOTE} {MEAL}"
    reply(client, session_id, "두 끼 먹어요")
    review = client.get(f"/api/sessions/{session_id}/interview-review").json()
    assert [turn["text"] for turn in review["elder_questions"]] == [TWO_PILLS]


def test_a_question_after_the_welfare_tip_and_the_closing_gets_the_note(client):
    session_id = at_meal(client)
    view = reply(client, session_id, "응")
    while "복지 소식" not in view["turns"][-1]["text"]:
        view = reply(client, session_id, "글쎄")
    assert said(client, session_id, TWO_PILLS).startswith(f"{NOTE} 오늘 여쭤볼 건 다 여쭤봤어요.")
    view = reply(client, session_id, TWO_PILLS)
    assert view["turns"][-1]["text"].startswith(f"{NOTE} 이야기 나눠 주셔서 고마워요.")
    assert view["state"] == "completed"


@pytest.mark.parametrize("heard, response", [
    ("who", "저는 안부를 여쭙는 인공지능 돌봄이음이에요. 돈이나 비밀번호는 여쭤보지 않아요. 잠깐 안부 여쭤봐도 될까요?"),
    ("repeat", "다시 말씀드릴게요. 잠깐 안부 여쭤봐도 될까요?"),
])
def test_the_greeting_is_explained_once(client, claude, heard, response):
    claude.readings["누구여?"] = (heard, "")
    session_id = start(client)
    assert said(client, session_id, "누구여?") == response
    assert reply(client, session_id, "누구여?")["turns"][-1]["text"].endswith(MEAL)


def test_a_wish_to_hang_up_ends_the_call(client, claude):
    claude.readings["버스 왔다, 나중에 하자"] = ("later", "")
    view = reply(client, at_meal(client), "버스 왔다, 나중에 하자")
    assert (view["state"], view["alerts"]) == ("stopped", [])


def test_a_put_off_welfare_tip_does_not_end_the_call(client, claude):
    claude.readings["나중에 해요"] = ("later", "")
    session_id = at_meal(client)
    view = reply(client, session_id, "응")
    while "복지 소식" not in view["turns"][-1]["text"]:
        view = reply(client, session_id, "글쎄")
    view = reply(client, session_id, "나중에 해요")
    assert (view["state"], view["turns"][-1]["text"]) == (
        "in_progress", "오늘 여쭤볼 건 다 여쭤봤어요. 혹시 더 하시고 싶은 말씀 있으세요?")


def test_a_suspected_emergency_wins_over_the_reading(client, claude):
    session_id = at_meal(client)
    claude.category = "self_harm"
    assert said(client, session_id, GRANDCHILD).startswith("제가 잘 들었는지 여쭤볼게요.")


@pytest.mark.parametrize("echo", [
    "입맛이 없으면 병원에 가 보세요.", "왜 거르세요?", "나이 드시면 당연한 일이군요.", "그건 치매일 수 있어요.",
    "약을 줄여 보셔도 되겠네요.", "[[PRIVATE_1]] 어르신이시군요.", "가" * 60 + "군요.",
])
def test_an_unfit_echo_is_not_spoken(client, claude, echo):
    claude.readings["저녁은 걸러"] = ("answer", echo)
    assert said(client, at_meal(client), "저녁은 걸러") == PILL


def test_only_the_first_sentence_of_an_echo_is_spoken(client, claude):
    claude.readings["저녁은 걸러"] = ("answer", "저녁은 거르시는군요. 병원에 가 보시면 좋겠어요.")
    assert said(client, at_meal(client), "저녁은 걸러") == f"저녁은 거르시는군요. {PILL}"


def test_claude_hears_the_question_and_the_masked_words(client, claude):
    reply(client, at_meal(client), "나는 김철수라고 해요, 전화는 010-1234-5678이에요")
    assert f"질문: {MEAL}\n어르신 말: 나는 [[PRIVATE_1]]라고 해요, 전화는 [[PRIVATE_2]]이에요" in claude.heard
    assert "김철수" not in str(claude.requests) and "010-1234-5678" not in str(claude.requests)


@pytest.mark.parametrize("trouble", ["slow", "server_error", "unknown_label"])
def test_trouble_moves_on_to_the_next_question(client, claude, trouble):
    session_id = at_meal(client)
    if trouble == "slow":
        claude.gate.clear()
    elif trouble == "server_error":
        claude.status = 500
    else:
        claude.readings[GRANDCHILD] = ("weather", "손주가 다녀갔군요.")
    began = monotonic()
    assert said(client, session_id, GRANDCHILD) == PILL
    assert monotonic() - began < 2


def test_prepared_reply_and_final_reply_share_one_reading(client, claude):
    session_id = start(client)
    claude.readings["누구여?"] = ("who", "")
    prepared_id = prepare(client, session_id, "누구여?")
    assert reply(client, session_id, "누구여?", prepared_id)["speech_token"] == prepared_id
    assert len(claude.requests) == 2  # one emergency check and one reading


def test_records_use_the_answer_given_after_asking_again(client):
    session_id = at_meal(client)
    for text in ("두 끼 먹어요", "먹었어요", GRANDCHILD, "안 넘어졌어", "그만할래요"):
        view = reply(client, session_id, text)
    assert view["turns"][8]["text"] == f"손주가 다녀갔군요. 한 번만 더 여쭐게요. {FALL}"
    rows = client.get(f"/api/sessions/{session_id}/interview-review").json()["rows"]
    assert [row["summary"] for row in rows if row["label"] == "낙상 여부"] == ["안 넘어졌어"]


def test_a_fall_told_in_a_reply_read_as_off_topic_stays_in_the_record(claude):
    told = "손주 보러 가다가 넘어졌지 뭐야"
    claude.readings[told] = ("off_topic", "손주를 보러 가셨군요.")
    facts = json.dumps({"facts": [{"domain": "fall_safety", "item": "fell", "value": True, "certainty": "confirmed",
                                   "period": "since_last", "evidence_turn": 7, "evidence_quote": told}]})
    sorter = LLM(ScriptedProvider(repeat(lambda request: facts if request.json_schema else "")))
    with TestClient(create_app(settings(claude), sorter)) as client:
        session_id = at_meal(client)
        for text in ("두 끼 먹어요", "먹었어요", told, "그 얘긴 됐어", "그만할래요"):
            reply(client, session_id, text)
        rows = client.get(f"/api/sessions/{session_id}/interview-review").json()["rows"]
    assert "낙상 경험 있음" in [row["summary"] for row in rows if row["label"] == "낙상 여부"]


def test_an_answer_after_asking_again_leaves_nothing_unconfirmed(claude):
    facts = json.dumps({"facts": [{"domain": "fall_safety", "item": "fell", "value": False, "certainty": "confirmed",
                                   "period": "since_last", "evidence_turn": 9, "evidence_quote": "안 넘어졌어"}]})
    sorter = LLM(ScriptedProvider(repeat(lambda request: facts if request.json_schema else "")))
    with TestClient(create_app(settings(claude), sorter)) as client:
        session_id = at_meal(client)
        for text in ("두 끼 먹어요", "먹었어요", GRANDCHILD, "안 넘어졌어", "그만할래요"):
            reply(client, session_id, text)
        facts = client.get(f"/api/sessions/{session_id}").json()["facts"]
    assert [(fact["value"], fact["certainty"]) for fact in facts if fact["item"] == "fell"] == [(False, "confirmed")]


def test_listening_needs_the_emergency_check():
    with pytest.raises(ValueError, match="LISTEN_AI=1 needs EMERGENCY_AI=1"):
        Settings(dev_no_auth=True, listen_ai=True)
