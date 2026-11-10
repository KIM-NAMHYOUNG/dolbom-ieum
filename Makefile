.PHONY: dev-server dev-web test build eval-stt eval-latency eval-run

dev-server:
	uv run uvicorn app.main:app --app-dir server --reload --host 0.0.0.0 --port $${PORT:-8000}

dev-web:
	cd web && npm run dev

test:
	uv run pytest -q

build:
	cd web && npm run build

eval-stt:
	uv run python eval/stt_cer.py --providers $${PROVIDERS:-fake,openai}

eval-latency:
	uv run python eval/llm_latency.py --n $${N:-20}

eval-run:
	uv run python -m eval.run --scenario $${SCENARIO:-s01}
