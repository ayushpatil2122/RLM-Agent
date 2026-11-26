"""Flask entry point for RLM Studio."""

from __future__ import annotations

import json
import os
import queue
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request, stream_with_context

from agent import (
    MAX_CONTEXT_CHARS,
    Budget,
    RLMRunner,
    RunCancelled,
    RunSettings,
)
from openrouter import DEFAULT_BASE_URL, OpenRouterClient, OpenRouterError

PROJECT_DIR = Path(__file__).resolve().parent
load_dotenv(PROJECT_DIR / ".env")

app = Flask(__name__)
app.config.update(
    MAX_CONTENT_LENGTH=12 * 1024 * 1024,
    SECRET_KEY=os.getenv("FLASK_SECRET_KEY", "local-rlm-studio"),
    JSON_SORT_KEYS=False,
)

MODEL_OPTIONS = [
    "openai/gpt-4o-mini",
    "openai/gpt-4.1-mini",
    "anthropic/claude-sonnet-4",
    "google/gemini-2.5-flash",
    "deepseek/deepseek-chat-v3-0324",
    "meta-llama/llama-3.3-70b-instruct",
]
DEFAULT_MODEL = os.getenv("OPENROUTER_MODEL", "openai/gpt-4o-mini").strip()
BASE_URL = os.getenv("OPENROUTER_BASE_URL", DEFAULT_BASE_URL).strip()
SITE_URL = os.getenv("OPENROUTER_SITE_URL", "http://localhost:5000").strip()
APP_NAME = os.getenv("OPENROUTER_APP_NAME", "RLM Studio").strip()
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$")


def api_key() -> str:
    return os.getenv("OPENROUTER_API_KEY", "").strip()


def is_configured() -> bool:
    key = api_key()
    lowered = key.lower()
    return bool(
        len(key) >= 20
        and key.startswith("sk-or-")
        and "your" not in lowered
        and "replace" not in lowered
    )


def _key_hint() -> str | None:
    key = api_key()
    if not is_configured() or len(key) < 8:
        return None
    return f"••••{key[-4:]}"


def _int_in_range(value: Any, default: int, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(number, high))


@app.after_request
def add_security_headers(response: Response) -> Response:
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    return response


@app.get("/")
def index() -> str:
    return render_template("index.html")


@app.get("/healthz")
def healthz() -> Response:
    return jsonify({"ok": True, "configured": is_configured()})


@app.get("/api/status")
def status() -> Response:
    return jsonify(
        {
            "configured": is_configured(),
            "key_hint": _key_hint(),
            "model": DEFAULT_MODEL,
            "models": MODEL_OPTIONS,
            "defaults": {
                "max_steps": 12,
                "max_depth": 2,
                "max_calls": 30,
            },
            "max_context_chars": MAX_CONTEXT_CHARS,
            "app_name": APP_NAME,
        }
    )


@app.post("/api/run")
def run_agent() -> Response:
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Send a JSON body with a task."}), 400

    task = payload.get("task")
    context = payload.get("context", "")
    if not isinstance(task, str) or not task.strip():
        return jsonify({"error": "A task is required."}), 400
    if len(task) > 20_000:
        return jsonify({"error": "The task is too long (20,000 character limit)."}), 400
    if not isinstance(context, str):
        return jsonify({"error": "Context must be a string."}), 400
    if len(context) > MAX_CONTEXT_CHARS:
        return (
            jsonify(
                {
                    "error": (
                        f"Context is too large ({len(context):,} chars). "
                        f"The limit is {MAX_CONTEXT_CHARS:,} characters."
                    )
                }
            ),
            413,
        )

    model = str(payload.get("model") or DEFAULT_MODEL).strip()
    if not MODEL_RE.match(model):
        return jsonify({"error": "That model slug is not valid."}), 400

    max_steps = _int_in_range(payload.get("max_steps"), 12, 2, 24)
    max_depth = _int_in_range(payload.get("max_depth"), 2, 0, 3)
    max_calls = _int_in_range(payload.get("max_calls"), 30, 4, 60)

    if not is_configured():
        return (
            jsonify(
                {
                    "error": (
                        "OPENROUTER_API_KEY is not configured. Add it to the .env "
                        "file and restart the server."
                    ),
                    "code": "not_configured",
                }
            ),
            503,
        )

    client = OpenRouterClient(
        api_key(),
        model,
        base_url=BASE_URL,
        site_url=SITE_URL,
        app_name=APP_NAME,
    )
    settings = RunSettings(
        model=model,
        max_steps=max_steps,
        max_depth=max_depth,
        max_calls=max_calls,
    )
    budget = Budget(max_calls=max_calls)
    run_id = uuid.uuid4().hex[:12]
    events: queue.Queue[dict[str, Any] | None] = queue.Queue()

    def emit(event: dict[str, Any]) -> None:
        enriched = dict(event)
        enriched.setdefault("ts", time.time())
        enriched.setdefault("run_id", run_id)
        events.put(enriched)

    def worker() -> None:
        cancelled = False
        try:
            runner = RLMRunner(
                client,
                settings,
                budget,
                emit,
                depth=0,
                run_id=run_id,
            )
            runner.run(task.strip(), context)
        except RunCancelled:
            cancelled = True
            emit({"type": "cancelled", "message": "Run stopped by the user."})
        except OpenRouterError as exc:
            emit(
                {
                    "type": "error",
                    "message": str(exc),
                    "status_code": exc.status_code,
                }
            )
        except Exception as exc:  # noqa: BLE001 - report a useful local error
            app.logger.exception("RLM run failed")
            emit(
                {
                    "type": "error",
                    "message": f"{type(exc).__name__}: {exc}",
                }
            )
        finally:
            emit(
                {
                    "type": "done",
                    "cancelled": cancelled or budget.cancel.is_set(),
                    "usage": budget.snapshot(),
                }
            )
            events.put(None)

    thread = threading.Thread(target=worker, daemon=True, name=f"rlm-{run_id}")
    thread.start()

    def generate():
        try:
            while True:
                try:
                    event = events.get(timeout=10.0)
                except queue.Empty:
                    # Keep proxies and browsers from closing an idle SSE stream.
                    yield ": ping\n\n"
                    continue
                if event is None:
                    break
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        finally:
            budget.cancel.set()

    response = Response(stream_with_context(generate()), mimetype="text/event-stream")
    response.headers["Cache-Control"] = "no-cache, no-transform"
    response.headers["X-Accel-Buffering"] = "no"
    response.headers["Connection"] = "keep-alive"
    return response


@app.errorhandler(413)
def request_too_large(_error: Exception) -> tuple[Response, int]:
    return (
        jsonify(
            {
                "error": (
                    "The request is too large. The server accepts up to 12 MB; "
                    "context is capped at 1.5 million characters."
                )
            }
        ),
        413,
    )


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    debug = os.getenv("FLASK_DEBUG", "0").lower() in {"1", "true", "yes"}
    print(f"\n  RLM Studio: http://127.0.0.1:{port}")
    print(f"  OpenRouter key: {'configured' if is_configured() else 'MISSING (.env)'}\n")
    app.run(host="127.0.0.1", port=port, debug=debug, threaded=True, use_reloader=False)
