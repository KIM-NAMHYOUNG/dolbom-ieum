"""One short structured answer from Claude during a call."""

from collections.abc import Callable
import json

from anthropic import Anthropic


class UnusableAnswer(Exception):
    pass


def claude_json(*, api_key: str, base_url: str, model: str, prompt: str, properties: dict,
                timeout_s: float) -> Callable[[str], dict]:
    client = Anthropic(api_key=api_key, base_url=base_url, timeout=timeout_s, max_retries=0)
    schema = {"type": "object", "additionalProperties": False, "required": list(properties), "properties": properties}

    def ask(content: str) -> dict:
        response = client.messages.create(
            model=model, max_tokens=2000, system=prompt, messages=[{"role": "user", "content": content}],
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": schema}},
        )
        if response.stop_reason != "end_turn":
            raise UnusableAnswer(response.stop_reason)
        return json.loads(next(block.text for block in response.content if block.type == "text"))

    return ask
