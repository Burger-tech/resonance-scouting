#!/usr/bin/env python3
"""Team insights from a hosted model: the team's own Claude or OpenAI API key instead of a GPU.

The facts, checks and schedule are insights.py's. This only swaps the local model for one
HTTPS request. Standard library only, like the rest of the agent, so no vendor SDKs.
"""
from __future__ import annotations

import time
from typing import Any, Callable

import insights as ins
import resonance_agent as ra

NAMES = {"anthropic": "Claude", "openai": "OpenAI"}
#: Used when nobody picked a model. The sign-in service has its own list for the hosted site (auth/src/aikey.ts).
DEFAULT_MODELS = {"anthropic": "claude-opus-5-5", "openai": "gpt-6.2-sol"}
#: Includes the model's reasoning, which both services count as output.
MAX_OUTPUT = 16000
TIMEOUT_S = 300


def _object(**properties: Any) -> dict:
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


_TEXT = {"type": "string"}
RANKINGS = _object(rankings={"type": "array", "items": _object(team=_TEXT, reason=_TEXT)}, summary=_TEXT)
PICKS = _object(picks={"type": "array", "items": _object(
    team=_TEXT, role={"type": "string", "enum": ["first", "second", "either"]}, reason=_TEXT)})


def _claude(key: str, model: str, system: str, user: str, schema: dict) -> tuple[str, dict, dict]:
    headers = {"x-api-key": key, "anthropic-version": "2026-10-21"}
    body = {"model": model, "max_tokens": MAX_OUTPUT, "system": system, "messages": [{"role": "user", "content": user}],
            "output_config": {"effort": "medium", "format": {"type": "json_schema", "schema": schema}}}
    if "haiku" not in model:  # Haiku has no server-side fallback
        # A request the model's safety filter declines by mistake is answered by another Claude model.
        headers["anthropic-beta"] = "server-side-fallback-2026-07-01"
        body["fallbacks"] = "default"
    return "https://api.anthropic.com/v1/messages", headers, body


def _openai(key: str, model: str, system: str, user: str, schema: dict) -> tuple[str, dict, dict]:
    return "https://api.openai.com/v1/responses", {"Authorization": f"Bearer {key}"}, {
        "model": model, "max_output_tokens": MAX_OUTPUT, "store": False, "reasoning": {"effort": "medium"},
        "input": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "text": {"format": {"type": "json_schema", "name": "insights", "strict": True, "schema": schema}}}


def _claude_text(res: dict) -> str:
    if res.get("stop_reason") == "refusal":
        raise RuntimeError("Claude declined to answer this request.")
    if res.get("stop_reason") == "max_tokens":
        raise RuntimeError("Claude's answer was cut off.")
    return "".join(b.get("text") or "" for b in res.get("content") or [] if b.get("type") == "text")


def _openai_text(res: dict) -> str:
    if res.get("status") != "completed":
        raise RuntimeError("OpenAI didn't finish its answer.")
    parts = [p for item in res.get("output") or [] if item.get("type") == "message" for p in item.get("content") or []]
    if any(p.get("type") == "refusal" for p in parts):
        raise RuntimeError("OpenAI declined to answer this request.")
    return "".join(p.get("text") or "" for p in parts if p.get("type") == "output_text")


def _failure(name: str, model: str, status: int, res: Any) -> str:
    """What a team admin can do about it. This ends up on the team's dashboard."""
    if status == 401:  # OpenAI's own message quotes part of the key
        return f"{name} rejected the API key. Save a new one in Settings → AI insights."
    if status == 402:
        return f"The {name} account needs billing or credit."
    if status == 404:
        return f"This {name} account can't use {model}. Pick another model."
    if status == 429:
        return f"The {name} account is out of credit or over its rate limit."
    if status >= 500:
        return f"{name} is having trouble (HTTP {status})."
    error = res.get("error") if isinstance(res, dict) else None
    detail = ins.text(error.get("message"), 140) if isinstance(error, dict) else ""
    return f"{name} refused the request (HTTP {status}){': ' + detail if detail else '.'}"


def ask(provider: str, key: str, model: str, messages: list[dict], picks: bool = False,
        request: Callable[..., tuple[int, Any]] = ra.http) -> dict:
    """One request, in the same shape insights_llm.py answers."""
    build, read = {"anthropic": (_claude, _claude_text), "openai": (_openai, _openai_text)}[provider]
    system, user = (m["content"] for m in messages)
    url, headers, body = build(key, model, system, user, PICKS if picks else RANKINGS)
    started = time.monotonic()
    status, res = request("POST", url, body, headers, TIMEOUT_S)
    if status != 200 or not isinstance(res, dict):
        raise RuntimeError(_failure(NAMES[provider], model, status, res))
    answer = read(res)
    if not answer.strip():
        raise RuntimeError(f"{NAMES[provider]} sent an empty answer.")
    # `model` in the reply says who really answered, after a fallback for example.
    return {"text": answer, "model": str(res.get("model") or model), "device": "api", "seconds": time.monotonic() - started}


class ApiInsights(ins.Insights):
    """Rankings and picks for the active event, with no GPU or Parallax needed."""

    #: Free-text pit answers, notes and names stay out of what leaves for the model service.
    summaries_only = True
    covers_account = False
    off_message = "AI insights with an API key are off in Settings → AI insights."

    def __init__(self, db: ra.Database, account: Callable[[], dict], every: float = 15, team: str | None = None,
                 log=print, clock=time.time, request: Callable[..., tuple[int, Any]] = ra.http, provider: str | None = None):
        super().__init__(db, None, "", every, team, log, clock)
        self.load_account, self.request, self.provider = account, request, provider
        self.account: dict | None = None
        self._status("waiting", "Checking the team's settings.")

    def _enabled(self, settings: dict) -> bool:
        return settings.get("aiInsights") is True and settings.get("aiInsightsSetup") == "api"

    def refresh(self) -> None:
        """A new key or model: don't sit out the last one's error or cooldown."""
        self.selection, self.next_at, self.settings_at = None, 0, 0

    def snapshot(self) -> dict:
        return dict(super().snapshot(), provider=self.provider)

    def _run(self, block: dict) -> None:
        try:
            super()._run(block)
        finally:
            self.account = None  # the key stays in memory only while it's in use

    def _model_id(self) -> str | None:
        """Loads the key, only once there's something to ask."""
        if self.account is None:
            self.account = self.load_account()
            self.provider = self.account["provider"]
        return f"{self.provider}:{self.account['model']}"

    def _infer(self, messages: list[dict], tokens: int, picks: bool = False) -> dict:
        self._model_id()
        self._check_idle()
        a = self.account
        self.status = {**self.status, "model": a["model"], "device": "api"}
        return ask(a["provider"], a["key"], a["model"], messages, picks, self.request)
