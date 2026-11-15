from app.dialogue.machine import Checking, Closing, Confirming, Greeting


class ScriptedElder:
    def __init__(self, scenario):
        self.scenario = scenario

    def answer(self, phase, agenda) -> str:
        match phase:
            case Greeting():
                return "그래요, 물어봐요."
            case Checking(cursor):
                domain = agenda[cursor].domain
                lines = [reveal["say_like"] for reveal in self.scenario["reveal"]
                         if reveal["domain"] == domain]
                if domain in self.scenario.get("withhold", []) or not lines:
                    return "글쎄, 그냥 그래."
                return " ".join(lines)
            case Closing():
                return "없어요."
            case Confirming():
                return "아니 그런 거 아니야."
        raise ValueError("Cannot answer an ended conversation")
