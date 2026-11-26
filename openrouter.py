"""Small, dependency-light OpenRouter chat client.

Only the pieces this app needs are implemented: chat completions, JSON mode,
retries for transient failures, and usage accounting.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

import requests


DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"


class OpenRouterError(RuntimeError):
    """An error returned by OpenRouter or the network."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass
class ModelResponse:
    content: str
    usage: dict[str, Any] = field(default_factory=dict)
    model: str = ""
    finish_reason: str | None = None


class OpenRouterClient:
    def __init__(
        self,
        api_key: str,
        model: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        site_url: str = "http://localhost:5000",
        app_name: str = "RLM Studio",
        timeout: float = 120.0,
    ) -> None:
        if not api_key:
            raise ValueError("An OpenRouter API key is required.")
        self.api_key = api_key
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.site_url = site_url
        self.app_name = app_name
        self.timeout = timeout

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------
    def chat(
        self,
        messages: list[dict[str, str]],
        *,
        model: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
        json_mode: bool = False,
    ) -> ModelResponse:
        """Run one chat completion and return its text and usage."""

        payload: dict[str, Any] = {
            "model": model or self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": self.site_url,
            "X-Title": self.app_name,
        }

        use_json_mode = json_mode
        last_error: Exception | None = None

        for attempt in range(1, 4):
            if use_json_mode:
                payload["response_format"] = {"type": "json_object"}
            else:
                payload.pop("response_format", None)

            try:
                response = requests.post(
                    f"{self.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                    timeout=self.timeout,
                )
            except requests.Timeout as exc:
                last_error = OpenRouterError(
                    "OpenRouter did not respond in time. Try a smaller step budget or a faster model."
                )
                if attempt < 3:
                    time.sleep(min(2 ** (attempt - 1), 6))
                    continue
                raise last_error from exc
            except requests.RequestException as exc:
                last_error = OpenRouterError(f"Could not reach OpenRouter: {exc}")
                if attempt < 3:
                    time.sleep(min(2 ** (attempt - 1), 6))
                    continue
                raise last_error from exc

            # Some models reject response_format. Retry once without it.
            if response.status_code == 400 and use_json_mode:
                use_json_mode = False
                last_error = OpenRouterError(
                    _error_message(response), status_code=response.status_code
                )
                continue

            if response.status_code == 429 or response.status_code >= 500:
                last_error = OpenRouterError(
                    _error_message(response), status_code=response.status_code
                )
                if attempt < 3:
                    retry_after = response.headers.get("Retry-After")
                    try:
                        delay = min(float(retry_after), 10.0) if retry_after else 2 ** attempt
                    except ValueError:
                        delay = 2 ** attempt
                    time.sleep(max(0.5, delay))
                    continue
                raise last_error

            if not response.ok:
                raise OpenRouterError(
                    _error_message(response), status_code=response.status_code
                )

            try:
                data = response.json()
            except ValueError as exc:
                raise OpenRouterError("OpenRouter returned a non-JSON response.") from exc

            choices = data.get("choices") or []
            if not choices:
                raise OpenRouterError("OpenRouter returned no completion choices.")

            choice = choices[0]
            message = choice.get("message") or {}
            content = message.get("content")

            if isinstance(content, list):
                # Some providers return content as an array of text parts.
                content = "".join(
                    part.get("text", "")
                    for part in content
                    if isinstance(part, dict) and part.get("type") in (None, "text")
                )

            if not isinstance(content, str) or not content.strip():
                reason = choice.get("finish_reason") or "unknown"
                raise OpenRouterError(
                    "The model returned an empty response "
                    f"(finish reason: {reason}). Try a different model."
                )

            return ModelResponse(
                content=content.strip(),
                usage=data.get("usage") or {},
                model=data.get("model") or payload["model"],
                finish_reason=choice.get("finish_reason"),
            )

        raise last_error or OpenRouterError("OpenRouter request failed.")


def _error_message(response: requests.Response) -> str:
    """Turn an OpenRouter error response into something useful for the UI."""

    detail = ""
    try:
        body = response.json()
        error = body.get("error") if isinstance(body, dict) else None
        if isinstance(error, dict):
            detail = str(error.get("message") or error.get("code") or "")
        elif error:
            detail = str(error)
        elif isinstance(body, dict):
            detail = str(body.get("message") or "")
    except ValueError:
        detail = (response.text or "").strip()

    detail = detail[:700]
    status = response.status_code

    if status == 401:
        return "OpenRouter rejected the API key. Check OPENROUTER_API_KEY in .env."
    if status == 402:
        return "OpenRouter reports insufficient credits for this request."
    if status == 404:
        return "The selected model was not found on OpenRouter. Check the model slug."
    if status == 429:
        return "OpenRouter rate-limited the request. Wait a moment and try again."
    if status >= 500:
        return f"OpenRouter is having trouble (HTTP {status}). Please retry."
    return f"OpenRouter error (HTTP {status}){': ' + detail if detail else '.'}"
