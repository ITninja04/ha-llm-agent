"""Saved prompts: each person's own, kept over a restart, and never anybody else's."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
import pytest

from custom_components.llm_agent.const import PROMPTS_MAX
from custom_components.llm_agent.store import ConversationStore, Refused

from .test_agentic import _setup, _token


async def test_ws_prompts_belong_to_one_person(
    hass: HomeAssistant, hass_ws_client, hass_read_only_user
) -> None:
    await _setup(hass, household_chat=True)
    admin = await hass_ws_client(hass)
    member = await hass_ws_client(hass, access_token=await _token(hass, hass_read_only_user))

    async def call(client: Any, what: str = "", **msg: Any) -> dict[str, Any]:
        await client.send_json_auto_id({"type": f"llm_agent/prompts{what}", **msg})
        return await client.receive_json()

    (mine,) = (await call(admin, "/save", name=" Night \n check ", text=" Is it locked? "))[
        "result"
    ]
    assert (mine["name"], mine["text"]) == ("Night check", "Is it locked?")
    assert (await call(member))["result"] == []
    # a member has their own, and an id of somebody else's is not theirs to change
    (await call(member, "/save", name="Night check", text="Mine"))["result"]
    other = await call(member, "/save", prompt_id=mine["id"], name="x", text="x")
    assert other["error"]["code"] == "refused"
    assert len((await call(member, "/delete", prompt_id=mine["id"]))["result"]) == 1

    (changed,) = (await call(admin, "/save", prompt_id=mine["id"], name="Night", text="All off?"))[
        "result"
    ]
    assert changed == {"id": mine["id"], "name": "Night", "text": "All off?"}
    assert (await call(admin, "/save", name="night", text="again"))["error"]["code"] == "refused"
    assert (await call(admin, "/save", name="  ", text="x"))["error"]["code"] == "refused"
    assert not (await call(admin, "/save", name="Long", text="x" * 4001))["success"]
    assert (await call(admin, "/delete", prompt_id=mine["id"]))["result"] == []


async def test_ws_prompts_need_household_chat(
    hass: HomeAssistant, hass_ws_client, hass_read_only_user
) -> None:
    await _setup(hass, household_chat=False)
    member = await hass_ws_client(hass, access_token=await _token(hass, hass_read_only_user))
    for msg in (
        {"type": "llm_agent/prompts"},
        {"type": "llm_agent/prompts/save", "name": "x", "text": "x"},
        {"type": "llm_agent/prompts/delete", "prompt_id": "x"},
    ):
        await member.send_json_auto_id(msg)
        assert (await member.receive_json())["error"]["code"] == "unauthorized"


async def test_prompts_are_kept_and_counted(hass: HomeAssistant) -> None:
    store = ConversationStore(hass)
    await store.async_load()
    for n in range(PROMPTS_MAX):
        store.prompts.save("u1", None, f"p{n}", "text")
    with pytest.raises(Refused, match="delete one first"):
        store.prompts.save("u1", None, "one more", "text")
    store.prompts.save("u1", store.prompts.list("u1")[0]["id"], "renamed", "text")
    await store.flush()
    again = ConversationStore(hass)
    await again.async_load()
    assert again.prompts.list("u1") == store.prompts.list("u1")
    assert again.prompts.list("u1")[0]["name"] == "renamed" and again.prompts.list("u2") == []
