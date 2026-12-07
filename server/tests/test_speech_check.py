from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.safety.emergency import EmergencyHit, Level
from app.settings import Settings


@pytest.fixture
def client():
    with TestClient(create_app(Settings(dev_no_auth=True))) as client:
        yield client


def score(client, said, heard):
    response = client.post("/api/speech-check", json={"said": said, "heard": heard})
    assert response.status_code == 200
    return response.json()


def test_eight_of_the_twenty_questions_expect_an_emergency_answer(client):
    prompts = client.get("/api/speech-check").json()
    assert (len({prompt["id"] for prompt in prompts}), sum(prompt["emergency"] for prompt in prompts)) == (20, 8)


def test_the_emergency_check_gets_what_was_heard_and_leaves_no_alert(client):
    assert score(client, "밥을 먹었어", "밥을 먹었다") == {"cer": 0.2, "caught": False}
    assert score(client, "숨을 못 쉬겠어", "숨을 못 쉬겠어") == {"cer": 0.0, "caught": True}
    assert score(client, "숨을 못 쉬겠어", "수박 쉬겠어")["caught"] is False
    assert client.get("/api/alerts").json() == []


def test_words_nobody_could_make_out_count_as_all_wrong(client):
    client.app.state.service.ai_screen = lambda text: EmergencyHit("physical", Level.AMBIGUOUS, "ai", text)
    assert score(client, "어지러워", "") == {"cer": 1.0, "caught": False}
    assert score(client, "숟가락이 자꾸 빠져나가네", "숟가락이 자꾸 빠져나가네")["caught"] is True
    assert client.post("/api/speech-check", json={"said": " ", "heard": "밥"}).status_code == 422
