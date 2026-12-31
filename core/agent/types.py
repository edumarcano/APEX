from typing import Any, Dict, List, Literal, Optional, TypeAlias

from pydantic import BaseModel, ConfigDict, Field


ToolSelectionFailureCode: TypeAlias = Literal[
    "invalid",
    "profile-invalid",
    "not-exposed",
    "policy",
    "risk-rejected",
    "configuration-required",
    "authentication-required",
    "mcp-disabled",
    "mcp-disconnected",
    "mcp-not-allowlisted",
    "runtime-unavailable",
    "unavailable",
]

AgentKey: TypeAlias = Literal["apex"]
ApexEffort: TypeAlias = Literal[
    "none", "minimal", "low", "medium", "high", "xhigh", "max"
]

CostCompleteness = Literal["complete", "partial", "unavailable"]


class TokenUsage(BaseModel):
    """Normalized token accounting for one provider turn or aggregated query.

    Providers disagree on whether cached and reasoning tokens are nested inside
    the input and output counters, so every adapter must normalize to this
    convention before returning usage:

    - ``input_tokens`` counts all prompt tokens and includes ``cached_input_tokens``.
    - ``output_tokens`` counts visible completion tokens and excludes ``reasoning_tokens``.
    - ``total_tokens`` is ``input_tokens + reasoning_tokens + output_tokens``;
      cached tokens are never added again because they are already in the input.
    """

    input_tokens: int | None = Field(
        default=None,
        ge=0,
        description="All prompt tokens, including any cached prompt tokens.",
    )
    cached_input_tokens: int | None = Field(
        default=None,
        ge=0,
        description="Subset of input_tokens served from cache, when reported.",
    )
    reasoning_tokens: int | None = Field(
        default=None,
        ge=0,
        description="Hidden reasoning tokens, counted separately from output_tokens.",
    )
    output_tokens: int | None = Field(
        default=None,
        ge=0,
        description="Visible completion tokens, excluding reasoning tokens.",
    )
    total_tokens: int | None = Field(
        default=None, ge=0, description="Provider-reported or derived total."
    )


class QueryTiming(BaseModel):
    """Wall-clock timing for a completed Agent query."""

    total_ms: float | None = Field(
        default=None, ge=0, description="End-to-end query duration."
    )
    provider_ms: float | None = Field(
        default=None, ge=0, description="Time spent in provider generate_turn calls."
    )
    apex_tool_ms: float | None = Field(
        default=None, ge=0, description="Time spent executing APEX-managed tools."
    )


class Citation(BaseModel):
    """Normalized citation or grounding reference from a provider-hosted tool."""

    title: str | None = None
    uri: str | None = None
    snippet: str | None = None
    source: str | None = Field(
        default=None,
        description="Provider-specific citation source label when available.",
    )


class GroundingPresentation(BaseModel):
    """Provider-supplied presentation material required beside grounded output."""

    search_suggestions_html: str | None = Field(
        default=None,
        description=(
            "Google-supplied Search Suggestions markup. The client renders this "
            "only in an isolated sandbox."
        ),
    )


class CostEstimate(BaseModel):
    """Estimated inference cost derived from the versioned pricing registry."""

    token_cost: float | None = Field(default=None, ge=0)
    hosted_tool_cost: float | None = Field(default=None, ge=0)
    total_cost: float | None = Field(default=None, ge=0)
    currency: str = "USD"
    pricing_version: str
    completeness: CostCompleteness = "unavailable"


class ToolSelectionFailure(BaseModel):
    """Structured reason why one requested tool could not be selected."""

    name: str
    code: ToolSelectionFailureCode
    reason: str


class ToolSelectionDiagnostics(BaseModel):
    """The exact tool selection used or rejected for one Agent turn."""

    requested_tool_names: list[str] = Field(default_factory=list)
    offered_tool_names: list[str] = Field(default_factory=list)
    rejected_tool_names: list[str] = Field(default_factory=list)
    rejected_tools: list[ToolSelectionFailure] = Field(default_factory=list)
    selected_schema_tokens: int = Field(default=0, ge=0)
    active_profile_id: str | None = None
    active_profile_name: str | None = None


class ToolCall(BaseModel):
    id: str = Field(description="Unique call identifier provided by the model.")
    name: str = Field(description="The matching name of the tool to execute.")
    arguments: Dict[str, Any] = Field(
        description="Arguments mapping validated against the tool schema."
    )
    thought_signature: Optional[str] = Field(
        default=None,
        description="Opaque reasoning token required to maintain Gemini 3 loop state.",
    )


class ToolResult(BaseModel):
    id: str = Field(description="The unique identifier corresponding to the ToolCall.")
    name: str = Field(description="The name of the tool executed.")
    output: Any = Field(
        description="Serializable raw outputs returned from the Python handler."
    )


class AgentMessage(BaseModel):
    role: Literal["user", "agent", "tool"] = Field(
        description="Message role in the chat history."
    )
    content: Optional[str] = Field(
        default=None, description="Raw text payload from user or Agent."
    )
    tool_calls: Optional[List[ToolCall]] = Field(
        default=None, description="Tool requests generated by the model."
    )
    tool_results: Optional[List[ToolResult]] = Field(
        default=None, description="Tool execution results returned to the model."
    )
    # Opaque provider continuation payload for Responses API adapters
    # (encrypted reasoning / output items). Never serialized to clients.
    provider_output_items: Optional[List[Dict[str, Any]]] = Field(
        default=None, exclude=True
    )
    # Opaque OpenRouter reasoning state required for Chat Completions tool
    # continuations. Never serialized to clients or durable history.
    provider_reasoning_details: Optional[List[Dict[str, Any]]] = Field(
        default=None, exclude=True
    )


class AgentQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(description="Effective question or shortcut expansion with any server-resolved attachment.")
    agent: AgentKey = Field(
        default="apex",
        description="The native APEX Agent identity.",
    )
    effort: ApexEffort | None = Field(
        default=None,
        description=(
            "Optional cloud reasoning effort override (none, minimal, low, medium, high, xhigh, max)."
        ),
    )
    history: List[AgentMessage] = Field(
        default_factory=list,
        description=(
            "Optional recent conversation history supplied for a direct query. "
            "Maintained conversation turns load bounded history from persistence."
        ),
    )
    history_partition: Literal["production", "sandbox"] = Field(
        default="production",
        description=(
            "Execution partition for direct query history. Maintained conversation "
            "turns derive the partition from the server-owned conversation."
        ),
    )
    selected_tool_names: list[str] = Field(
        default_factory=list,
        description=(
            "Inherited conversation restriction. An empty list disables every read."
        ),
    )
    tool_profile_id: str | None = Field(
        default=None,
        description="Inherited profile restriction from a saved conversation.",
    )
    model_id: Optional[str] = Field(
        default=None,
        description="Optional turn-specific model identifier override.",
    )


class ProjectSource(BaseModel):
    """A local navigation identity, never a locator or a model citation."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    project_id: str | None = Field(min_length=1, max_length=128)
    item_kind: Literal["project", "pin", "github", "reference", "thought", "notion"]
    item_id: str = Field(min_length=1, max_length=512)
    label: str = Field(min_length=1, max_length=80)


class AgentQueryResponse(BaseModel):
    sources: list[ProjectSource] = Field(default_factory=list)
    answer: str = Field(description="The final synthesized response from the agent.")
    agent_used: Dict[str, Any] = Field(
        description="Display details of the configured Agent used."
    )
    tool_trace: List[Dict[str, Any]] = Field(
        default_factory=list,
        description="Audit trace of tools called during the loop.",
    )
    tool_outputs: list[dict[str, Any]] = Field(
        default_factory=list,
        description="Structured outputs of whitelisted tools executed.",
    )
    error: Optional[str] = Field(
        default=None, description="Detailed error diagnostics, if any."
    )
    resolved_tool_selection: ToolSelectionDiagnostics = Field(
        default_factory=ToolSelectionDiagnostics,
        description="Exact requested, offered, rejected, and estimated tool selection.",
    )
    resolved_model: Optional[str] = Field(
        default=None,
        description="Model identifier resolved by the provider, when available.",
    )
    usage: TokenUsage | None = Field(
        default=None,
        description="Aggregated token usage across provider turns.",
    )
    timing: QueryTiming | None = Field(
        default=None,
        description="Query timing breakdown (total / provider / APEX tools).",
    )
    cost_estimate: CostEstimate | None = Field(
        default=None,
        description="Estimated provider token and hosted-tool cost.",
    )
    citations: List[Citation] = Field(
        default_factory=list,
        description="Normalized citations from provider-hosted grounding tools.",
    )
    grounding: GroundingPresentation | None = Field(
        default=None,
        description="Provider-supplied grounding presentation material.",
    )
    context_usage: dict[str, Any] | None = Field(default=None)
    context_references: list[dict[str, Any]] = Field(default_factory=list)
