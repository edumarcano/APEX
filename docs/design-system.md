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

## State Semantics

Color meaning depends on the state system in which it appears. Do not assume one color has a single meaning across every component.

Pair state color with text, icons, shape, motion, or an accessible label. Never rely on color alone.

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

## Attention and Disclosure

Telemetry surfaces use four attention states:

```text
dormant -> pending -> active -> complete
```

- **Dormant:** Preserve settled glass and readable standby content.
- **Pending:** Reduce saturation and brightness while keeping the shell visible; show a local loading or unavailable state when that resource has not arrived.
- **Active:** Apply blue catch-light and reveal the body as the surface becomes relevant.
- **Complete:** Return to settled glass while preserving completed content.


## Atmospheric Layering

The decorative sky stays behind the interface and ignores pointer input and assistive technology. Two deterministic SVG star planes scale with the viewport. Mouse movement shifts them by at most 3 and 8 pixels per axis on Home. There is no animation loop.

| State | Treatment |
| --- | --- |
| Home | Center a cobalt nebula and a small amber glow behind the mark. Hovering or focusing a star adds a local glow for Waiting, Start here or neutral status, in that order. |
| Workspace | Move the nebula to the top at 9% opacity and reduce star opacity to 45%. Put dense content on L1 glass. |
| Lynx open | The `lynxOpen` input adds violet light at the right edge. |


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

### Home and project workspaces

Keep the sticky header on one row. Anchor Lynx, the sync indicator and Settings at the right edge in every view. Use violet for Lynx. Its 460 px drawer overlays the inspector without resizing the workspace. Add a violet wash along the right edge while the drawer is open. Show the collapsible conversation rail in expanded view. The sync dot uses slate when idle, blue during a read or update and amber when sync needs attention. Keep the right controls visible while the project navigation scrolls horizontally on narrow screens.

Open Settings in one centered dialog across Home and project views. **Manage projects** selects the Projects tab. Below 1024 px, wrap the five tabs above the content and keep the selected tab visible during keyboard navigation.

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

## Lynx controls

Keep the model selector and supported reasoning options beside the composer. Show the active scope above the conversation. Group source links with each briefing observation and keep coverage limits available in a disclosure.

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
