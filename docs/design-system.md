# APEX Design System

This reference defines the visual and interaction language for contributors working on the React HUD. It explains the design intent and reusable rules rather than individual component implementation; runtime ownership belongs in [Architecture](architecture.md), and frontend code conventions live in the [Frontend Guide](../frontend/README.md).

The meaning of the APEX mark and its relationship to the product and Agent names is documented in [Identity and Naming](identity-and-naming.md).

## Home and project screens

Keep the APEX crest centered above Home. Show focus projects as peers.
Use the star core, surrounding dust and brightness to express different
kinds of activity. Keep motion optional. Opening a deck project starts at
its own star. The return echo follows a saved change.

Inside a project, reserve gold for the bookmark cue. Keep the horizon
continuous behind scrolling thoughts and the composer clear of the last
row. Settings keeps one frame across categories and scrolls its content.
Lynx uses a contour mark with a soft halo that shrinks on first send.

## Visual Direction

APEX uses a dark, cinematic operations look built around atmospheric lighting, metallic transitions, glass surfaces, and mission-control details. The background and identity effects should frame the interface without making project details or controls harder to read.

Prioritize clarity, accessibility, and information hierarchy over atmosphere. Visual effects should reinforce system state, depth, or interaction rather than compete with content.

## Color Families

Use the [workspace tokens](../frontend/src/index.css) for surfaces, text and focus. Keep project colors consistent across Home, previews and the horizon. Use gold for capture, bookmarks and active reminders, violet for Lynx and rose for destructive actions.

## State Semantics

Color meaning depends on the state system in which it appears. Do not assume one color has a single meaning across every component.

Pair state color with text, icons, shape, motion, or an accessible label. Never rely on color alone.

## Material System

### Glass surfaces

| Layer | Material | Placement |
| --- | --- | --- |
| L0 | Void gradient from `#04060B` to `#070B14` | Viewport |
| L1 | 72% workspace glass, 16 px blur, 13% slate border | Library and History reading surfaces |
| L2 | 86% elevated glass, 18 px blur, 20% slate border and top highlight | Project heading and bookmark |
| L3 | 94% overlay glass, 20 px blur, crisp border, shadow and scrim | Projects and Settings dialogs |

Use 6 px translucent scrollbars on both axes in Chromium and WebView2. Browsers without WebKit scrollbar selectors use their native thin width.

- Use translucent near-black glass for primary workspace panels and interactive shells.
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

Keep the crest and primary navigation stable as panels open. Pair freshness indicators with coverage details. Use monospace timestamps for History and align the resource strip with tabular numerals. Confirm destructive actions in the workspace.

## Attention and Disclosure

Keep the workspace visible while a panel loads. Show loading, empty and unavailable states in the affected panel. Preserve readable content when a refresh fails and show when the data was last updated.

## Atmospheric Layering

Keep the canvas behind interactive controls and labels readable over moving dust. Preserve space for the glow around each star, including project management and creation previews.

Use a slower cadence for ambient motion on Home and inside projects. Flights and direct feedback can draw at display speed. Respect pause and reduced motion throughout the workspace.

## Typography

Use three typographic roles:

- **Exo 2:** Default interface copy, readable body content, descriptions, and conversational output.
- **Orbitron:** Structural landmarks such as navigation, project names, dialog titles and tracked uppercase eyebrows (10 to 12 px).
- **Monospace:** Repository slugs, issue numbers, timestamps, citations, keyboard chips and metrics.

The browser and desktop builds load [local font faces](../frontend/src/fonts.css) from the application bundle. Keep the [license](../frontend/public/fonts/OFL.txt) with the fonts. The [workspace tokens](../frontend/src/index.css) use Orbitron 700 for project titles and Exo 2 at 400 for body text. Use Exo 2 at 600 for emphasis. The other bundled weights and italic face support existing controls and formatted text.

Use uppercase text and wide tracking primarily for short operational labels. Avoid long uppercase body copy. Use tabular numerals for values that update or align vertically.

## Layout and Responsiveness

- Build structural layout from flexible tracks, content constraints, and bounded min/max sizing.
- Keep the workspace within the viewport and let long lists scroll inside their panels.
- Preserve title and navigation positions when opening Library or Lynx on wide screens.
- At narrow widths, collapse secondary labels before controls overlap. Retain keyboard access and accessible names.

### Home and project workspaces

Drag between open areas to move projects or drop on another star to swap. Keep Arrange available for keyboard users. Match project names to their stars on hover and focus. Reserve optional project logos for management, the project heading and the switcher. Keep the crest exterior blue. Use gold at rest and on save, violet for Lynx, green for sync and red for errors in the core.

Expand thought actions in place and keep capture separate from Edit. Use Active, Completed and Archived in projects and General. Open Library on Browse and keep Issues separate from pull requests and releases in Activity.

Use one to four peer stars when there are active projects. The deck can grow independently. Keep the centered crest clear of header actions. With no projects, offer General capture and project creation.

Support keyboard and tap access when arranging projects. Preview exchanges and offer Undo while the revision remains current. Spotlight is optional.

Place the bookmark above groups and thoughts. Keep the return control alongside the project name, Library and History, even with one project. The composer stays accessible while the final thought scrolls fully into view.

Use Library for saved references and cached GitHub items. Keep selected issues readable without a colored left border. Use History for chronological sessions and earlier versions. Keep unfinished writing available across views.

Open Settings in a centered frame with a category rail and an independently scrolling content area. Project names, colors, logos and sources belong in Projects.

## Lynx controls

Keep the model selector and supported reasoning options beside the composer. Show the active scope above the composer. Offer its shortcuts only on the empty screen and disable them while the user has a draft. Show an attached item with a remove control before sending. For read-only history, explain why and point to **New conversation**.

Give the answer the same Markdown layout during streaming and after reload. Keep copy and retry secondary. When a turn has sources, group them under one collapsed **Sources consulted** disclosure. Show unavailable items without a link. Keep historical briefing evidence in its own reader.

## Motion and Accessibility

- Keep animation purposeful and tied to atmosphere, state transition, data activity, or direct interaction.
- Prefer slow breathing, staged flow, curtain reveal, and material response over arbitrary bouncing or continuous high-frequency motion.
- Respect `prefers-reduced-motion` across every animation family, including sky movement, logo effects and attention transitions.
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
