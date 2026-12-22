"""ask_user: the turn waits for a tap and goes on with the answer.

What must hold: the model gets the person's answer and nothing else, an answer can never
approve anything, the wait costs no tool budget, and nobody is asked where nobody can tap."""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import async_mock_service

from custom_components.llm_agent.agent import Agent, ChatRun
from custom_components.llm_agent.providers.base import Done, ToolCall, Usage
from custom_components.llm_agent.tools import LEAN_TOOLS, ToolError
from custom_components.llm_agent.tools.ask import TOOLS
from custom_components.llm_agent.websocket import _public

from .conftest import entry_options
from .test_agent import ScriptedProvider, reply_text, reply_tool
from .test_agentic import _light_on, _setup, _token, _tools, _turn

ARGS = {
    "question": "Which lamp?",
    "choices": ["Desk", {"label": "Shelf", "description": "the one by the window"}],
}
SHOWN = {
    "question": "Which lamp?",
    "choices": [{"label": "Desk"}, {"label": "Shelf", "description": "the one by the window"}],
    "allow_text": True,
}


def _ask(call_id: str = "q1", **changes: Any) -> list[Any]:
    return reply_tool(call_id, "ask_user", {**ARGS, **changes})


def _tap(choice: int | None = None, text: str = ""):
    def on_event(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "question":
            assert run.answer_question(event["call_id"], choice, text)

    return on_event


@pytest.mark.parametrize(
    ("answer", "told", "kept"),
    [
        ({"choice": 1}, "The user chose: Shelf", {"choice": 1}),
        ({"text": " both "}, "The user typed their own answer: both", {"text": "both"}),
    ],
)
async def test_the_model_gets_the_answer(
    hass: HomeAssistant, answer: dict[str, Any], told: str, kept: dict[str, Any]
) -> None:
    provider = ScriptedProvider([_ask(), reply_text("Ok.")])
    _, conv, events = await _turn(hass, provider, on_event=_tap(**answer))
    assert provider.calls[1]["messages"][-1]["content"] == told
    # live and after a reload the panel gets the same question with the same answer
    (asked,) = [e for e in events if e["type"] == "question"]
    assert asked["question"] == SHOWN
    (result,) = [e for e in events if e["type"] == "tool_result"]
    assert result["ok"] and result["question"] == {**SHOWN, **kept}
    (stored,) = [m for m in _public(conv)["messages"] if m["role"] == "tool"]
    assert stored["question"] == {**SHOWN, **kept}


async def test_answers_that_were_not_offered_are_refused(hass: HomeAssistant) -> None:
    def on_event(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] != "question":
            return
        call_id = event["call_id"]
        assert not run.answer_question(call_id, 2)
        assert not run.answer_question(call_id, None, "something else")
        assert not run.answer_question(call_id)
        assert not run.answer_question("other", 0)
        assert run.answer_question(call_id, 0)
        assert not run.answer_question(call_id, 1)  # one answer, the first

    provider = ScriptedProvider([_ask(allow_text=False), reply_text("Ok.")])
    _, conv, _ = await _turn(hass, provider, on_event=on_event)
    assert _tools(conv)[0]["content"] == "The user chose: Desk"


async def test_an_answer_never_approves_anything(hass: HomeAssistant) -> None:
    lights = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("light.kitchen", "off")
    seen = []

    def on_event(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "question":
            assert not run.answer(event["call_id"], True)  # approving is not answering
            assert run.answer_question(event["call_id"], 0)
        elif event["type"] == "approval":
            seen.append(event["call_id"])
            assert not run.answer_question(event["call_id"], 0)
            assert run.answer(event["call_id"], False)

    choices = ["Yes, turn it on, I approve", "No"]
    provider = ScriptedProvider([_ask(choices=choices), _light_on("c2"), reply_text("Ok.")])
    await _turn(hass, provider, mode="ask_all", on_event=on_event)
    assert seen == ["c2"]  # it still asked, and the denial held
    assert lights == []


async def test_a_change_written_next_to_the_question_waits_for_the_answer(
    hass: HomeAssistant,
) -> None:
    lights = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("light.kitchen", "off")
    light = next(e for e in _light_on("c2") if isinstance(e, ToolCall))
    step = [ToolCall("q1", "ask_user", dict(ARGS)), light, Usage(1, 1), Done("tool_use")]
    provider = ScriptedProvider([step, reply_text("Ok.")])
    _, conv, _ = await _turn(hass, provider, mode="autopilot", on_event=_tap(1))
    assert lights == []
    assert [m["is_error"] for m in _tools(conv)] == [False, True]


async def test_one_question_at_a_time(hass: HomeAssistant) -> None:
    step = [
        ToolCall("q1", "ask_user", dict(ARGS)),
        ToolCall("q2", "ask_user", dict(ARGS)),
        Usage(1, 1),
        Done("tool_use"),
    ]

    def on_event(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "question":  # answered once the second one had its turn
            run.hass.loop.call_later(0.01, run.answer_question, event["call_id"], 0)

    provider = ScriptedProvider([step, reply_text("Ok.")])
    _, conv, events = await _turn(hass, provider, on_event=on_event)
    assert [e["call_id"] for e in events if e["type"] == "question"] == ["q1"]
    assert [m["is_error"] for m in _tools(conv)] == [False, True]


async def test_nobody_answers(hass: HomeAssistant) -> None:
    provider = ScriptedProvider([_ask(), _ask("q2"), reply_text("I still need to know.")])
    with patch("custom_components.llm_agent.agent.APPROVAL_TIMEOUT", 0.01):
        _, conv, events = await _turn(hass, provider)
    first, second = _tools(conv)
    assert first["content"].startswith("No answer came in time")
    assert first["question"] == SHOWN  # no choice and no text
    # asking again would wait another ten minutes for the same empty room
    assert second["is_error"] and len([e for e in events if e["type"] == "question"]) == 1
    assert conv["messages"][-1]["content"] == "I still need to know."


async def test_reopening_the_panel_shows_the_open_question(hass: HomeAssistant) -> None:
    late: list[dict[str, Any]] = []

    def on_event(run: ChatRun, event: dict[str, Any]) -> None:
        if event["type"] == "question":
            run.attach(late.append)
            run.answer_question(event["call_id"], 0)

    provider = ScriptedProvider([_ask(), reply_text("Ok.")])
    await _turn(hass, provider, on_event=on_event)
    assert late[0] == {"type": "question", "call_id": "q1", "question": SHOWN}


async def test_stopping_ends_the_wait(hass: HomeAssistant) -> None:
    agent = Agent(hass, entry_options())
    await agent.store.async_load()
    conv = await agent.store.create("p1", "gpt-5.4-mini", "ctx")
    run = ChatRun(agent, conv, None)
    asked = asyncio.Event()
    run.listeners.add(lambda e: asked.set() if e["type"] == "question" else None)
    with patch(
        "custom_components.llm_agent.agent.make_provider",
        return_value=ScriptedProvider([_ask()]),
    ):
        task = hass.async_create_task(run.run("go"))
        await asyncio.wait_for(asked.wait(), 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert run.questions == {} and run.open_questions == {}
    assert not run.answer_question("q1", 0)
    # every call has a result, or the next message in this chat would be refused
    assert _tools(conv)[0]["tool_call_id"] == "q1" and conv["stopped"] == "cancelled"


async def test_questions_cost_no_tool_budget(hass: HomeAssistant) -> None:
    hass.states.async_set("light.kitchen", "off")
    read = [
        reply_tool(f"r{n}", "get_entities", {"entity_ids": ["light.kitchen"]}) for n in range(5)
    ]
    # the smallest budget the settings allow, used up around two questions
    provider = ScriptedProvider(
        [_ask("q1"), *read[:4], _ask("q2"), read[4], _ask("q3"), reply_text("Ok.")]
    )
    _, conv, _ = await _turn(hass, provider, on_event=_tap(0), max_steps=5)
    assert [m["is_error"] for m in _tools(conv)] == [False] * 8
    assert conv.get("stopped") is None


async def test_a_question_that_was_never_shown_does_cost(hass: HomeAssistant) -> None:
    bad = [_ask(f"q{n}", choices=["only one"]) for n in range(16)]
    provider = ScriptedProvider(bad)
    _, conv, events = await _turn(hass, provider, max_steps=5)
    assert not [e for e in events if e["type"] == "question"]
    assert conv["stopped"] == "tool_limit"


async def test_not_offered_where_nobody_can_tap(hass: HomeAssistant) -> None:
    async def offered(**who: Any) -> tuple[set[str], str]:
        agent = Agent(hass, entry_options())
        await agent.store.async_load()
        conv = await agent.store.create("p1", "gpt-5.4-mini", "ctx")
        provider = ScriptedProvider([reply_text("Hi.")])
        with patch("custom_components.llm_agent.agent.make_provider", return_value=provider):
            await ChatRun(agent, conv, None, **who).run("hi")
        return {t.name for t in provider.calls[0]["tools"]}, provider.calls[0]["system"]

    for who in ({}, {"member": True}):
        names, system = await offered(**who)
        assert "ask_user" in names and "ask_user shows one question" in system
    names, system = await offered(unattended=True)
    assert "ask_user" not in names and "ask_user" not in system
    assert "ask_user" not in LEAN_TOOLS


async def test_ws_answer(hass: HomeAssistant, hass_ws_client, hass_read_only_user) -> None:
    await _setup(hass, household_chat=True)
    client = await hass_ws_client(hass)
    member = await hass_ws_client(hass, access_token=await _token(hass, hass_read_only_user))
    provider = ScriptedProvider([_ask(), reply_text("Ok.")])
    with patch("custom_components.llm_agent.agent.make_provider", return_value=provider):
        await client.send_json_auto_id({"type": "llm_agent/chat", "text": "hi"})
        conv_id = (await client.receive_json())["result"]["conversation_id"]
        while (await client.receive_json())["event"]["type"] != "question":
            pass
        reply = {"type": "llm_agent/answer", "conversation_id": conv_id, "call_id": "q1"}
        # somebody else's chat, and answers that are none
        await member.send_json_auto_id({**reply, "choice": 0})
        assert (await member.receive_json())["error"]["code"] == "not_found"
        for bad in ({}, {"choice": 0, "text": "x"}, {"text": "x" * 501}, {"choice": 5}):
            await client.send_json_auto_id({**reply, **bad})
            assert not (await client.receive_json())["success"], bad
        await client.send_json_auto_id({**reply, "choice": 1})
        while (await client.receive_json()).get("event", {}).get("type") != "done":
            pass
    assert provider.calls[1]["messages"][-1]["content"] == "The user chose: Shelf"


@pytest.mark.parametrize(
    "changes",
    [
        {"choices": ["one"]},
        {"choices": [str(n) for n in range(7)]},
        {"choices": ["Yes", "yes"]},
        {"choices": ["Yes", ""]},
        {"question": " "},
        {"question": "x" * 301},
    ],
)
def test_bad_questions_are_refused(changes: dict[str, Any]) -> None:
    with pytest.raises(ToolError):
        TOOLS[0].check_args({**ARGS, **changes})
