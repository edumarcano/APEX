"""Versioned user instructions shared by the conversation API and Agent loop."""

LOOKUP_BUDGET_INSTRUCTION = """You have reached the end of the available lookup budget.

Answer the user's request using the information already collected.
Clearly identify any important information you could not establish.

Do not request further tools or claim that additional lookups
were performed."""

# ID -> (label, version, effective user message), scoped to the admitted conversation.
_SHORTCUTS = {
    "general": {
        "review_notes": ("Review my notes", 1, "Summarize my saved General thoughts and point out possible connections."),
        "find_reminders": ("Find reminders", 1, "Find reminders in my saved General thoughts."),
    },
    "all": {
        "catch_me_up": (
            "Catch me up", 1,
            "Catch me up on my projects. Help me remember where I left off, what has changed "
            "recently, and what deserves my attention. Focus on my priorities, unfinished thoughts "
            "and meaningful developments. Suggest where I could resume.",
        ),
        "choose_project": (
            "What should I work on?", 1,
            "Help me decide what to work on next. Consider my priorities, available next steps and "
            "blockers. Recommend a project and explain why.",
        ),
        "waiting_on_me": (
            "What's waiting on me?", 1,
            "Review my projects for unresolved decisions, blockers and work that may be ready for "
            "me to continue. Distinguish what requires my attention from what is waiting on "
            "something else.",
        ),
    },
    "project": {
        "catch_me_up": (
            "Catch me up", 1,
            "Catch me up on this project. Reconstruct where I left off, what I was thinking about, "
            "what has changed recently and what remains unresolved. Suggest a practical place to "
            "resume.",
        ),
        "where_left_off": (
            "Where did I leave off?", 2,
            "Help me recover my train of thought on this project. Focus on my bookmark, thoughts, saved "
            "references and unfinished work.",
        ),
        "next_steps": (
            "What should I do next?", 1,
            "Based on this project's current state and my recorded intentions, suggest the most "
            "useful next steps. Explain any important dependencies or decisions I should resolve "
            "first.",
        ),
    },
}


def shortcut_catalog() -> dict[str, list[dict[str, str]]]:
    return {
        scope: [{"id": key, "label": entry[0]} for key, entry in shortcuts.items()]
        for scope, shortcuts in _SHORTCUTS.items()
    }


def resolve_shortcut(scope_kind: str, shortcut_id: str, label: str) -> tuple[int, str]:
    entry = _SHORTCUTS.get(scope_kind, {}).get(shortcut_id)
    if entry is None or label != entry[0]:
        raise ValueError("Shortcut does not match the conversation scope and message.")
    return entry[1], entry[2]
