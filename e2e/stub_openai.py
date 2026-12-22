"""A tiny OpenAI-compatible server with scripted replies, for end-to-end tests.

Standard library only. Replies depend on the last user message:
  "switch on"  -> call_service input_boolean.turn_on, then a confirmation
  "many steps" -> call_service three times, one after the other, then a confirmation
  "managed run" -> the calls of MANAGED one by one, with a word in between, then a
                   confirmation. The Manager's checks are answered at /systemone: stuck at
                   call STUCK_AT, fine at every other one.
  "question run" -> the switch, a question with two answers, the switch again, then a reply
                    that repeats the answer it got
  "slow reply" -> a text reply that takes about five seconds
  "write file" -> write_file (risky, needs approval), then a confirmation
  "long story" -> a reply cut off at the length limit
  "remember"   -> change_home_note adding one note (a note suggestion card), then a
                  confirmation
  "new dashboard" -> save_dashboard for the main dashboard, which is refused until the
                     dashboards reference is read; then read_reference, then the same
                     save_dashboard again (risky, shows a preview)
  a message carrying the page block -> "I can see the <view title or summary> page." when the block
                     names the test switch, so the browser test knows the model got the
                     dashboard's entities; another reply when it does not
  anything else -> a plain text reply
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import count
import json
import sys
import time

SWITCH = "input_boolean.e2e_switch"
# The first line of the page block (custom_components/llm_agent/page.py HEADING).
PAGE_HEADING = "The page the user is looking at (from their browser, read-only):"
MCP = "mcp_01MA8RBE7F4M6YFJX70F7SFJRH_context7_"
# No such server is set up, so the MCP calls are also the failed ones. None means the switch.
MANAGED = [None, None, "read-code", "read-code", None, None, None, "find-docs", None, None]
SAID_BEFORE = 8  # the call that comes with a piece of text
STUCK_AT = 6
# Call ids stay unique across a turn: the dashboard step calls save_dashboard twice.
_ids = count()


def tool_call(name: str, args: dict) -> list[dict]:
    return [
        {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": f"call_{name}_{next(_ids)}",
                                "function": {"name": name, "arguments": ""},
                            }
                        ]
                    }
                }
            ]
        },
        {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [{"index": 0, "function": {"arguments": json.dumps(args)}}]
                    },
                    "finish_reason": "tool_calls",
                }
            ]
        },
    ]


def text(words: str) -> list[dict]:
    parts = words.split(" ")
    chunks = [
        {"choices": [{"delta": {"content": p + (" " if i < len(parts) - 1 else "")}}]}
        for i, p in enumerate(parts)
    ]
    chunks[-1]["choices"][0]["finish_reason"] = "stop"
    return chunks


def save_dashboard() -> list[dict]:
    cards = [
        {"type": "entities", "title": "E2E preview", "entities": [SWITCH]},
        {"type": "iframe", "url": "https://example.invalid/"},
        # all held back: they could fetch an address or run code before approval
        {"type": "picture", "image": "//outside.invalid/pixel.png"},
        {"type": "vertical-stack", "cards": [{"type": "markdown", "content": "hi"}]},
        {"type": "custom:button-card", "entity": SWITCH},
        {"type": "entities", "entities": [{"entity": SWITCH, "name": "{{ 1 }}"}]},
        {"type": "tile", "entity": SWITCH, "card_mod": {"style": "ha-card {}"}},
        {
            "type": "gauge",
            "entity": SWITCH,
            "segments": [{"from": 0, "color": "u\\72l(https:\\2f\\2foutside.invalid/x.svg)"}],
        },
        {
            "type": "horizontal-stack",
            "cards": [{"type": "tile", "entity": SWITCH, "name": "E2E stack"}],
        },
    ]
    return tool_call("save_dashboard", {"config": {"views": [{"title": "Home", "cards": cards}]}})


def switch_on() -> list[dict]:
    return tool_call(
        "call_service",
        {"domain": "input_boolean", "service": "turn_on", "target": {"entity_id": SWITCH}},
    )


def managed(done: int) -> list[dict]:
    if done == len(MANAGED):
        return text("The managed run is done.")
    name = MANAGED[done]
    call = tool_call(MCP + name, {"query": f"e2e {done}"}) if name else switch_on()
    if done != SAID_BEFORE:
        return call
    said = text("Halfway there.")
    del said[-1]["choices"][0]["finish_reason"]  # the reply goes on with its call
    return said + call


# What a page calls itself is its own choice: markup, another site's name, or nothing.
PAGES = [
    "Lamp manual &lt;b&gt;x&lt;/b&gt;",
    "",
    "https://www.home-assistant.io/",
    *("Page " + n for n in "456"),
]


def web_run(done: int) -> list[dict]:
    if done > len(PAGES):
        return text("I read the pages.")
    # the first page twice: it is one link
    return tool_call("web_fetch", {"url": f"http://stub:{PORT}/page/{done % len(PAGES)}"})


def question_run(results: list[str]) -> list[dict]:
    if len(results) == 1:
        choices = [{"label": "Desk"}, {"label": "Shelf", "description": "the one by the window"}]
        return tool_call("ask_user", {"question": "Which lamp do you mean?", "choices": choices})
    if len(results) == 3:
        return text(f"I was told: {results[1]}.")
    return switch_on()


def decision(state: dict) -> dict:
    calls = state["tool_calls_so_far"] + len(state.get("pending_calls", []))
    stuck = 0.9 if calls == STUCK_AT else 0.1
    return {
        "model": "e2e/decider",
        "answers": {
            "status": {
                "choice": "stuck" if stuck > 0.5 else "working",
                "probabilities": {"working": round(1 - stuck, 1), "stuck": stuck},
            }
        },
        "usage": {"cost": 0.0001, "input_tokens": 100},
    }


def page_reply(user: str) -> list[dict]:
    # the line after the heading is the page's facts as JSON
    facts = json.loads(user.split(PAGE_HEADING + "\n\n", 1)[1].split("\n\n", 1)[0])
    if SWITCH not in json.dumps(facts):
        return text("The page block did not name the test switch.")
    view = (facts.get("details") or {}).get("view") or {}
    # a generated panel (the Overview) is named by its summary when its view has no title
    name = view.get("title") or facts.get("summary") or "unknown"
    return text(f"I can see the {name} page.")


def reply(messages: list[dict], model: str = "") -> list[dict]:
    last = messages[-1]
    user = next((m["content"] for m in reversed(messages) if m["role"] == "user"), "")
    if isinstance(user, list):  # a message with photos
        seen = sum(1 for part in user if part.get("type") == "image_url")
        return text(f"I can see {seen} photo.")
    if isinstance(user, str) and "<file-" in user and last["role"] == "user":
        return text("I read the attached file.")
    if isinstance(user, str) and PAGE_HEADING in user and last["role"] == "user":
        return page_reply(user)
    if "managed run" in user:
        back = next(i for i, m in enumerate(reversed(messages)) if m["role"] == "user")
        return managed(sum(m["role"] == "tool" for m in messages[len(messages) - back :]))
    if "question run" in user:
        back = next(i for i, m in enumerate(reversed(messages)) if m["role"] == "user")
        turn = messages[len(messages) - back :]
        return question_run([m["content"] for m in turn if m["role"] == "tool"])
    if last["role"] == "tool":
        if "new dashboard" in user and "Not run: read the reference page" in str(last["content"]):
            return tool_call("read_reference", {"page": "dashboards"})
        if "new dashboard" in user and "# Dashboards" in str(last["content"]):
            return save_dashboard()
        if "denied" in last["content"]:
            return text("OK, I did not do that.")
        if "many steps" in user:
            back = next(i for i, m in enumerate(reversed(messages)) if m["role"] == "user")
            done = sum(m["role"] == "tool" for m in messages[-back:])
            return switch_on() if done < 3 else text("All three steps are done.")
        if "read pages" in user:
            back = next(i for i, m in enumerate(reversed(messages)) if m["role"] == "user")
            return web_run(sum(m["role"] == "tool" for m in messages[-back:]))
        if "write file" in user:
            return text("I wrote **e2e_note.txt** for you.")
        if "remember" in user:
            return text("I'll remember that.")
        return text("Done, the test switch is on.")
    if "switch on" in user or "many steps" in user:
        return switch_on()
    if "read pages" in user:
        return web_run(0)
    if "which model" in user:
        return text(f"I am {model}.")
    if "slow reply" in user:
        return text("This one takes its time, word after word, until the very end.")
    if "write file" in user:
        return tool_call(
            "write_file", {"path": "e2e_note.txt", "content": "hello from the e2e test\n"}
        )
    if "remember" in user:
        return tool_call(
            "change_home_note", {"action": "add", "text": "Never switch off the freezer plug."}
        )
    if "new dashboard" in user:
        return save_dashboard()
    if user.endswith("long story"):
        chunks = text("Once upon a time")
        chunks[-1]["choices"][0]["finish_reason"] = "length"
        return chunks
    return text("Hello from the stub model.")


PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18089


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args) -> None:  # quiet
        pass

    def do_GET(self) -> None:
        if self.path.endswith("/models"):
            self._json({"data": [{"id": "stub-model", "object": "model"}]})
        elif self.path.startswith("/page/"):
            title = PAGES[int(self.path.rsplit("/", 1)[1])]
            raw = f"<html><head><title>{title}</title></head><body><p>Text.</p></body></html>".encode()
            self.send_response(200)
            self.send_header("content-type", "text/html; charset=utf-8")
            self.send_header("content-length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        else:
            self.send_error(404)

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))))
        if self.path.endswith("/systemone"):
            self._json(decision(body["state"]))
            return
        if not self.path.endswith("/chat/completions"):
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        slow = "slow reply" in json.dumps(body["messages"][-1])
        for chunk in reply(body["messages"], body.get("model", "")):
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            if slow:
                self.wfile.flush()
                time.sleep(0.4)
        usage = {
            "choices": [],
            "usage": {
                "prompt_tokens": 1200,
                "completion_tokens": 40,
                "prompt_tokens_details": {"cached_tokens": 1000},
            },
        }
        self.wfile.write(f"data: {json.dumps(usage)}\n\ndata: [DONE]\n\n".encode())

    def _json(self, data: dict) -> None:
        raw = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


if __name__ == "__main__":
    host = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"
    ThreadingHTTPServer((host, PORT), Handler).serve_forever()
