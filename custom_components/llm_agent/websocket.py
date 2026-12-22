"""WebSocket API used by the panel.

Admins may use every command. With household chat on, other users may chat too: each
sees only their own chats, and settings, notes, models and undo stay admin-only. The
panel route itself is not access-controlled by Home Assistant, so these checks are the
real security boundary.
"""

from __future__ import annotations

import base64
import binascii
from collections.abc import Callable
from datetime import date, timedelta
from functools import partial, wraps
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import Unauthorized
import probatio as vol

from . import history
from .agent import (
    STOP_TEXT,
    Agent,
    ChatRun,
    Emit,
    _today,
    home_context,
    rewind_last_turn,
    rewind_to,
    set_chat_mode,
)
from .attachments import MAX_FILE_BYTES, MAX_FILES, MAX_TEXT_CHARS, AttachmentError, prepare
from .const import (
    CHAT_MODES,
    CONF_APPROVAL_MODE,
    CONF_DAILY_CAP,
    CONF_HOME_SUMMARY,
    CONF_HOUSEHOLD,
    CONF_PROTECT_SENSITIVE,
    DOMAIN,
    KNOWLEDGE_BODY_MAX,
    KNOWLEDGE_INDEX_MAX,
    MODE_YOLO,
    NOTE_MAX,
    NOTES_MAX,
    PROMPT_NAME_MAX,
    PROMPT_TEXT_MAX,
    setting,
)
from .page import PAGE_SCHEMA, PageError, check as check_page
from .providers.models import PROVIDER_NAMES, suggestions
from .store import Refused, Viewer
from .tools import ToolContext, ToolError
from .tools.ask import MAX_ANSWER
from .tools.camera import IMAGE_TYPES, MAX_IMAGE_BYTES
from .tools.system import AlreadyUndone, restore_snapshot

VERSION_KEY = "version"


def _agent(hass: HomeAssistant) -> Agent | None:
    return hass.data.get(DOMAIN)


def _viewer(hass: HomeAssistant, connection: websocket_api.ActiveConnection) -> Viewer | None:
    """Who may use the chat commands: admins, and other users when household chat is on."""
    user = connection.user
    if user.is_admin:
        return Viewer(user.id, True)
    agent = _agent(hass)
    if agent is not None and setting(agent.options, CONF_HOUSEHOLD):
        return Viewer(user.id, False)
    return None


def _household(func: Callable[..., Any]) -> Callable[..., Any]:
    """Like require_admin, but also lets household members in when that is on."""

    @wraps(func)
    def check(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
    ) -> Any:
        if _viewer(hass, connection) is None:
            raise Unauthorized
        return func(hass, connection, msg)

    return check


@callback
def async_register(hass: HomeAssistant) -> None:
    for handler in (
        ws_info,
        ws_my_default,
        ws_home_notes,
        ws_home_notes_save,
        ws_home_notes_delete,
        ws_prompts,
        ws_prompts_save,
        ws_prompts_delete,
        ws_models,
        ws_list,
        ws_search,
        ws_get,
        ws_delete,
        ws_rename,
        ws_set_mode,
        ws_truncate,
        ws_chat,
        ws_attach,
        ws_approve,
        ws_answer,
        ws_cancel,
        ws_undo,
        ws_changes,
        ws_usage,
        ws_balance,
        ws_turn_log,
    ):
        websocket_api.async_register_command(hass, handler)


def _not_ready(connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    connection.send_error(msg["id"], "not_ready", "LLM Agent is not set up")


@websocket_api.websocket_command({vol.Required("type"): "llm_agent/info"})
@_household
@callback
def ws_info(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    viewer = _viewer(hass, connection)
    admin = viewer is not None and viewer.is_admin
    connection.send_result(
        msg["id"],
        {
            "version": hass.data.get(f"{DOMAIN}_{VERSION_KEY}"),
            "is_admin": admin,
            "household": bool(setting(agent.options, CONF_HOUSEHOLD)),
            "approval_mode": agent.options.get(CONF_APPROVAL_MODE),
            "providers": [
                {
                    "id": p.id,
                    "type": p.type,
                    "name": p.name,
                    "type_name": PROVIDER_NAMES.get(p.type, p.type),
                    "default_model": p.default_model,
                    "models": suggestions(p.type),
                }
                for p in agent.providers()
            ],
            "running": [c for c, run in agent.runs.items() if viewer and viewer.sees(run.conv)],
            "my_default": agent.store.user_default(connection.user.id),
            # how many turns the turn log holds, for its download button (admins only)
            **(
                {
                    "turn_log": {
                        "enabled": agent.store.turns.enabled,
                        "count": len(agent.store.turns.records),
                        "bytes": agent.store.turns.size(),
                    }
                }
                if admin
                else {}
            ),
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/my_default",
        # null clears it, so new chats use the provider's default again
        vol.Required("provider_id"): vol.Any(str, None),
        vol.Optional("model", default=""): vol.All(str, vol.Length(max=200)),
    }
)
@websocket_api.require_admin
@callback
def ws_my_default(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Set the current user's default provider and model for new chats."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    provider_id = msg["provider_id"]
    if provider_id and provider_id not in {p.id for p in agent.providers()}:
        connection.send_error(msg["id"], "not_found", "Unknown provider")
        return
    agent.store.set_user_default(connection.user.id, provider_id, msg["model"].strip())
    connection.send_result(msg["id"], {"my_default": agent.store.user_default(connection.user.id)})


@websocket_api.websocket_command({vol.Required("type"): "llm_agent/prompts"})
@_household
@callback
def ws_prompts(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The person's own saved prompts, for the "/" menu. Never anybody else's."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    connection.send_result(msg["id"], agent.store.prompts.list(connection.user.id))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/prompts/save",
        vol.Optional("prompt_id"): str,
        vol.Required("name"): vol.All(str, vol.Length(max=PROMPT_NAME_MAX)),
        vol.Required("text"): vol.All(str, vol.Length(max=PROMPT_TEXT_MAX)),
    }
)
@_household
@callback
def ws_prompts_save(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Add (no id) or change one, and send the whole list back."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    prompts = agent.store.prompts
    try:
        prompts.save(connection.user.id, msg.get("prompt_id"), msg["name"], msg["text"])
    except Refused as err:
        connection.send_error(msg["id"], "refused", str(err))
        return
    connection.send_result(msg["id"], prompts.list(connection.user.id))


@websocket_api.websocket_command(
    {vol.Required("type"): "llm_agent/prompts/delete", vol.Required("prompt_id"): str}
)
@_household
@callback
def ws_prompts_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    agent.store.prompts.remove(connection.user.id, msg["prompt_id"])
    connection.send_result(msg["id"], agent.store.prompts.list(connection.user.id))


def _home_notes(agent: Agent) -> dict[str, Any]:
    """Everything the panel's Notes view shows, sent again after each change so the view
    never has to work out the new room left itself."""
    home = agent.store.home
    return {
        "notes": home.notes,
        "knowledge": home.knowledge,
        "room": home.room(),
        "notes_max": NOTES_MAX,
        "note_max": NOTE_MAX,
        "index_room": home.index_room(),
        "index_max": KNOWLEDGE_INDEX_MAX,
    }


@websocket_api.websocket_command({vol.Required("type"): "llm_agent/home_notes"})
@websocket_api.require_admin
@callback
def ws_home_notes(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The home notes and knowledge base, bodies included. Admin only, like the prompt
    they go into."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    connection.send_result(msg["id"], _home_notes(agent))


_KIND = vol.In(["note", "knowledge"])
# A save or delete names the version the editor started from (the item's "updated"); a
# change over a newer version (an approved AI suggestion, another window) is refused.
_BASE = vol.Any(float, int)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/home_notes/save",
        vol.Required("kind"): _KIND,
        vol.Optional("item_id"): str,
        vol.Optional("base"): _BASE,
        vol.Optional("enabled"): bool,
        # Lengths are checked by the store with a message that says what is left; these
        # only stop an absurd message from being processed at all.
        vol.Optional("text"): vol.All(str, vol.Length(max=NOTE_MAX * 4)),
        vol.Optional("title"): vol.All(str, vol.Length(max=1000)),
        vol.Optional("summary"): vol.All(str, vol.Length(max=1000)),
        vol.Optional("body"): vol.All(str, vol.Length(max=KNOWLEDGE_BODY_MAX * 2)),
    }
)
@websocket_api.require_admin
@callback
def ws_home_notes_save(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Add (no id) or change a note or knowledge entry, as edited in the panel."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    home = agent.store.home
    if _stale(connection, msg, agent):
        return
    who = {"by": "person", "user_id": connection.user.id}
    try:
        if msg["kind"] == "note":
            home.save_note(msg.get("item_id"), msg.get("text"), msg.get("enabled"), **who)
        else:
            home.save_entry(
                msg.get("item_id"),
                msg.get("title"),
                msg.get("summary"),
                msg.get("body"),
                msg.get("enabled"),
                **who,
            )
    except Refused as err:
        connection.send_error(msg["id"], "refused", str(err))
        return
    connection.send_result(msg["id"], _home_notes(agent))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/home_notes/delete",
        vol.Required("kind"): _KIND,
        vol.Required("item_id"): str,
        vol.Optional("base"): _BASE,
    }
)
@websocket_api.require_admin
@callback
def ws_home_notes_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    if _stale(connection, msg, agent):
        return
    home = agent.store.home
    try:
        if msg["kind"] == "note":
            home.remove_note(msg["item_id"])
        else:
            home.remove_entry(msg["item_id"])
    except Refused as err:
        connection.send_error(msg["id"], "refused", str(err))
        return
    connection.send_result(msg["id"], _home_notes(agent))


def _stale(connection: websocket_api.ActiveConnection, msg: dict[str, Any], agent: Agent) -> bool:
    """Refuse a change made from an outdated copy, and say so. True when refused."""
    if "base" not in msg or not msg.get("item_id"):
        return False
    home = agent.store.home
    item = home.note(msg["item_id"]) if msg["kind"] == "note" else home.entry(msg["item_id"])
    if item is not None and item.get("updated") == msg["base"]:
        return False
    connection.send_error(
        msg["id"],
        "changed",
        "This was changed or removed elsewhere since the view loaded it. The view now "
        "shows the current version.",
    )
    return True


@websocket_api.websocket_command(
    {vol.Required("type"): "llm_agent/models", vol.Required("provider_id"): str}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_models(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    models, error = await agent.models(msg["provider_id"])
    connection.send_result(msg["id"], {"models": models, "error": error})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/conversations/search",
        vol.Required("query"): vol.All(str, vol.Length(max=200)),
    }
)
@_household
@websocket_api.async_response
async def ws_search(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    found = await agent.store.search(msg["query"], viewer=_viewer(hass, connection))
    connection.send_result(msg["id"], {"conversations": found})


@websocket_api.websocket_command({vol.Required("type"): "llm_agent/conversations/list"})
@_household
@callback
def ws_list(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    connection.send_result(msg["id"], agent.store.list(_viewer(hass, connection)))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/conversations/get",
        vol.Required("conversation_id"): str,
    }
)
@_household
@websocket_api.async_response
async def ws_get(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    conv = await _own(hass, connection, msg["conversation_id"])
    if conv is None:
        connection.send_error(msg["id"], "not_found", "Conversation not found")
        return
    connection.send_result(msg["id"], _public(conv))


async def _own(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, conv_id: str
) -> dict[str, Any] | None:
    """The conversation, if this user may see it."""
    agent = _agent(hass)
    viewer = _viewer(hass, connection)
    if agent is None or viewer is None:
        return None
    conv = await agent.store.get(conv_id)
    return conv if viewer.sees(conv) else None


def _notes(msg: dict[str, Any]) -> list[dict[str, Any]]:
    """The Manager notes on a stored message, as the panel draws them: the line, the
    detail and whether it may be folded away, as in the live notice."""
    return [
        {"text": r["text"], "detail": r["detail"], "quiet": not r.get("steer")}
        for r in msg["manager"]
    ]


def _public(conv: dict[str, Any]) -> dict[str, Any]:
    """Conversation as the panel needs it: no raw provider blocks or context."""
    messages = []
    for m in conv["messages"]:
        if m["role"] == "user":
            item = {"role": "user", "content": m.get("display", m["content"])}
            if m.get("photos"):
                item["photos"] = m["photos"]
            if m.get("files"):
                item["files"] = m["files"]
            if m.get("page_label"):
                # what the model was told the person was looking at, under the message
                item["page"] = m["page_label"]
            messages.append(item)
        elif m["role"] == "assistant":
            messages.append(
                {
                    "role": "assistant",
                    "content": m.get("content", ""),
                    "tool_calls": m.get("tool_calls", []),
                    **({"manager": _notes(m)} if m.get("manager") else {}),
                }
            )
        else:
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": m["tool_call_id"],
                    "name": m["name"],
                    "ok": not m.get("is_error"),
                    "summary": m.get("summary", ""),
                    "snapshot_id": m.get("snapshot_id"),
                    "undone": m.get("undone", False),
                    "decision": m.get("decision"),
                    "review": m.get("review"),
                    "preview": m["content"][:1500],
                    **({"question": m["question"]} if m.get("question") else {}),
                    **({"sources": m["sources"]} if m.get("sources") else {}),
                    **({"manager": _notes(m)} if m.get("manager") else {}),
                }
            )
    return {
        "id": conv["id"],
        "title": conv["title"],
        "provider_id": conv["provider_id"],
        "model": conv["model"],
        # None for a chat from before modes were per chat: it follows the Settings mode
        "mode": conv.get("mode"),
        "mode_before_plan": conv.get("mode_before_plan"),
        "usage": conv["usage"],
        "stopped": conv.get("stopped"),
        "stopped_text": STOP_TEXT.get(conv.get("stopped") or ""),
        "messages": messages,
    }


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/conversations/delete",
        vol.Required("conversation_id"): str,
    }
)
@_household
@websocket_api.async_response
async def ws_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    if await _own(hass, connection, msg["conversation_id"]) is None:
        connection.send_error(msg["id"], "not_found", "Conversation not found")
        return
    if (run := agent.runs.get(msg["conversation_id"])) and run.task:
        run.task.cancel()
    await agent.store.delete(msg["conversation_id"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/conversations/rename",
        vol.Required("conversation_id"): str,
        vol.Required("title"): str,
    }
)
@_household
@websocket_api.async_response
async def ws_rename(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    if await _own(hass, connection, msg["conversation_id"]) is None:
        connection.send_error(msg["id"], "not_found", "Conversation not found")
        return
    await agent.store.rename(msg["conversation_id"], msg["title"])
    connection.send_result(msg["id"])


def _mode_refused(connection: websocket_api.ActiveConnection, mode: str | None) -> str | None:
    """Why this user may not pick `mode`, or None. YOLO drops the guard against web
    content steering the model, so only an admin may choose it; any other mode a member
    picks is run as Ask for risky at most (agent.chat_mode)."""
    if mode == MODE_YOLO and not connection.user.is_admin:
        return "Only an admin can switch a chat to YOLO"
    return None


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/conversations/mode",
        vol.Required("conversation_id"): str,
        vol.Required("mode"): vol.In(CHAT_MODES),
    }
)
@_household
@websocket_api.async_response
async def ws_set_mode(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Switch a saved chat's approval mode, from the composer's mode picker."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    if why := _mode_refused(connection, msg["mode"]):
        connection.send_error(msg["id"], "not_allowed", why)
        return
    conv = await _own(hass, connection, msg["conversation_id"])
    if conv is None:
        connection.send_error(msg["id"], "not_found", "Conversation not found")
        return
    if conv["id"] in agent.runs:
        # the running turn reads the mode for each call, so a switch would change the
        # rules halfway through what the person already saw start
        connection.send_error(msg["id"], "busy", "Wait for the reply to finish first")
        return
    set_chat_mode(conv, msg["mode"])
    agent.store.save(conv)
    connection.send_result(
        msg["id"], {"mode": conv["mode"], "mode_before_plan": conv.get("mode_before_plan")}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/conversations/truncate",
        vol.Required("conversation_id"): str,
        # Which user message to drop, counting user messages from 0; it goes with
        # everything after it.
        vol.Required("index"): vol.All(int, vol.Range(min=0)),
    }
)
@_household
@websocket_api.async_response
async def ws_truncate(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Cut a conversation at one of the user's messages, for editing an earlier message.

    Only the saved chat changes. Device changes, undo snapshots and the audit log stay as
    they are: what the dropped turns did really happened, so the model is told about it
    with the next message instead of being left to redo it.
    """
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    conv = await _own(hass, connection, msg["conversation_id"])
    if conv is None:
        connection.send_error(msg["id"], "not_found", "Conversation not found")
        return
    if conv["id"] in agent.runs:
        # the running turn would keep appending to the list being cut
        connection.send_error(msg["id"], "busy", "Stop the reply before editing a message")
        return
    if msg["index"] >= sum(1 for m in conv["messages"] if m["role"] == "user"):
        connection.send_error(msg["id"], "not_found", "That message is no longer in the chat")
        return
    note = rewind_to(conv, msg["index"])
    if note:
        # kept on the chat until the next message, which carries it to the model
        conv["rewind_note"] = conv.get("rewind_note", "") + note
    conv.pop("stopped", None)
    agent.store.save(conv)
    connection.send_result(msg["id"])


MAX_PHOTOS = 3
_SIGNATURES = {
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/gif": (b"GIF87a", b"GIF89a"),
}


def _looks_like(raw: bytes, media_type: str) -> bool:
    if media_type == "image/webp":
        return raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    return raw.startswith(_SIGNATURES[media_type])


def _photo(value: Any) -> dict[str, str]:
    """A photo from the panel: a known picture type, valid base64, not too large."""
    if not isinstance(value, dict) or set(value) != {"media_type", "data"}:
        raise vol.Invalid("a photo needs media_type and data")
    if value["media_type"] not in IMAGE_TYPES:
        raise vol.Invalid("photos must be JPEG, PNG, WebP or GIF")
    data = value["data"]
    if not isinstance(data, str) or len(data) > MAX_IMAGE_BYTES * 4 // 3 + 4:
        raise vol.Invalid("the photo is too large")
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as err:
        raise vol.Invalid("the photo is not valid base64") from err
    if not _looks_like(raw, value["media_type"]):
        raise vol.Invalid("the photo is not a picture of that type")
    return {"media_type": value["media_type"], "data": data}


def _file(value: Any) -> dict[str, str]:
    """A file from the panel. Only the shape and size are checked here; what the bytes
    are is decided from the bytes themselves in attachments.prepare, never from the
    browser's guess at a media type."""
    if not isinstance(value, dict) or not {"name", "data"} <= set(value) <= {
        "name",
        "data",
        "media_type",
    }:
        raise vol.Invalid("a file needs name and data")
    name, data = value["name"], value["data"]
    if not isinstance(name, str) or not 0 < len(name) <= 255:
        raise vol.Invalid("a file needs a name")
    if not isinstance(data, str) or len(data) > MAX_FILE_BYTES * 4 // 3 + 4:
        raise vol.Invalid(f"{name} is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
    return {"name": name, "data": data}


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/chat",
        vol.Optional("conversation_id"): vol.Any(str, None),
        vol.Required("text"): vol.All(str, vol.Length(min=1, max=100000), vol.Match(r"[\s\S]*\S")),
        vol.Optional("provider_id"): str,
        vol.Optional("model"): str,
        # Use that provider and model for this turn only, and leave the chat's as they are.
        vol.Optional("once", default=False): bool,
        # The chat's approval mode from the composer's picker; kept on the chat.
        vol.Optional("mode"): vol.In(CHAT_MODES),
        # Replace the last user message (edit and resend, or retry with the same text).
        vol.Optional("rewind", default=False): bool,
        # Run this one turn even though today's spend is past the daily cap.
        vol.Optional("over_cap", default=False): bool,
        # Photos for this message, for models that can see images.
        vol.Optional("images", default=list): vol.All([_photo], vol.Length(max=MAX_PHOTOS)),
        # Other files (text, logs, configs, PDFs, zip and gzip archives); see attachments.py.
        vol.Optional("files", default=list): vol.All([_file], vol.Length(max=MAX_FILES)),
        # The page the person is looking at, from the floating chat; see page.py.
        vol.Optional("page"): PAGE_SCHEMA,
        # The panel's language (the user's profile setting), for replies
        vol.Optional("language"): vol.All(
            str, vol.Match(r"^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$")
        ),
    }
)
@_household
@websocket_api.async_response
async def ws_chat(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Start a turn. Streams events on this subscription until a 'done' event."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    user = connection.user
    member = not user.is_admin
    if member:
        # Members use the household's default provider and model; they can't pick one.
        msg = {k: v for k, v in msg.items() if k not in ("provider_id", "model", "once")}
        # One reply at a time per member: the daily limit is checked before each model
        # call, so parallel chats could each start under it and together go past it.
        if any(r.member and r.user_id == user.id for r in agent.runs.values()):
            connection.send_error(
                msg["id"], "busy", "Wait for your other chat's reply to finish first"
            )
            return
    if why := _mode_refused(connection, msg.get("mode")):
        connection.send_error(msg["id"], "not_allowed", why)
        return
    conv = None
    if msg.get("conversation_id"):
        conv = await _own(hass, connection, msg["conversation_id"])
        if conv is None:
            connection.send_error(msg["id"], "not_found", "Conversation not found")
            return
    try:
        pconf = agent.provider_config(msg.get("provider_id") or (conv or {}).get("provider_id"))
    except ToolError as err:
        connection.send_error(msg["id"], "no_provider", str(err))
        return
    once = (pconf.id, msg.get("model") or "") if msg.get("once") else None
    page = None
    if msg.get("page"):
        try:
            page = check_page(msg["page"])
        except PageError as err:
            connection.send_error(msg["id"], "page_too_large", str(err))
            return
    attached = None
    if msg["files"]:
        # A small configured context window gets at most a third of it as file text.
        window = pconf.context_window
        max_chars = min(MAX_TEXT_CHARS, window * 4 // 3) if window else MAX_TEXT_CHARS
        try:
            # Decompressing and scanning archives is CPU work: off the event loop.
            attached = await hass.async_add_executor_job(
                partial(
                    prepare,
                    msg["files"],
                    pconf.type,
                    max_chars=max_chars,
                    # a member never lifts the protection an admin may have turned off
                    protect=member or bool(setting(agent.options, CONF_PROTECT_SENSITIVE)),
                )
            )
        except AttachmentError as err:
            connection.send_error(msg["id"], "bad_file", str(err))
            return
    if conv is None:
        summary = setting(agent.options, CONF_HOME_SUMMARY) and not member
        context = home_context(hass) if summary else ""
        conv = await agent.store.create(
            pconf.id, msg.get("model") or pconf.default_model, context, user.id
        )
        # The Settings mode is where a new chat starts; changing Settings later does not
        # change the chats already started.
        conv["mode"] = agent.options.get(CONF_APPROVAL_MODE)
        if msg.get("mode"):
            set_chat_mode(conv, msg["mode"])
    elif conv["id"] not in agent.runs:
        if not once:
            if conv["provider_id"] != pconf.id:
                conv["provider_id"] = pconf.id
                conv["model"] = pconf.default_model
            if msg.get("model"):
                conv["model"] = msg["model"]
        if msg.get("mode"):
            set_chat_mode(conv, msg["mode"])
    if conv["id"] in agent.runs:
        connection.send_error(msg["id"], "busy", "This conversation is already running")
        return
    if member and any(r.member and r.user_id == user.id for r in agent.runs.values()):
        # checked again here, with no await before the run is registered
        connection.send_error(msg["id"], "busy", "Wait for your other chat's reply to finish first")
        return

    note = conv.pop("rewind_note", "") + (rewind_last_turn(conv) if msg["rewind"] else "")
    run = ChatRun(agent, conv, user.id, member=member, once=once)
    agent.runs[conv["id"]] = run
    run.listeners.add(_listen(connection, msg["id"], run))

    async def _run() -> None:
        try:
            await run.run(
                msg["text"],
                note,
                over_cap=msg["over_cap"],
                images=msg["images"],
                attached=attached,
                language=msg.get("language"),
                page=page,
            )
        finally:
            # a newer run may already own this chat (stop, then send again)
            if agent.runs.get(conv["id"]) is run:
                agent.runs.pop(conv["id"], None)

    connection.send_result(msg["id"], {"conversation_id": conv["id"], "title": conv["title"]})
    # Subscribers don't see the result, so the id also comes as the first event.
    connection.send_message(
        websocket_api.event_message(
            msg["id"],
            {"type": "conversation", "conversation_id": conv["id"], "title": conv["title"]},
        )
    )
    run.task = hass.async_create_background_task(_run(), f"llm_agent_chat_{conv['id']}")


def _listen(connection: websocket_api.ActiveConnection, msg_id: int, run: ChatRun) -> Emit:
    """Stream a run's events on this subscription. Closing the panel only ends the
    stream; the turn continues and can be re-attached with llm_agent/attach."""

    def listener(event: dict[str, Any]) -> None:
        connection.send_message(websocket_api.event_message(msg_id, event))

    @callback
    def _unsub() -> None:
        run.listeners.discard(listener)

    connection.subscriptions[msg_id] = _unsub
    return listener


@websocket_api.websocket_command(
    {vol.Required("type"): "llm_agent/attach", vol.Required("conversation_id"): str}
)
@_household
@callback
def ws_attach(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Re-attach to a running turn (after reopening the panel)."""
    agent = _agent(hass)
    run = agent.runs.get(msg["conversation_id"]) if agent else None
    viewer = _viewer(hass, connection)
    if run is None or viewer is None or not viewer.sees(run.conv):
        connection.send_error(msg["id"], "not_running", "This conversation is not running")
        return
    connection.send_result(msg["id"])
    run.attach(_listen(connection, msg["id"], run))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/approve",
        vol.Required("conversation_id"): str,
        vol.Required("call_id"): str,
        vol.Required("approved"): bool,
        vol.Optional("note", default=""): str,
    }
)
@_household
@callback
def ws_approve(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    run = agent.runs.get(msg["conversation_id"]) if agent else None
    viewer = _viewer(hass, connection)
    if run is not None and (viewer is None or not viewer.sees(run.conv)):
        run = None
    if run is not None and msg["call_id"] in run.phone_only:
        connection.send_error(msg["id"], "phone_only", "An admin approves this on their phone")
        return
    if run is None or not run.answer(msg["call_id"], msg["approved"], msg["note"][:500]):
        connection.send_error(msg["id"], "not_found", "No pending approval with that id")
        return
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/answer",
        vol.Required("conversation_id"): str,
        vol.Required("call_id"): str,
        # one of the two: the number of the choice, or the person's own words
        vol.Exclusive("choice", "answer"): vol.All(int, vol.Range(min=0)),
        vol.Exclusive("text", "answer"): vol.All(str, vol.Length(min=1, max=MAX_ANSWER)),
    }
)
@_household
@callback
def ws_answer(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Answer a question the model asked (tools/ask.py). Never an approval."""
    agent = _agent(hass)
    run = agent.runs.get(msg["conversation_id"]) if agent else None
    viewer = _viewer(hass, connection)
    if run is not None and (viewer is None or not viewer.sees(run.conv)):
        run = None
    if run is None or not run.answer_question(
        msg["call_id"], msg.get("choice"), msg.get("text", "")
    ):
        connection.send_error(msg["id"], "not_found", "That question is no longer open")
        return
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {vol.Required("type"): "llm_agent/cancel", vol.Required("conversation_id"): str}
)
@_household
@callback
def ws_cancel(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    run = agent.runs.get(msg["conversation_id"]) if agent else None
    viewer = _viewer(hass, connection)
    if run is not None and viewer is not None and viewer.sees(run.conv) and run.task:
        run.task.cancel()
    connection.send_result(msg["id"])


async def _mark_message_undone(agent: Any, msg: dict[str, Any]) -> None:
    """Remember the undo on the tool message, so the panel shows it after a reload."""
    if (conv_id := msg.get("conversation_id")) and (conv := await agent.store.get(conv_id)):
        for m in conv["messages"]:
            if m.get("role") == "tool" and m.get("snapshot_id") == msg["snapshot_id"]:
                m["undone"] = True
                agent.store.save(conv)
                break


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/undo",
        vol.Required("snapshot_id"): str,
        vol.Optional("conversation_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_undo(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    ctx = ToolContext(hass, connection.user.id, agent.options, agent.snapshots)
    try:
        _data, summary = await restore_snapshot(ctx, msg["snapshot_id"])
    except AlreadyUndone:
        # Undone earlier (perhaps by the assistant): show it as undone, restore nothing.
        await _mark_message_undone(agent, msg)
        connection.send_result(msg["id"], {"summary": "Already undone"})
        return
    except ToolError as err:
        connection.send_error(msg["id"], "undo_failed", str(err))
        return
    await _mark_message_undone(agent, msg)
    await agent.snapshots.audit(
        {
            "user": connection.user.id,
            "tool": "undo",
            # so the Changes view can link this undo to its chat; omitted when unknown
            **({"conversation": msg["conversation_id"]} if msg.get("conversation_id") else {}),
            "args": msg["snapshot_id"],
            "ok": True,
            "detail": summary,
        }
    )
    connection.send_result(msg["id"], {"summary": summary})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "llm_agent/changes",
        vol.Optional("since"): vol.Any(None, vol.Coerce(float)),
        vol.Optional("until"): vol.Any(None, vol.Coerce(float)),
        vol.Optional("conversation_id"): vol.Any(None, str),
        vol.Optional("user_id"): vol.Any(None, str),
        vol.Optional("text", default=""): vol.All(str, vol.Length(max=200)),
        vol.Optional("limit", default=50): vol.All(int, vol.Range(min=1, max=history.MAX_PAGE)),
        vol.Optional("cursor"): vol.Any(None, vol.All(str, vol.Length(max=64))),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_changes(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """One page of the agent's changes across every chat, newest first.

    Admin only, like undo: the log holds every user's changes, and a household member
    must not see what others asked for. Also lists the chats and users seen, for the
    view's filter menus.
    """
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    conv_id = msg.get("conversation_id")
    user_id = msg.get("user_id")
    filters = history.Filters(
        since=msg.get("since"),
        until=msg.get("until"),
        conversations=frozenset({conv_id}) if conv_id else None,
        users=frozenset({user_id}) if user_id else None,
        text=msg["text"].strip(),
    )
    page = await history.query(hass, filters, msg["limit"], msg.get("cursor"))
    if not msg.get("cursor"):  # the menus only change on a fresh query, not per page
        page["users"] = [
            {"id": uid, "name": name} for uid, name in (filters.names or {}).items() if name
        ]
        page["chats"] = [
            {"id": cid, "title": title} for cid, title in (filters.titles or {}).items()
        ]
    connection.send_result(msg["id"], page)


@websocket_api.websocket_command(
    {vol.Required("type"): "llm_agent/usage", vol.Optional("days", default=30): vol.In([7, 30, 90])}
)
@websocket_api.require_admin
@callback
def ws_usage(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Spend per day for the chart, totals, and tokens by provider, model and kind.

    Admin only: it covers every user's chats. Days are local days, the same days the
    daily cap counts, and a day with no calls is sent as zero so the chart has a bar
    position for it.
    """
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    today = date.fromisoformat(_today())
    days = msg["days"]
    first = (today - timedelta(days=max(days, 30) - 1)).isoformat()
    rows = agent.store.usage.rows(first, today.isoformat())
    per_day: dict[str, float] = {}
    for row in rows:
        per_day[row["day"]] = per_day.get(row["day"], 0.0) + row["cost"]
    # The usage log only started with 0.9.6, so on its own it showed a few hours of spend
    # against chats that had cost far more ("the billing usage is wrong", 2026-11-15). The
    # daily cap's record goes back 31 days, per day, without a model split. Days up to and
    # including the log's first day take the larger of the two: that first day began
    # before the log did. What is filled this way shows as its own breakdown row.
    first_logged = agent.store.usage.since
    filled: dict[str, float] = {}
    for day, cost in agent.store.spend_days().items():
        if first <= day and (first_logged is None or day <= first_logged):
            extra = round(cost - per_day.get(day, 0.0), 6)
            if extra > 0:
                filled[day] = extra
                per_day[day] = cost

    def since(n: int) -> str:
        return (today - timedelta(days=n - 1)).isoformat()

    def total(n: int) -> float:
        start = since(n)
        return round(sum(c for d, c in per_day.items() if d >= start), 6)

    start = since(days)
    groups: dict[tuple[str, str, str], dict[str, Any]] = {}
    for row in rows:
        if row["day"] < start:
            continue
        key = (row["provider_id"], row["model"], row["kind"])
        group = groups.setdefault(
            key,
            {k: row[k] for k in ("provider_id", "provider_type", "model", "kind")}
            | dict.fromkeys(
                ("input", "output", "cache_read", "cache_write", "calls", "unpriced"), 0
            )
            | {"cost": 0.0},
        )
        for k in ("input", "output", "cache_read", "cache_write", "calls", "unpriced"):
            group[k] += row[k]
        group["cost"] = round(group["cost"] + row["cost"], 6)
    if earlier := round(sum(c for d, c in filled.items() if d >= start), 6):
        groups[("", "", "earlier")] = {
            "provider_id": "",
            "provider_type": "",
            "model": "",
            "kind": "earlier",
            **dict.fromkeys(
                ("input", "output", "cache_read", "cache_write", "calls", "unpriced"), 0
            ),
            "cost": earlier,
        }
    chats, chat_count = agent.store.chat_costs()
    # AI Task calls never belong to a chat, so they are added from the log.
    tasks = round(
        sum(
            r["cost"]
            for r in agent.store.usage.rows("0000-01-01", today.isoformat())
            if r["kind"] == "task"
        ),
        6,
    )
    names = {p.id: p.name for p in agent.providers()}
    connection.send_result(
        msg["id"],
        {
            "today": today.isoformat(),
            "since": agent.store.usage.since,
            "series": [
                {"day": d, "cost": round(per_day.get(d, 0.0), 6)}
                for d in (since(days - i) for i in range(days))
            ],
            "totals": {"today": total(1), "week": total(7), "month": total(30)},
            "all_time": {
                "total": round(chats + tasks, 6),
                "chats": chats,
                "chat_count": chat_count,
                "tasks": tasks,
            },
            # the first day filled from the cap's record, when any was
            "filled_from": min(filled) if filled else None,
            # The cap counts chats and reviews only (store.spent), never AI Tasks, so it
            # is sent as the cap sees it rather than taken from the totals above.
            "cap": setting(agent.options, CONF_DAILY_CAP),
            "cap_used": round(agent.store.spent(today.isoformat()), 6),
            "breakdown": [
                {**g, "provider_name": names.get(g["provider_id"])}
                for g in sorted(groups.values(), key=lambda g: g["cost"], reverse=True)
            ],
        },
    )


@websocket_api.websocket_command({vol.Required("type"): "llm_agent/balance"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_balance(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """What is left on each provider, where its API lets the configured key read it.
    Asked for once when the Usage view opens; see balance.py for the five minute cache."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    connection.send_result(msg["id"], {"providers": await agent.balances.get(agent.providers())})


@websocket_api.websocket_command({vol.Required("type"): "llm_agent/turn_log"})
@websocket_api.require_admin
@callback
def ws_turn_log(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The turn log as JSONL, for the panel's download button. Admins only: the records
    hold tool arguments from every user's chats. See docs/TURN_LOG.md for the format."""
    agent = _agent(hass)
    if agent is None:
        return _not_ready(connection, msg)
    turns = agent.store.turns
    connection.send_result(
        msg["id"],
        {"enabled": turns.enabled, "count": len(turns.records), "jsonl": turns.jsonl()},
    )
