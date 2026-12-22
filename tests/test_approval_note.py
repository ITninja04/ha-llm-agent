"""A note typed next to Approve ("only until 10 pm") has to reach the model with the
tool's result. It used to be read and dropped: only a denial's note was passed on, while
the card offers an "Optional note for the AI" next to both buttons. These tests assert on
the messages the provider was sent and on the lines in the audit log."""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import async_mock_service

from custom_components.llm_agent.agent import MAX_TOOL_RESULT_CHARS, REPEAT_NOTE, Agent, ChatRun
from custom_components.llm_agent.tools import ToolError, ToolOutput
from custom_components.llm_agent.tools.states import CallService, GetEntities

from .test_agent import ScriptedProvider, reply_text, reply_tool
from .test_agentic import _light_on, _turn

NOTE = "only the kitchen, and off again at 10 pm"
TOLD = f"The user approved this action. Their note: {NOTE}"


def _approve(note: str):
    def on_event(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "approval":
            run.answer(event["call_id"], True, note)

    return on_event


def _sent(provider: ScriptedProvider, call: int = 1) -> str:
    """The newest tool result in the messages of the provider's nth model call."""
    message = provider.calls[call]["messages"][-1]
    assert message["role"] == "tool"
    return message["content"]


async def _audited(hass: HomeAssistant, agent: Agent, conv: dict[str, Any]) -> list[dict[str, Any]]:
    path = agent.snapshots.root / "audit.jsonl"
    text = await hass.async_add_executor_job(path.read_text, "utf-8")
    rows = [json.loads(line) for line in text.splitlines()]
    return [r for r in rows if r.get("conversation") == conv["id"]]


async def test_the_model_gets_the_note_after_a_successful_call(hass: HomeAssistant) -> None:
    lights = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("light.kitchen", "off")
    provider = ScriptedProvider([_light_on(), reply_text("Done.")])
    agent, conv, _ = await _turn(hass, provider, mode="ask_all", on_event=_approve(NOTE))
    assert len(lights) == 1
    assert _sent(provider).endswith(TOLD)
    assert _sent(provider) != TOLD  # the tool's own result is still there
    (row,) = await _audited(hass, agent, conv)
    assert (row["decision"], row["ok"], row["note"]) == ("approved", True, NOTE)


@pytest.mark.parametrize(
    ("error", "said"),
    [
        (ToolError("The lamp is offline"), "The lamp is offline"),
        (RuntimeError("boom"), "call_service failed: RuntimeError('boom')"),
    ],
)
async def test_the_model_gets_the_note_when_the_call_fails(
    hass: HomeAssistant, error: Exception, said: str
) -> None:
    hass.states.async_set("light.kitchen", "off")
    provider = ScriptedProvider([_light_on(), reply_text("It failed.")])
    with patch.object(CallService, "run", side_effect=error):
        agent, conv, _ = await _turn(hass, provider, mode="ask_all", on_event=_approve(NOTE))
    assert _sent(provider) == f"{said}\n\n{TOLD}"
    (row,) = await _audited(hass, agent, conv)
    assert (row["decision"], row["ok"], row["note"]) == ("approved", False, NOTE)


async def test_the_model_gets_the_note_when_the_targets_changed(hass: HomeAssistant) -> None:
    covers = async_mock_service(hass, "cover", "open_cover")
    hass.states.async_set("cover.blind", "closed")
    args = {"domain": "cover", "service": "open_cover", "target": {"entity_id": "all"}}
    provider = ScriptedProvider([reply_tool("c1", "call_service", args), reply_text("Ok.")])

    def approve_after_adding(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "approval":
            hass.states.async_set("cover.garage", "closed", {"device_class": "garage"})
            # the run must have started waiting, or its reach already includes the garage
            hass.loop.call_soon(run.answer, event["call_id"], True, NOTE)

    agent, conv, _ = await _turn(hass, provider, mode="ask_all", on_event=approve_after_adding)
    assert covers == []
    assert _sent(provider).startswith("What this action would affect changed")
    assert _sent(provider).endswith(TOLD)
    (row,) = await _audited(hass, agent, conv)
    assert (row["detail"], row["note"]) == ("targets changed", NOTE)


async def test_a_note_does_not_hide_that_a_read_was_repeated(hass: HomeAssistant) -> None:
    """An ask rule makes a read wait for approval too. Two identical results must still be
    recognised with a different note on each, and the second note must survive the text
    being replaced."""
    hass.states.async_set("sensor.t", "20")
    same = {"entity_ids": ["sensor.t"]}
    provider = ScriptedProvider(
        [
            reply_tool("c1", "get_entities", same),
            reply_tool("c2", "get_entities", same),
            reply_text("20."),
        ]
    )

    def approve(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "approval":
            run.answer(event["call_id"], True, f"note for {event['call_id']}")

    agent, _, _ = await _turn(hass, provider, on_event=approve, approval_rules="ask get_entities")
    said = "The user approved this action. Their note: note for"
    assert '"20"' in _sent(provider, 1) and _sent(provider, 1).endswith(f"{said} c1")
    assert _sent(provider, 2) == f"{REPEAT_NOTE}\n\n{said} c2"
    assert agent.store.turns.records[-1]["repeats"] == 1


async def test_a_result_that_is_cut_short_still_carries_the_note(hass: HomeAssistant) -> None:
    hass.states.async_set("sensor.t", "20")
    call = reply_tool("c1", "get_entities", {"entity_ids": ["sensor.t"]})
    provider = ScriptedProvider([call, reply_text("Long.")])
    huge = ToolOutput("x" * (MAX_TOOL_RESULT_CHARS + 1))
    with patch.object(GetEntities, "run", return_value=huge):
        await _turn(hass, provider, on_event=_approve(NOTE), approval_rules="ask get_entities")
    assert "truncated" in _sent(provider)
    assert _sent(provider).endswith(TOLD)


async def test_approving_without_a_note_adds_nothing(hass: HomeAssistant) -> None:
    """The card's own reason ("your rules ask for ...") must not be passed off as the
    person's words."""
    async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("light.kitchen", "off")
    provider = ScriptedProvider([_light_on(), reply_text("Done.")])
    agent, conv, events = await _turn(
        hass, provider, on_event=_approve(""), approval_rules="ask light.*"
    )
    (asked,) = [e for e in events if e["type"] == "approval"]
    assert "your rules ask for light.*" in asked["reason"]
    assert "approved this action" not in _sent(provider)
    assert "your rules" not in _sent(provider)
    (row,) = await _audited(hass, agent, conv)
    assert "note" not in row
