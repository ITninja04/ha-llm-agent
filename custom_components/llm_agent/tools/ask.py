"""Ask the person one question with a few answers to tap.

The problem it exists for: a question the model writes as text ends the turn. The person
then types an answer on a phone, and the next turn starts over with a new tool budget and
no plan. Here the turn waits for a tap and goes on from where it was.

It is a question and never a permission. The answer is a tool result like any other: it
lives in its own set of waiting futures (ChatRun.questions), which the approval path never
reads, so no answer can approve anything. A call that needs approval still shows its card,
whatever was chosen here.

It needs somebody at the panel, so it is not offered to llm_agent.ask runs, and the Assist
agent and AI Tasks do not use these tools at all.
"""

from __future__ import annotations

from typing import Any

from . import Tool, ToolContext, ToolError, ToolOutput, obj

ASK_USER = "ask_user"
MIN_CHOICES = 2
MAX_CHOICES = 6
# What fits on a phone without the choices leaving the screen.
MAX_QUESTION = 300
MAX_LABEL = 80
MAX_DESCRIPTION = 160
MAX_ANSWER = 500  # the same as the note next to Approve

ASK_PROMPT = (
    "Questions to the user: ask_user shows one question with answers to tap and waits for "
    "the answer, so the work goes on in the same turn. Use it only when the answer changes "
    "what you do next. Ask one question at a time. Never use it to confirm something you "
    "can look up, to ask whether you may do something (an action that needs approval asks "
    "by itself, and an answer here approves nothing), or to ask for a password or a code. "
    "It does not count against the tool budget."
)


def _text(value: Any, what: str, limit: int) -> str:
    text = " ".join(str(value or "").split())
    if not text:
        raise ToolError(f"{what} is empty")
    if len(text) > limit:
        raise ToolError(f"{what} is {len(text)} characters; use at most {limit}")
    return text


def _choice(value: Any) -> dict[str, str]:
    # A plain string is a label; models send both forms.
    item = value if isinstance(value, dict) else {"label": value}
    out = {"label": _text(item.get("label"), "A choice's label", MAX_LABEL)}
    if item.get("description"):
        out["description"] = _text(item["description"], "A choice's description", MAX_DESCRIPTION)
    return out


class AskUser(Tool):
    def check_args(self, args: dict[str, Any]) -> dict[str, Any]:
        args = super().check_args(args)
        choices = [_choice(c) for c in args["choices"]]
        if not MIN_CHOICES <= len(choices) <= MAX_CHOICES:
            raise ToolError(f"Give {MIN_CHOICES} to {MAX_CHOICES} choices, got {len(choices)}")
        if len({c["label"].casefold() for c in choices}) != len(choices):
            raise ToolError("Two choices have the same label")
        return {
            "question": _text(args["question"], "The question", MAX_QUESTION),
            "choices": choices,
            "allow_text": args.get("allow_text") is not False,
        }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolOutput:
        if ctx.ask is None:
            raise ToolError("Nobody is there to answer. Say in your reply what you need to know.")
        asked = await ctx.ask(args)
        if asked.get("choice") is not None:
            answer = asked["choices"][asked["choice"]]["label"]
            told = f"The user chose: {answer}"
        elif asked.get("text"):
            answer = asked["text"]
            told = f"The user typed their own answer: {answer}"
        else:
            return ToolOutput(
                "No answer came in time, so nobody seems to be there. Do not ask again in "
                "this turn. Do what does not depend on the answer, and say in your reply "
                "what you still need to know.",
                f"{args['question']} No answer",
                question=asked,
            )
        return ToolOutput(told, f"{args['question']} {answer}", question=asked)


TOOLS = [
    AskUser(
        ASK_USER,
        "Ask the user one question and wait for the answer: 2 to 6 short choices to tap, "
        "and their own words unless allow_text is false. Only when the answer changes what "
        "you do next and you cannot look it up. Not for permission: the answer approves "
        "nothing.",
        obj(
            {
                "question": {"type": "string", "description": "One short, plain question"},
                "choices": {
                    "type": "array",
                    "minItems": MIN_CHOICES,
                    "maxItems": MAX_CHOICES,
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": {"type": "string", "description": "The answer, a few words"},
                            "description": {
                                "type": "string",
                                "description": "What choosing it means, when the label "
                                "does not say it",
                            },
                        },
                        "required": ["label"],
                    },
                },
                "allow_text": {
                    "type": "boolean",
                    "description": "Also offer a box for another answer (default true). "
                    "False only when the choices cover everything.",
                },
            },
            ["question", "choices"],
        ),
    )
]
