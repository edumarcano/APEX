# APEX Design System

This reference defines the visual and interaction language for contributors working on the React HUD. It explains the design intent and reusable rules rather than individual component implementation; runtime ownership belongs in [Architecture](architecture.md), and frontend code conventions live in the [Frontend Guide](../frontend/README.md).

The meaning of the APEX mark and its relationship to the product and Agent names is documented in [Identity and Naming](identity-and-naming.md).

## Visual Direction

APEX uses a dark, cinematic operations look built around atmospheric lighting, metallic transitions, glass surfaces, and mission-control details. The background and identity effects should frame the interface without making telemetry or controls harder to read.

Prioritize clarity, accessibility, and information hierarchy over atmosphere. Visual effects should reinforce system state, depth, or interaction rather than compete with content.

## Color Families

Home and the project workspaces share four color roles in [the HUD stylesheet](../frontend/src/index.css). Pair color with text or a recognizable shape.

| Role | Colors | Use |
| --- | --- | --- |
| Cobalt | `#3B82F6`, `#60A5FA` | Primary actions, active navigation and Start here |
| Amber | `#F59E0B`, `#FBBF24` | Attention, Waiting, briefing readiness and the emblem core |
| Violet | `#8B5CF6`, `#A78BFA` | Lynx |
| Obsidian and slate | `#101725`, `#CBD5E1` | Controls, metadata and neutral states |

Use muted emerald for open pull requests and rose for destructive hover feedback. Apply `hud-pill` with the active, waiting, Lynx or open modifier when a short label needs emphasis. Use `hud-button` for secondary actions and add `hud-primary`, `hud-ghost` or `hud-destructive` for the other action levels. Underline the active project view and use obsidian pills for choices within that view.

### Classic color families

Classic retains its domain-specific colors for telemetry, operational states and workspace identity.

| Family | Representative colors | Primary meaning |
| --- | --- | --- |
| Blue | `#082F7A`, `#0F4DB8`, `#1F6FE5`, `#6EA8FF`, `#7EB3FF` | Platform identity, navigation, controls, selected content, and active attention |
| Emerald | `#047857`, `#10B981`, `#39FF88`, `#6EE7B7` | Processing, data collection, live status, and healthy availability |
| Purple | `#7E22CE`, `#A855F7`, `#C084FC`, `#D8B4FE` | Briefing investigation and synthesis, Agent reasoning, queries, and tool execution |
| Gold | `#D97706`, `#FBBF24`, `#FFD166`, `#FFF3B0` | Briefing persistence and prepared output, important highlights, and stale-data warning |
| Rust | `#C2410C`, `#F97316`, `#FB923C`, `#FDBA74` | Local-model loading and loaded local-runtime state |
| Cyan | `#22D3EE`, `#A5F3FC` | Active speech, voice waveform, and developer-mode indication |
| Platinum | `#94A3B8`, `#CBD5E1`, `#F8FAFC` | Reports workspace (audit ledger, findings, and external records) |
| Red | `#991B1B`, `#DC2626`, `#F87171` | Errors, failed operations, and unavailable services |
| Bronze | `#451A03`, `#78350F`, `#92400E`, `#B45309` | Dormant identity core and inactive energy |
| Neutral | Near-black, zinc, slate, white alpha, and `#52525B` | Surfaces, secondary text, separators, pending state, and unknown module status |

Use established CSS properties, shared utilities, and semantic classes before introducing repeated raw values. Component-local colors remain appropriate for gradients, weather, charts, market movement, and other domain-specific visualization where a global token would obscure meaning.

## State Semantics

Color meaning depends on the state system in which it appears. Do not assume one color has a single meaning across every component.

### Session and activity

| State | Visual family |
| --- | --- |
| Before a usable telemetry snapshot is available in the current app session | Filled blue shell with a dormant core while idle |
| Telemetry refresh, or a briefing in preparation/collection | Emerald |
| Briefing investigation, synthesis, or Agent working | Purple |
| Briefing persistence or prepared output | Gold |
| Local model loading | Rust |
| Resident local model | Rust logo glow and nebula |
| Spoken-highlight playback | Cyan waveform and atmospheric glow over the gold core |
| Failure | Red |

### Module health

| State | Visual family |
| --- | --- |
| Live or available | Emerald |
| Stale | Gold |
| Loading or unknown | Neutral gray |
| Error or unavailable | Red |

Pair state color with text, icons, shape, motion, or an accessible label. Never rely on color alone.

On Launch, Overview, Briefing, and in the compact Cortex header, the shared logo uses the same app-wide reactive state. Briefing preparation and collection use a dim gold core between emerald surges, selection uses a steady emerald core, investigation and synthesis use a dim bronze core between purple surges, and persistence and completion use a steady gold core. Active stages use a traveling blue shell wave except investigation, which keeps the shell steady. The nebula and logo glow follow the core during active work; completed briefings return both glows to blue. Spoken-highlight preparation uses the purple surge and blue wave. During playback the core stays gold, the shell stays steady blue, and the glyph waveform and nebula glow cyan. Actual model loading temporarily adds an orange shell wave and orange glows while keeping the current core stage visible. A loaded local model keeps both the logo glow and nebula orange until the model is unloaded. Telemetry collection shares the dim gold core between emerald surges and traveling blue wave. Reduced motion keeps the stage colors without running the surges or waves.

## Material System

### Glass surfaces

| Layer | Material | Placement |
| --- | --- | --- |
| L0 | Void gradient from `#04060B` to `#070B14` | Viewport |
| L1 | 72% workspace glass, 16 px blur, 13% slate border | Desk, Library and Activity reading surfaces |
| L2 | 86% elevated glass, 18 px blur, 20% slate border and top highlight | Project header and Start here |
| L3 | 94% overlay glass, 20 px blur, crisp border, shadow and scrim | All projects and management dialogs |

Use 6 px translucent scrollbars on both axes in Chromium and WebView2. Browsers without WebKit scrollbar selectors use their native thin width.

- Use translucent near-black glass for primary telemetry panels and interactive shells.
- Use white-alpha borders and catch-lights to communicate material depth; do not paint every panel rim blue.
- Use the denser solid-glass treatment for overlays, Agent menus, diagnostics popovers, and surfaces that require stronger separation.
- Use inset near-black command surfaces for inputs, triggers, and operational controls.
- Preserve text contrast and visual containment when layered above nebula fields or the central logo.

### Lighting and elevation

- Use glow, gradients, blur, and layered shadows to reinforce hierarchy, activity, or state.
- Keep high-intensity glow concentrated on the active identity core, status indicators, and transient operational feedback.
- Allow hover and focus to brighten glass catch-lights, icon badges, dividers, and corner brackets without destabilizing layout.
- Avoid stacking multiple high-intensity effects where they obscure data or interaction targets.

## HUD Chrome

APEX uses a recurring mission-control vocabulary:

- Corner reticle brackets identify bounded operational modules.
- Icon badges anchor panel headings and controls.
- Header divider rails organize content and carry subtle accent light.
- Status LEDs communicate module freshness and availability.
- Monospace indexes, timestamps, and metrics suggest structured telemetry streams.
- Metric bars use inset tracks and state-aware fills.
- Command surfaces distinguish operator input from passive telemetry.

Reuse these established primitives instead of creating competing panel chrome.

### Briefing and voice controls

- Keep briefing controls in the Briefing rail. “Set up briefing” opens a responsive dialog with Daily, Catch Up, and Deep profile cards and one Agent control that shows the configured APEX Agent display name (Lynx by default). Its closed state keeps Model and Effort as separate segments showing the chosen model, provider, pricing, reasoning choice, and any developer-mode badge. Each segment opens its own choices directly: Model lists Cloud/Local models with prices, while Effort lists the selected model’s supported reasoning options. Draft choices stay local until Generate. For model-backed runs, the footer Generate action saves the selected APEX Agent model and reasoning settings before admitting a session; an error keeps the setup available for correction. Demo runs continue to use fixtures without saving a fixture model as the Agent selection. Cancel, saved sessions, source coverage, the resident local-model unload control, and speech controls stay in the rail. Saved sessions exclude archived Cortex conversations. “Repeat last briefing” uses the newest visible session and repeats its captured profile, model, and reasoning configuration against fresh context.
- Launch is the initial screen and contains the APEX identity, four workspace buttons, Settings, and an optional DEMO/DEVELOPER indicator. Launch uses the APEX hero mark and a gold APEX wordmark. Its workspace buttons stay neutral glass with zinc labels; only each button’s icon uses the peer accent (Overview blue, Briefing gold, Cortex purple, Reports platinum); Settings stays neutral. The APEX badge in workspace chrome returns to Launch without resetting app-level activity. Navigation never collects telemetry or requests a cue. Overview before collection shows its centered identity card and **Collect Telemetry** (emerald). The Overview identity mark is slightly smaller than Launch before and after collection. Its glyph scales with the logo width; the logo, glyph, and status form a centered group with a separate gap before the action. Preflight cancellation leaves that card in place. After preflight proceeds, telemetry card shells appear with pending attention curtains; collection and briefing data gathering share the **Collecting data** glyph label. Reduced motion makes those reveals immediate. A usable snapshot opens the grid; failures without usable data show a centered error or no-data state with retry. A later refresh failure leaves an existing grid visible. The Briefing tab opens setup and generation without activation. Speech starts only after an explicit Prepare or Play action and never autoplays or regenerates on replay.
- Render a completed artifact as the opening message in the Briefing thread. Its heading marks the briefing as presented only after it has been visible.
- Summarize routine tool results compactly in the Briefing and Cortex threads. Errors, action approvals, and trust labels always render in full.
- Share telemetry domain components between Overview cards and the Briefing telemetry rail rather than maintaining separate renderings. The rail is one bordered glass scroll panel; each domain renders as an internal section with extra vertical padding and hairline separators, without its own card chrome. Before a usable snapshot is available, the Briefing rail shows Collect Telemetry with progress or retry state and keeps database-backed Reminders below it. Reminders report loading while their source is pending and offer a retry when unavailable. Overview cards retain their existing chrome and compact layout.
- Collapse the artifact's other captured evidence into a closed disclosure that shows its count, matching the per-item Evidence disclosures.
- Present generation failures as red text with an accessible status role, and keep detailed local-model lifecycle information in Cortex.

## Attention and Disclosure

Telemetry surfaces use four attention states:

```text
dormant -> pending -> active -> complete
```

- **Dormant:** Preserve settled glass and readable standby content.
- **Pending:** Reduce saturation and brightness while keeping the shell visible; show a local loading or unavailable state when that resource has not arrived.
- **Active:** Apply blue catch-light and reveal the body as the surface becomes relevant.
- **Complete:** Return to settled glass while preserving completed content.

Use staggered transitions when a workspace opens to guide attention. Telemetry, briefing generation, Cortex, and speech can progress independently; keep the shell spatially stable as their own status changes.

## Atmospheric Layering

The decorative sky stays behind the interface and ignores pointer input and assistive technology. Two deterministic SVG star planes scale with the viewport. Mouse movement shifts them by at most 3 and 8 pixels per axis on Home. There is no animation loop.

| State | Treatment |
| --- | --- |
| Home | Center a cobalt nebula and a small amber glow behind the mark. Hovering or focusing a star adds a local glow for Waiting, Start here or neutral status, in that order. |
| Workspace | Move the nebula to the top at 9% opacity and reduce star opacity to 45%. Put dense content on L1 glass. |
| Lynx open | The `lynxOpen` input adds violet light at the right edge. |
| Classic | Launch uses the Home sky. Workspaces use the quieter sky and retain the operational glow. |

Only transform and opacity transition. Reduced motion disables transitions and parallax. Hidden presentations stop responding to pointer movement.

## Typography

Use three typographic roles:

- **Exo 2:** Default interface copy, readable body content, descriptions, and conversational output.
- **Orbitron:** Structural landmarks such as navigation, project ranks, dialog titles and tracked uppercase eyebrows (10 to 12 px).
- **Monospace:** Repository slugs, issue numbers, timestamps, citations, keyboard chips and telemetry values.

Use uppercase text and wide tracking primarily for short operational labels. Avoid long uppercase body copy. Use tabular numerals for values that update or align vertically.

## Layout and Responsiveness

- Build structural layout from flexible tracks, content constraints, and bounded min/max sizing.
- Preserve fullscreen containment on wide desktop viewports where the bento HUD is designed to fit within the viewport.
- Switch to natural-height, vertically scrollable composition below `1280px` width or `821px` height.
- Apply additional compact spacing and scale adjustments below `768px` width.
- Preserve intentional internal scrolling for panels, trays, and telemetry streams.
- Use fixed pixel values when appropriate for borders, icons, focus rings, minimum interaction targets, deliberate maximum widths, and other bounded primitives.
- Avoid arbitrary fixed structural dimensions that prevent content from adapting.
- Workspace chrome shows four peer buttons in order: Overview, Briefing, Cortex, and Reports. Each uses its peer accent when selected (Overview blue, Briefing gold, Cortex purple, Reports platinum); on Launch, those buttons stay neutral glass with peer-colored icons only while header tabs still use the accent when selected, and Settings stays neutral. Launch also uses a gold APEX wordmark and the hero-sized APEX identity mark. The APEX name returns to Launch. On Launch, Settings and the optional mode indicator remain visible without diagnostics chrome. In workspaces, the left header flank collapses CPU and RAM into one expandable system pill (disk appears only when expanded); connector health keeps the same hover, click, and pin inspector. Overview uses three columns sized about 38% / 24% / 38%. The left column stacks Events over Market; the right stacks Email over Reminders. The four side cards share equal desktop dimensions and aligned row boundaries. The center places Weather in its upper third and a larger identity card in the lower two-thirds. After collection, the identity card places status beneath the glyph and a Set up briefing button below it; before collection, Collect Telemetry or Retry Telemetry occupies that action position. At widths below 1280px or heights below 821px, Overview uses natural-height, vertically scrollable cards ordered identity, Weather, Events, Email, Market, Reminders; identity and Weather span both columns until the 768px breakpoint, below which cards stack. Briefing shows profile and selected-model controls, the current or saved session with its linked conversation, and the telemetry rail in three columns. Before an artifact exists, the conversation area shows the session state; after completion, it renders the canonical artifact and supports follow-up. Below the compact breakpoint, Briefing stacks the conversation and exposes controls and telemetry through toggles.
- Overview and Briefing layout transitions use a short enter animation that is disabled under `prefers-reduced-motion`.

### Home and project workspaces

Keep the sticky header on one row. Anchor Lynx, the sync indicator and Settings at the right edge in every view. Use violet for Lynx. Its 460 px drawer overlays the inspector without resizing the workspace. Add a violet wash along the right edge while the drawer is open. Show the collapsible conversation rail in expanded view. The sync dot uses slate when idle, blue during a read or update and amber when sync needs attention. Keep the right controls visible while the project navigation scrolls horizontally on narrow screens.

Open Settings in one centered dialog across Home, project views, and Classic. **Manage projects** selects the Projects tab. Below 1024 px, wrap the five tabs above the content and keep the selected tab visible during keyboard navigation.

Place **All projects** at the left of Home and leave the center open. In a project, show the small APEX mark, **Home** and the project switcher on the left. Center the **Desk**, **Library** and **Activity** tabs in an elevated glass capsule. Underline the current view in blue. Place **New pin** and its **N** shortcut beside the right controls.

Use the Home sky across the full viewport. Float the header, project stars and the bottom dock over one continuous sky. Place the first four active projects in focus around the APEX mark. Give each star a white core, a dashed tether to its center, a visible rank and a name below the glow. Use amber for Waiting, cobalt for Start here and slate otherwise. On hover or keyboard focus, brighten the tether, light the sky behind the star and show the full cue and coverage in an elevated glass card. Keep positions stable across activity refreshes. Show one shortcut per project, giving **Waiting** precedence over **Start here**, then **Next up**.

Keep further focused projects in rank order and other active projects **On deck**. Include paused projects in **All projects**. Reveal editing actions on request. At narrow widths, keep the star centers fixed relative to the sky and truncate long labels. Let names wrap in the drawer. Restore focus and position on return. Keep motion off in reduced-motion mode.

Show valid destinations when a project is picked up. Preview where both projects will land before an exchange. Dropping an **On deck** project on a rank sends the displaced project to **On deck**. Offer insertion in **All projects** to keep both in focus. Escape or releasing outside a destination cancels the move. Provide the same choices by keyboard and tap, and offer **Undo** while the saved revision is current.

Open a star onto its **Desk** over the same sky. Switching projects opens the selected Desk. Give each object a recognizable source shape and a title. Keep **Start here** and **Waiting** visible as destinations. Preserve object order when slots wrap. An empty Desk offers one invitation to browse work. Center the **In focus** glass stage at up to 816 px. Browse starts collapsed. Use **Browse** or **B** to toggle it. Open **Issues** at 35% of the available width and restore saved desktop preferences. Show repository coverage on hover, focus or tap beside **Full Library**. Preserve at least 340 px for focus and 304 px for Browse. Show one pane at a time at 700 px or below, or when the panes cannot fit. Keep the desktop layout when switching to compact navigation.

Keep the **Start here** title and actions above the planet horizon. Reveal actions on hover or keyboard focus and keep them visible on touch screens. Expand the one-line private pin field on focus. Enter saves and Shift+Enter adds a line. Omit pins already in focus from recent pins.

Replace Browse results with inspection in the same pane. Return to the originating row and scroll position. Keep adding results possible without closing Browse. Show the insertion point during a drag and provide a button for placement. Show which roles would clear before returning an assigned object to the Library. Keep moving, assigning and removing objects available by keyboard and tap.

Keep **Library** controls in two rows at rest. Pair search with the List and Table switch, a single coverage icon and **+ Sources**. Keep filters, sort and grouping together below. Show bulk actions only while items are checked. Mark the inspected row with a cobalt edge, use monospace for identifiers and dates, and pair state colors with text. Open **Saved References** and **Notion Notes** as tabs in the Sources dialog.

Give **Library** the main pane and start inspection at 37% on wide screens. Keep title inspection separate from selection for placement. Use Title, Source, State and Updated columns when space allows and compact rows when it does not. Preserve the selected item and scroll position across presentation changes. On compact screens, open inspection on demand and provide a visible Back action. Show repository, item kind, number and known state beside GitHub results. Keep pending Notion notes separate from saved links.

Open project **Activity** on **Feed**. Group releases and merges by local day, newest first. Give each row a time, source icon, event kind, title and unread indicator. Identify prereleases. Group routine merges behind an expandable count and keep pinned or unclassified events individual. Place **Mark shown as read** with the Feed filters. Keep open issues and pull requests in Desk Browse and Library.

Use a filled segment for the active **Feed** or **Timeline** view. Place the observed local date range and latest usable sync beside **Inspect** on the right. Put unread dots before Feed timestamps and label event types with an icon and a pill.

Stack nonempty local Monday through Sunday weeks vertically in **Timeline**, newest first. Make each date heading collapsible. When a pull request opens and merges or closes in one week, show the final event with both dates. Keep events in separate weeks distinct. Show one empty state when the whole range is quiet.

Keep Timeline readable without horizontal scrolling while the shared inspector is open. Support keyboard navigation and limit **Prev** and **Next** to visible events. Highlight the selected event and restore the reading position when inspection closes or the user returns from Feed.

Put coverage next to the work it describes. **Manage projects** is available in **All projects** for enrollment, project focus, tracking, refresh, and collection details. Return focus to the opening control when the dialog closes.

## Domain-Specific Color

### Unified Tools selector

The Tools control belongs to APEX Agent and is scoped to the selected runtime. Its collapsed state shows the active profile or `Custom`, selected-tool count, and cumulative estimated schema tokens. Its expanded surface provides profile selection, search, APEX-family and MCP-server toggles, individual tool overrides, disabled availability reasons, group subtotals, select-all/clear actions, and the estimated next-request breakdown. Selection changes only which tools are offered to the Agent; MCP settings remain a separate permission boundary.

The local context meter uses monospace tabular numerals and displays used/available tokens. Neutral text is the default; amber is reserved for at least 80% utilization. Token estimates are diagnostics, not progress animation, and must remain readable without color.

### Cortex Agent and model selector

Cortex shows the APEX Agent (as Lynx by default, or a custom display name when set) with one model selector grouped by Cloud and Local. Model-supported controls appear below the selected model. The Agent card can show provider or local runtime, availability, and compact pricing, while the catalog stays in the model selector. Provider and runtime are information derived from the model, not separate routing controls.

Keep the Cortex heading visible when opening a conversation. The conversation rail keeps its heading, New Conversation button, and Active/Archived tabs in place while the list scrolls independently; the compact panel bounds that list rather than stretching the workspace. Programmatic message scrolling stays within the chat viewport.

The selected model determines which reasoning controls, hosted tools, local context options, and lifecycle controls make sense. The Briefing follow-up composer may expose its tool selector plus the selected model and supported reasoning choice. Its model menu groups Cloud and Local entries with their marks, availability, and pricing, while reasoning opens as a separate selector. Detailed runtime, context, and lifecycle controls stay in Cortex.

Treat `Configured` as credentials present but not provider-verified. Display verification and runtime-failure states with text and iconography, not color alone. `Verify access` remains a secondary action for the selected cloud model and must not be nested inside its model-selection button.

Weather conditions, market trends, provider badges, tool-result cards, demo/developer indicators, and data visualizations may use local palettes beyond the global state families.

- Keep local colors subordinate to global operational state.
- Do not reuse a global state treatment when the domain meaning conflicts with it.
- Use green and red for market movement only within an explicit financial context.
- Preserve sufficient contrast and provide text or iconographic meaning alongside domain color.
- Do not promote every local shade into a global design token.

## Motion and Accessibility

- Keep animation purposeful and tied to atmosphere, state transition, data activity, or direct interaction.
- Prefer slow breathing, staged flow, curtain reveal, and material response over arbitrary bouncing or continuous high-frequency motion.
- Respect `prefers-reduced-motion` across every animation family, including atmosphere, weather, logo breathing and surges, status LEDs, border rotation, signal flow, speech waveform, and attention transitions.
- Preserve visible keyboard focus, semantic structure, meaningful labels, adequate contrast, and minimum interaction targets.
- Ensure content remains available and understandable when motion and glow are disabled.

## Decision Priority

1. Clarity
2. Readability and accessibility
3. Information hierarchy
4. Consistency with existing components and tokens
5. Effective state communication
6. Material and atmospheric quality
7. Explicit product intent

Explicit feature requirements may override default treatments, but deviations should preserve accessibility and avoid creating conflicting state semantics.

When a visual change introduces a new runtime state, update the state semantics here only if that meaning is reusable across the HUD. Keep feature-local behavior in the owning component and its tests.
