"""Retry with another model: that turn uses it, and the chat keeps its own."""

from __future__ import annotations

from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import async_mock_service

from custom_components.llm_agent.const import DOMAIN

from .conftest import PROVIDER
from .test_agent import ScriptedProvider, reply_text
from .test_agentic import _light_on, _turn
from .test_household import _token
from .test_init import _setup

TWO = {**PROVIDER, "id": "p2", "name": "Two", "default_model": "two-model"}


async def _chat(client: Any, **msg: Any) -> str:
    await client.send_json_auto_id({"type": "llm_agent/chat", **msg})
    conv_id = (await client.receive_json())["result"]["conversation_id"]
    while (await client.receive_json())["event"]["type"] != "done":
        pass
    return conv_id


async def test_another_model_is_for_one_retry_only(hass: HomeAssistant, hass_ws_client) -> None:
    await _setup(hass, providers=[dict(PROVIDER), TWO])
    client = await hass_ws_client(hass)
    provider = ScriptedProvider([reply_text(t) for t in "abcd"])
    used: list[str] = []

    def make(_session: Any, pconf: Any) -> ScriptedProvider:
        used.append(pconf.id)
        return provider

    with patch("custom_components.llm_agent.agent.make_provider", side_effect=make):
        conv_id = await _chat(client, text="hi", provider_id="p1", model="own")
        again = {"text": "hi", "conversation_id": conv_id, "rewind": True, "once": True}
        await _chat(client, **again, provider_id="p2", model="big")
        await _chat(client, **again, provider_id="p2")  # that provider's default
        conv = await hass.data[DOMAIN].store.get(conv_id)
        assert (conv["provider_id"], conv["model"]) == ("p1", "own")
        await _chat(client, text="next", conversation_id=conv_id)
    assert [c["model"] for c in provider.calls] == ["own", "big", "two-model", "own"]
    assert used == ["p1", "p2", "p2", "p1"]
    assert [m["content"] for m in conv["messages"] if m["role"] == "assistant"] == ["c", "d"]


async def test_a_member_cannot_pick_a_model_for_a_retry(
    hass: HomeAssistant, hass_ws_client, hass_read_only_user
) -> None:
    await _setup(hass, household_chat=True, providers=[dict(PROVIDER), TWO])
    member = await hass_ws_client(hass, access_token=await _token(hass, hass_read_only_user))
    provider = ScriptedProvider([reply_text("a"), reply_text("b")])
    with patch("custom_components.llm_agent.agent.make_provider", return_value=provider):
        conv_id = await _chat(member, text="hi")
        await _chat(
            member,
            text="hi",
            conversation_id=conv_id,
            rewind=True,
            once=True,
            provider_id="p2",
            model="big",
        )
    assert {c["model"] for c in provider.calls} == {PROVIDER["default_model"]}


async def test_the_panel_is_told_what_changed_something(hass: HomeAssistant) -> None:
    async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("light.kitchen", "off")

    async def results(mode: str, allow: bool) -> list[bool]:
        def answer(run: Any, event: dict[str, Any]) -> None:
            if event["type"] == "approval":
                run.answer(event["call_id"], allow)

        provider = ScriptedProvider([_light_on(), reply_text("Done.")])
        _, _, events = await _turn(hass, provider, mode=mode, on_event=answer)
        return [e["changed"] for e in events if e["type"] == "tool_result"]

    assert await results("accept_edits", True) == [True]
    assert await results("accept_edits", False) == [False]  # denied, so nothing happened
    assert await results("read_only", True) == [False]
