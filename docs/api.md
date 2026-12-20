# APEX API

This is the behavioral reference for APEX's loopback HTTP API at `http://127.0.0.1:8000`. It explains workflows, ownership, and meaningful errors. FastAPI's generated [`/docs`](http://127.0.0.1:8000/docs) and [`/openapi.json`](http://127.0.0.1:8000/openapi.json) are the canonical exhaustive request and response schemas.

The API has no authentication and is intentionally bound to loopback. A request whose Host is not `127.0.0.1` or `localhost` (any port) is rejected with HTTP 400 before routing. `APEX_ALLOWED_ORIGINS` controls browser CORS policy, including the Windows desktop shell's `http://tauri.localhost` origin; when set, its comma-separated values replace the defaults. CORS does not authorize non-browser clients or make remote binding safe. See [Configuration](configuration.md) and [Privacy](privacy.md).

The included [`uv run apex`](cli.md) command is a thin loopback client for a focused subset of these routes. It does not add routes or bypass their validation, action version checks, or runtime-mode behavior.

Use the sections below for operation behavior and examples. For a typical integration:

- Check readiness before submitting work.
- Create a conversation for an Agent request, or a briefing session for a briefing.
- Poll saved run/session state or subscribe to run events for asynchronous work.
- Read the current action version or context-review revisions before making a decision.

## Portfolio

`GET /api/v1/portfolio` returns an eight-week UTC window and projects in enrollment order. Rows contain repository IDs and collection coverage, in-window release and pull request items, and pin counts and markers. Each repository includes up to two cached open pull requests and two open issues, regardless of their age. Pin text is available through the dedicated pin routes. The read includes tracked projects by default. Use `?include_inactive=true` to include untracked projects.

Each project has a local `focus` of `active` or `paused`. New enrollments and projects upgraded from a schema before v6 default to `active`. Tracked paused projects stay visible to the API and can still refresh. Untracking and restoring a project preserve its saved focus and pins.

| Operation | Behavior |
| --- | --- |
| `POST /api/v1/portfolio/projects` | Enrolls a project and one repository using `{"name":"Atlas","repository":"sample/atlas"}`. Repository slugs are case insensitive. Use an `owner/repo` slug of up to 39 characters for the owner and 100 for the repo. Display names are trimmed and limited to 100 characters. |
| `PATCH /api/v1/portfolio/projects/{project_id}` | Updates `name`, `tracked`, or `focus`. Supply at least one field. Null and invalid values return `422`. Untracking hides the row while preserving its ID and position. Set `tracked` to `true` to restore it. Unknown or out-of-scope projects return `404`. |
| `POST /api/v1/portfolio/repositories/{repository_id}/refresh` | Refreshes one tracked repository. Returns the saved coverage on `200`, including an upstream failure. Returns `404` for an unknown, untracked, or out-of-scope repository, `409` during a duplicate refresh, and `429` with `Retry-After` in seconds during cooldown. A `429` body includes `scope`, either `repository` for this repository or `provider` for a shared GitHub limit. |

Enrollment and project edits return the saved project row on `200`. Posting an existing enrollment with its current display name returns the same project and restores it if it is inactive. Its pins and position are preserved. Posting the same repository with a different name returns `409`. Invalid input returns `422`.

The server selects the scope for every request. Clients editing projects, refreshing repositories, or reading project details and pins from a loaded view can send its `mode` in the `X-APEX-Portfolio-Mode` header. If the active mode has changed, the operation returns `412`. Production starts empty. The development sandbox uses synthetic activity in a separate partition, and demo takes precedence with a temporary in-memory portfolio. Refresh in either synthetic mode returns the saved repository without contacting GitHub.

Refresh reports `never_checked`, `complete`, `partial`, or `failed` coverage with separate times for the last attempt, usable observation, and complete check. A complete check may return zero events. A partial check can retain both new observations and earlier cached data. A failed check preserves cached items. The repository outcome may include `retry_at`. Read the timeline again for saved items and older activity retained during incomplete coverage or a shared cooldown.

When GitHub reports a different repository at a saved slug, the repository and its activity stay in the timeline and their link URLs are null until APEX verifies the saved identity again. Pins keep their original anchors.

Each repository exposes a persistent `link_revision` starting at zero. It increases whenever the effective repository URL changes, including when APEX blocks or restores the link or verifies a different canonical slug. Refreshes that preserve the URL keep the same revision.

### Projects home and references

`GET /api/v1/portfolio/home` reads tracked projects in enrollment order and returns the current `mode`, project-choice `revision`, and `projects`. Each row includes its Active or Paused state, optional `shortlist_position`, `start_here`, and `waiting` with an optional `waiting_reference`. For pin roles, Home shows up to 512 characters of current pin text. Reference management retains the saved label. Deleted pins show as unavailable. When Start here is empty, `next_up` can contain the latest Next up pin's ID and up to 240 characters of its text. Clients display active shortlist rows by position and keep other groups in enrollment order. Pausing or untracking preserves the position and selections. Portfolio v8 profiles start with an empty shortlist.

The following paths are relative to `/api/v1/portfolio/projects/{project_id}`. Reference operations are scoped to a tracked project. Reads and writes in this table require `X-APEX-Portfolio-Mode` from the displayed home. The home read can discover the active mode without a header, or check the supplied mode. These routes use local storage and return `Cache-Control: no-store`.

Home supports these additional `PATCH /choices` actions for active, tracked projects. Each operation commits once against `expected_revision`. A stale revision returns `409`. Undo submits the inverse against the revision immediately following the move.

| Action | Result |
| --- | --- |
| `exchange` with `target_id` | Swap ranks with the focused target. If the source is On deck, the target moves to On deck. |
| `insert` with `target_id` | Place an On deck project immediately before the focused target, keeping both in focus. |
| `undo_insert` with `target_id` | Return the inserted project to On deck and shift the target and all later saved positions back by one. The target must occupy the next saved slot. |
| `restore` with `position` | Return an On deck project to a vacant saved `shortlist_position` after leaving focus. Use the stored value, which can differ from the visible rank. |

| Operation | Behavior |
| --- | --- |
| `PATCH /choices` | Accepts `expected_revision` and an `action`. Use `enter`, `leave`, `move_up`, or `move_down` for the shortlist. A move swaps positions with the neighboring active, tracked shortlist row. Use `focus` with `focus: "active"` or `"paused"`, `start_here` with a nullable `reference_id`, or `waiting` with a nullable `waiting` object. Waiting requires a same-project `reference_id`, a 1–200 character `reason`, or both. Returns `204`. |
| `GET /desk` | Returns the project-choice `revision`, project `desk_revision`, ordered reference objects in `items`, nullable `start_here_id` and nullable `waiting` choice. |
| `POST /desk/placements` | Add ordered sources and optionally assign a role in one transaction. Returns the complete saved Desk. |
| `PUT /desk` | Send both displayed revisions, the complete ordered list of reference IDs in `items`, and nullable `start_here_id` and `waiting_id`. Supply at most one of `pin_id` or `github_item_id` to place a cached project source. The transaction reuses or creates its saved reference. Returns the saved Desk. |
| `GET /references` | Returns the current `revision`, nullable `start_here_id`, and saved reference objects. The `pin_completed` flag identifies completed pins without fetching their contents. |
| `GET /attachment-context` | Returns the current revision and desktop attachment metadata for an optional same-project `reference_id`. The source is null when the reference uses another kind or the request omits its ID. |
| `POST /reference-candidates` | Searches the cache using a JSON body such as `{"kind":"github","query":"review","offset":0}`. Use `kind: "pin"` for private pins. Search by title, repository or number. Pin searches accept `next_up_only`. Use up to 200 characters for `query` and advance `offset` by 25 while `has_more` is true. Responses include `candidates`, saved reference IDs where available and per-repository open work `coverage` for GitHub. A null item state means the cache cannot confirm it. |
| `POST /references` | Saves `source` and an optional `title` with `expected_revision`. Returns the reference with its new local ID on `201`. |
| `PUT /references/{reference_id}` | Replaces the saved source and title using the same body as creation. Returns the reference with the same ID on `200`. |
| `DELETE /references/{reference_id}?expected_revision={revision}` | Removes the reference and clears its Start here and Waiting selections. A Waiting reason survives when present. The source item or pin stays saved. Returns `204`. |

References return `id`, `project_id`, `title`, typed `source`, `available`, and nullable `url`. The source can be `{"kind":"link","locator":"https://example.test/plan"}`, `{"kind":"github","item_id":"cached-item-id"}`, or `{"kind":"pin","pin_id":"local-pin-id"}`. GitHub items and pins use existing same-project IDs. If the title is omitted, the server uses the cached title, the pin's label, a link's hostname, or a coding app's thread label. HTTP(S) links require a hostname and accept zero credentials. Claude, Codex, Cursor, T3, VS Code, VS Code Insiders, and Windsurf thread locators are copyable. APEX saves locators without contacting their destinations. If a cached target disappears or its GitHub link is blocked, the saved title and source ID remain available for repair.

GitHub-backed references also carry `repository: {id, link: {url, revision}}` when the repository is known. The repository URL is null during an identity block. Clients share these revisions with the Portfolio projection, refresh results, and open-work pages. Withhold an item URL when its repository observation differs from the latest known revision or link. A newer verified repository URL permits a new cache read of the reference. Other reference types return a null `repository`.

A `local_file` source contains a `filename` and an opaque `binding_id` from the Windows desktop picker. Its `url` and `repository` are null. The `available` flag describes the saved metadata. The desktop app checks actual file availability on preview. Omit `title` for attachments. Creation uses the filename as the title and the binding ID as the reference ID, so retrying the same selection can return the same row. Relinking retains the title used for sorting and displays the new filename. File paths and contents stay in the native preview flow.

The choice revision is per partition. It advances on choice and reference writes and on changes through the enrollment and project-management routes. It excludes cache refreshes and pin edits. A stale write returns `409` with the previous state intact. Read the current home or reference list and reapply the intended change after review. A mismatched mode returns `412`, an invalid request or missing required header returns `422`, and an unknown or cross-project target returns `404`. Validation responses omit the submitted content.

### Place sources on Desk

Send `POST /api/v1/portfolio/projects/{project_id}/desk/placements` with the displayed `X-APEX-Portfolio-Mode` and both revisions from the same Desk snapshot.

| Field | Meaning |
| --- | --- |
| `revision`, `desk_revision` | Current choice and layout revisions. |
| `sources` | Ordered array of 1–100 objects with `kind` (`reference`, `pin` or `github`) and the corresponding local `id`. Select each source once, including across saved aliases. |
| `before_reference_id` | Optional existing placement before which to insert new sources. Omit to append. |
| `role` | Optional `start_here` or `waiting` for a single source. The previous role holder stays in focus. |

For example, `{"revision":7,"desk_revision":3,"sources":[{"kind":"pin","id":"<pin-id>"}],"role":"waiting"}` places a pin and assigns Waiting while preserving its independent reason. Use the actual pin ID and displayed revisions.

Existing placements retain their positions. New sources reuse saved references where possible. A failed request saves nothing. On `409`, reload the Desk and review the change before submitting again. To undo a successful change, send the prior order and role IDs to `PUT /desk` with both returned revisions.

### Project Library search

Send `POST /api/v1/portfolio/projects/{project_id}/library/query` with the displayed `X-APEX-Portfolio-Mode` and a JSON body. For example, `{"scope":"issues","query":"owner/repo#172"}` looks for a confirmed open issue across the tracked project's cache. An empty object searches the entire local collection.

| Field | Accepted values |
| --- | --- |
| `key` | Pass a row key such as `{"kind":"pin","id":"?"}` to fetch at most one matching row without paging. The kind must be `github`, `pin`, `reference` or `notion`. Other filters still apply. |
| `scope` | `all` (default), `issues` and `pull_requests` for confirmed open work, `pins` for active pins, or `saved` for links, documents and threads |
| `query` | Up to 200 characters. Searches visible titles, saved labels, pin text, permitted anchors, repository names, numbers and source metadata. |
| `source` | `github`, `pins`, `documents`, `links`, `threads` or `notion` |
| `state` | One of `issue`, `pull_request`, `release`, `draft`, `open`, `closed`, `merged`, `published`, `history`, `unknown`, `active`, `note`, `next_up`, `done`, `review`, `saved`, `in_focus` or `unavailable` |
| `sort`, `group_by_source` | `recent` (default), `oldest` or `title`. Set `group_by_source` to `true` to sort within sources. Missing dates sort last. |
| `cursor` | Pass the previous `next_cursor` with the same project, mode and query options. A null `next_cursor` ends the result set. Restart from page one after a `409`. |

Each page returns up to 25 `rows`, a local match count (`total`), per-repository `coverage` and `repository_links`, plus `revision` and `desk_revision`. Partial coverage can leave work unconfirmed. Use `{"state":"unknown"}` to find those items. A missing item in an open feed does not establish closure.

Pin-only searches return repository links with empty feed coverage because anchor visibility can affect matches. Discard a page if its links conflict with a newer observation. Cursors expire on backend restart or when the matching snapshot changes.

Use the typed `key` to distinguish GitHub items, pins, references and pending Notion notes. A saved item appears once with its preferred `reference_id`, placement and role flags. Use `number_label` for display when a GitHub number exceeds JavaScript's safe integer range. Pending notes require a versioned review decision. Query again after a pin edit, refresh or access change even if both revisions stay the same.

### Notion project notes

Use `/api/v1/portfolio/projects/{project_id}/notion` with the displayed `X-APEX-Portfolio-Mode`. Each operation returns a local snapshot with the mapped source, connection status, last successful read, pending notes and a `truncated` flag. Responses use `Cache-Control: no-store`.

Connect with `PUT` only when no page is mapped. Send the displayed `source.generation` in `X-APEX-Notion-Generation` for refresh and disconnect. If another window changed the mapping, reload the local snapshot after `409`. Only `POST /refresh` reads Notion.

Pass the pending note's opaque `version` in the JSON body of Keep or Dismiss. Keep saves an ordinary project link. Read references again for the current project-choice revision before selecting Start here.

### Catch up on shipping

Each cached project includes `has_caught_up`, which is true after its first saved acknowledgement, even when the acknowledged items have aged out of the eight-week window. Timeline items and routine merge details include `acknowledged` for each local item ID. Profiles upgrading from a schema before v8 start without acknowledgements.

Send `POST /api/v1/portfolio/projects/{project_id}/catch-up` with `{"item_ids":["local-release-id","local-pr-id"]}`. Submit 1 to 100 local IDs for published releases or merged PRs represented in the displayed view. The request requires `X-APEX-Portfolio-Mode` set to that view's `mode`. The response returns `200` with `{"acknowledged_item_ids":["local-release-id","local-pr-id"]}`. Duplicate IDs are returned once in request order.

The write is atomic. A missing or invalid mode header returns `422`, and a mode that differs from the active mode returns `412`. An unknown, untracked, or out-of-scope project returns `404`. A malformed body or any ineligible ID returns `422` and leaves the batch unsaved. Retrying the same IDs succeeds after they leave the window. A refresh that discovers an older merge leaves it unacknowledged until its ID is submitted. The route uses local storage and returns `Cache-Control: no-store`.

### Cached work details

| Operation | Behavior |
| --- | --- |
| `GET /api/v1/portfolio/projects/{project_id}/open-work?kind=pull_request` | Lists cached open work by source update time, newest first. Use `kind=issue` for issues. |
| `GET /api/v1/portfolio/projects/{project_id}/routine-merges` | Lists in-window merges labeled `dependencies` or `maintenance` in the historical pull request feed, matched case-insensitively. Pinned merges and merges with unknown classification remain individual timeline items. |

Both reads use the local cache. Set `limit` from 1 to 100 (default 25) and pass `next_cursor` as `cursor` to continue. Equal source timestamps sort by descending local item ID.

Every open-work page includes `coverage` and `repository_links` keyed by all project repository IDs, even when the page is empty. Each link contains the repository's `url` and its `link_revision` as `revision`. Both maps and the items reflect the same cache snapshot. The revision can advance between pages even when the URL returns to an earlier value or the feed's last attempt stays the same.

Open pull requests and issues are checked separately under the verified repository identity, up to two pages of 50 records each. The pull request feed supplies PR membership and draft status. A refresh skips an open feed until its recorded retry time and can still check the other feeds when the repository and provider cooldowns allow.

Each open feed records its last attempt, usable observation, and complete check. A complete check replaces that feed's membership, including an empty result. Under partial coverage, `confirmed_count` counts items seen in the latest usable check and `cached_count` includes older unconfirmed items. After a failure those values describe the dated cache. Zero items under incomplete coverage leaves the provider total unknown.

### GitHub issue detail

Use `GET /api/v1/portfolio/projects/{project_id}/issues/{item_id}` when the user opens an issue. Pass the local item ID from In flight, a GitHub reference, or an issue pin, and send the displayed `X-APEX-Portfolio-Mode`. The server resolves the issue within the tracked project. A saved issue can still open after it leaves the open-work list.

The response includes `item_id`, `repository_id`, `link_revision`, the repository slug in `repository`, `number`, `title`, `state` (open or closed), `body` (Markdown or an empty string), `labels` (names), `milestone` (title or null), and `url`. Treat Markdown as untrusted input. Use the verified GitHub URL only while the repository link is current.

This read returns `Cache-Control: no-store`. Production verifies the repository and requests the issue from GitHub on demand. Demo and the development sandbox use synthetic content. A failed read leaves the saved reference intact.

| Status | Meaning |
| --- | --- |
| `403` | GitHub denied access. |
| `404` | The issue is unavailable, outside the tracked project, or invalid. Descriptions over 256 KiB are rejected. |
| `409` | The repository or issue identity could not be verified. Refresh after a rename before reopening the issue. |
| `412` / `422` | The displayed mode changed or the required mode header is missing or invalid. |
| `423` | Another repository operation is in progress. Retry when it finishes. |
| `429` | A cooldown applies. Respect `Retry-After` before retrying. |
| `503` | The service or GitHub is unreachable or temporarily unavailable. A GitHub `Retry-After` pauses reads of the affected issue or, if repository verification failed, the whole repository until the deadline. |

### Private pins

Pins attach to a project or a cached release, pull request, or issue. Item pins keep their local anchor and label after an item leaves the timeline or open-work results. The private pin object includes `status` and `source_url`. The source link comes from the current validated cache and is null for project pins or when the item link is unavailable. Pin operations use the local profile and work during a GitHub outage.

| Operation | Behavior |
| --- | --- |
| `GET /api/v1/portfolio/projects/{project_id}/pins` | Lists pins by creation time, newest first. Set `status=next_up` to list only Next up pins by last update, newest first. Equal timestamps sort by descending pin ID. |
| `GET /api/v1/portfolio/pins/{pin_id}` | Returns the exact saved pin, including pins on paused or untracked projects in the current partition. |
| `GET /api/v1/portfolio/resume` | Returns `{"projects": [{"project_id": "...", "pin": {...}, "total": 2}]}` with one entry per tracked, active project that has Next up pins. Projects stay in enrollment order. Each entry contains the latest updated Next up pin, with descending pin ID breaking ties, and the project's total Next up count. |
| `POST /api/v1/portfolio/projects/{project_id}/pins` | Creates a pin with a client-generated UUID `id`, `text`, and optional `item_id` and `status`. Status can be `note`, `next_up`, or `done`. New and migrated pins default to `note`. |
| `POST /api/v1/portfolio/projects/{project_id}/pins/{pin_id}/lifecycle` | Requires `X-APEX-Portfolio-Mode`. Send `{"action":"complete","expected_revision":1,"revision":4,"desk_revision":2}` with the pin revision and both revisions from the Desk. Returns the updated `pin` and `desk` objects. Use `"action":"undo"` with the three returned revisions to restore the prior status, position and roles in the same session. Stale revisions or unavailable Undo return `409`. |
| `PATCH /api/v1/portfolio/pins/{pin_id}` | Updates `text`, `status`, or both when `expected_revision` matches. Use `note` to reopen without placement. Setting `done` returns `409`. Use the lifecycle route to complete a pin. Supply at least one edit. Null values return `422`. The response contains the updated pin and revision. |
| `DELETE /api/v1/portfolio/pins/{pin_id}?expected_revision={revision}` | Removes the pin if its revision matches and returns `204`. The source item stays in the cache. |

Completion removes the pin from focus and clears its roles while keeping any Waiting reason. Reopen a completed pin before placing it, assigning a role or using it to repair a Desk reference. These operations return `409` while the pin is complete.

Set `limit` from 1 to 100 (default 25) on pin lists. Pass `next_cursor` as `cursor` to continue, keeping the same project, mode, and filter. A null cursor marks the end.

Pin text is trimmed and must contain 1 to 2,000 characters. A create retry that matches the original text, anchor, and status returns the current saved pin, including later edits. A stale revision or an attempt to reuse a conflicting or retired pin ID returns `409`. Read the current pin before retrying an edit. An unknown target, one outside the active partition, or an item anchor owned by another project returns `404`. Private pin and Resume responses use `Cache-Control: no-store` and honor the displayed-mode header.

## Route index

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Compatibility health response |
| GET | `/api/v1/health/live` | Process liveness |
| GET | `/api/v1/health/ready` | Local runtime readiness |
| GET | `/api/v1/runtime` | Identity of the backend serving the selected data profile |
| GET | `/api/v1/device-context` | Coordinate-free location permission, availability, source, and freshness |
| GET | `/api/v1/config` | Interface boot configuration, including `ui_experience` |
| GET | `/api/v1/portfolio` | Project timeline projection for the active data scope |
| GET | `/api/v1/portfolio/home` | Read the local Projects home |
| POST | `/api/v1/portfolio/projects` | Enroll one repository as a project |
| PATCH | `/api/v1/portfolio/projects/{project_id}` | Set project name, focus, or tracking |
| PATCH | `/api/v1/portfolio/projects/{project_id}/choices` | Save project choices against the displayed revision |
| POST | `/api/v1/portfolio/projects/{project_id}/library/query` | Search and page through the tracked project's local collection |
| GET | `/api/v1/portfolio/projects/{project_id}/desk` | Read the saved Desk for a tracked project |
| POST | `/api/v1/portfolio/projects/{project_id}/desk/placements` | Place ordered local sources and optionally assign a role |
| PUT | `/api/v1/portfolio/projects/{project_id}/desk` | Save placements and roles against both displayed revisions |
| GET | `/api/v1/portfolio/projects/{project_id}/references` | Read saved references and the current revision |
| GET | `/api/v1/portfolio/projects/{project_id}/attachment-context` | Check the desktop attachment revision and metadata |
| POST | `/api/v1/portfolio/projects/{project_id}/reference-candidates` | Search cached items or pins using a JSON body |
| POST | `/api/v1/portfolio/projects/{project_id}/references` | Save a new project reference |
| PUT | `/api/v1/portfolio/projects/{project_id}/references/{reference_id}` | Replace the source of a saved reference |
| DELETE | `/api/v1/portfolio/projects/{project_id}/references/{reference_id}` | Remove a saved reference |
| GET | `/api/v1/portfolio/projects/{project_id}/notion` | Read local intake and connection status |
| PUT | `/api/v1/portfolio/projects/{project_id}/notion` | Map a parent page using `page_url` |
| DELETE | `/api/v1/portfolio/projects/{project_id}/notion` | Disconnect the page and clear intake |
| POST | `/api/v1/portfolio/projects/{project_id}/notion/refresh` | Read direct child pages and update previews |
| POST | `/api/v1/portfolio/projects/{project_id}/notion/notes/{note_id}/{action}` | Use `keep` to save a link or `dismiss` to hide this version |
| POST | `/api/v1/portfolio/projects/{project_id}/catch-up` | Acknowledge a batch of local shipped item IDs |
| POST | `/api/v1/portfolio/repositories/{repository_id}/refresh` | Collect GitHub activity for a tracked repository |
| GET | `/api/v1/portfolio/projects/{project_id}/open-work` | List cached open pull requests or issues |
| GET | `/api/v1/portfolio/projects/{project_id}/issues/{item_id}` | Read one GitHub issue on demand |
| GET | `/api/v1/portfolio/projects/{project_id}/routine-merges` | List cached routine merges in the timeline window |
| GET | `/api/v1/portfolio/projects/{project_id}/pins` | List private pins for a project |
| GET | `/api/v1/portfolio/pins/{pin_id}` | Read one private pin |
| GET | `/api/v1/portfolio/resume` | Read the leading Next up pin for each eligible project |
| POST | `/api/v1/portfolio/projects/{project_id}/pins` | Create a private project or item pin |
| POST | `/api/v1/portfolio/projects/{project_id}/pins/{pin_id}/lifecycle` | Complete a pin or undo completion |
| PATCH | `/api/v1/portfolio/pins/{pin_id}` | Edit a private pin using its saved revision |
| DELETE | `/api/v1/portfolio/pins/{pin_id}` | Remove a private pin using its saved revision |
| GET | `/api/v1/settings` | Resolved runtime settings |
| PATCH | `/api/v1/settings` | Persist runtime-setting changes |
| GET | `/api/v1/google-calendar/calendars` | Readable Google Calendar choices for Runtime Settings |
| GET | `/api/v1/diagnostics` | Host resource diagnostics |
| GET | `/api/v1/briefing-profiles` | Built-in briefing profiles and whether each can generate |
| POST | `/api/v1/briefing-sessions` | Admit an asynchronous generation for an available profile |
| GET | `/api/v1/briefing-sessions` | Saved briefing-session summaries for the active partition |
| GET | `/api/v1/briefing-sessions/{session_id}` | Saved briefing-session detail and completed artifact |
| GET | `/api/v1/briefing-sessions/{session_id}/evidence/{evidence_id}` | Evidence captured by a completed session |
| POST | `/api/v1/briefing-sessions/{session_id}/presented` | Idempotently acknowledge the first presentation |
| GET | `/api/v1/briefing-sessions/{session_id}/speech` | Speech-preparation status and canonical-artifact binding |
| POST | `/api/v1/briefing-sessions/{session_id}/speech/prepare` | Prepare optional grounded speech and cache local audio |
| POST | `/api/v1/briefing-sessions/{session_id}/speech/play` | Play previously cached briefing audio |
| POST | `/api/v1/briefing-sessions/{session_id}/speech/stop` | Stop only this session's preparation or playback |
| GET | `/api/v1/reminders` | Active reminders |
| GET | `/api/v1/reminders/task` | Exact selected-list task detail (`id=todo:…`) |
| GET | `/api/v1/reminders/completed` | Live bounded completed reminders |
| POST | `/api/v1/reminders` | Create a reminder |
| POST | `/api/v1/reminders/complete` | Complete or dismiss one reminder |
| POST | `/api/v1/reminders/update` | Update one active Microsoft To Do task |
| POST | `/api/v1/reminders/delete` | Delete one confirmed Microsoft To Do task |
| POST | `/api/v1/reminders/reopen` | Reopen one completed Microsoft To Do task |
| POST | `/api/v1/reminders/sync` | Reviewed local reminder synchronization |
| POST | `/api/v1/reminders/dismiss` | Dismiss a reviewed uncertain local reminder |
| POST | `/api/v1/activity/reports` | Receive one local external activity report |
| GET | `/api/v1/activity/reports` | List reports in the current partition |
| GET | `/api/v1/activity/report-folder/status` | Read local report-folder readiness and latest scan status |
| POST | `/api/v1/activity/report-folder/scan` | Scan the configured report folder now |
| GET | `/api/v1/activity/reports/{report_id}` | Inspect one immutable report |
| PATCH | `/api/v1/activity/reports/{report_id}` | Set its reversible report disposition |
| GET | `/api/v1/activity/reports/{report_id}/context-reviews` | List durable reviews linked from this report |
| GET | `/api/v1/actions` | List durable action proposals |
| GET | `/api/v1/actions/{action_id}` | Inspect one proposal and its audit events |
| POST | `/api/v1/actions/{action_id}/approve` | Approve, execute, and verify one action |
| POST | `/api/v1/actions/{action_id}/reject` | Reject one pending action |
| POST | `/api/v1/actions/{action_id}/verify` | Retry verification without replaying execution |
| GET | `/api/v1/cortex/tool-catalog` | Agent-specific native and MCP tool catalog |
| POST | `/api/v1/cortex/tool-preflight` | Estimated next-request token breakdown |
| GET | `/api/v1/cortex/tool-profiles` | Built-in and saved tool profiles |
| POST | `/api/v1/cortex/tool-profiles` | Create a saved tool profile |
| PATCH | `/api/v1/cortex/tool-profiles/{profile_id}` | Edit a saved tool profile |
| DELETE | `/api/v1/cortex/tool-profiles/{profile_id}` | Delete a saved tool profile |
| POST | `/api/v1/cortex/tool-profiles/default` | Assign an Agent default profile |
| GET | `/api/v1/cortex/agent` | APEX Agent and unified model catalog |
| POST | `/api/v1/cortex/models/verify` | Explicit non-generative cloud model access check |
| POST | `/api/v1/cortex/local-model/load` | Pre-warm a selected local model |
| POST | `/api/v1/cortex/local-model/unload` | Unload the active local model |
| GET | `/api/v1/cortex/conversations` | List durable Cortex conversations |
| POST | `/api/v1/cortex/conversations` | Create a durable Cortex conversation |
| GET | `/api/v1/cortex/conversations/{conversation_id}` | Read one conversation |
| PATCH | `/api/v1/cortex/conversations/{conversation_id}` | Update one conversation |
| DELETE | `/api/v1/cortex/conversations/{conversation_id}` | Permanently delete one archived conversation |
| POST | `/api/v1/cortex/conversations/{conversation_id}/turns` | Run one durable Cortex turn |
| POST | `/api/v1/cortex/conversations/{conversation_id}/runs` | Start one asynchronous bounded Cortex run |
| GET | `/api/v1/cortex/runs` | List recent Cortex runs |
| GET | `/api/v1/cortex/runs/{run_id}` | Read one Cortex run record |
| POST | `/api/v1/cortex/runs/{run_id}/cancel` | Request cooperative run cancellation |
| GET | `/api/v1/cortex/runs/{run_id}/events` | Stream live run activity as Server-Sent Events |
| POST | `/api/v1/cortex/context/captures` | Propose a manual personal-context capture |
| POST | `/api/v1/cortex/context/saves` | Save clear operator input or return a durable review |
| GET | `/api/v1/cortex/context/reviews` | List bounded durable context reviews |
| GET | `/api/v1/cortex/context/reviews/{review_id}` | Inspect a frozen review |
| POST | `/api/v1/cortex/context/reviews/{review_id}/accept` | Execute and verify a review |
| POST | `/api/v1/cortex/context/reviews/{review_id}/refresh` | Revalidate a stale review before another decision |
| POST | `/api/v1/cortex/context/reviews/{review_id}/reject` | Reject a review |
| POST | `/api/v1/activity/reports/{report_id}/context-proposals` | Create or retrieve a review linked to immutable activity evidence |
| GET | `/api/v1/cortex/context` | List local personal-context records in the current partition |
| GET | `/api/v1/cortex/context/{record_id}` | Inspect one record, its sources, history, and related records |
| PATCH | `/api/v1/cortex/context/{record_id}/sensitivity` | Revision-check a record's sensitivity classification |
| GET | `/api/v1/cortex/context/entities` | Search unmerged local entities and exact aliases |
| GET | `/api/v1/cortex/vault` | Read selection and local export status |
| POST | `/api/v1/cortex/vault/preview` | Preview selected production records and per-scope generated-note changes |
| POST | `/api/v1/cortex/vault/refresh` | Serialize a manual local export refresh |
| DELETE | `/api/v1/cortex/vault/copies` | Remove managed files after export is disabled (409 while enabled) |
| POST | `/api/v1/cortex/context/actions` | Propose an approval-gated context reconciliation operation |
| GET | `/api/v1/cortex/retrieval/status` | Show local retrieval readiness and indexing state |
| POST | `/api/v1/cortex/retrieval/prepare` | Explicitly prepare the local embedding model and backfill vectors |
| GET | `/api/v1/market` | Cache-backed EOD market display data |
| GET | `/api/v1/mcp/status` | Sanitized MCP runtime status |
| GET | `/api/v1/llama-cpp/status` | Sanitized llama.cpp server ownership status |
| GET | `/api/v1/microsoft-todo/status` | Microsoft To Do authorization status |
| GET | `/api/v1/microsoft-todo/lists` | Bounded selected-list choices |
| POST | `/api/v1/microsoft-todo/auth/start` | Begin device-code authorization |
| DELETE | `/api/v1/microsoft-todo/auth` | Disconnect Microsoft To Do |
| GET | `/api/v1/telemetry/latest` | Current process-local snapshot |
| GET | `/api/v1/telemetry/reuse` | Check whether a normal refresh would reuse the current snapshot |
| POST | `/api/v1/telemetry/refresh` | Refresh all or selected connectors |
| POST | `/api/v1/preflight` | Evaluate an intended operation |
| POST | `/api/v1/voice/speak` | Speak an existing transcript |
| POST | `/api/v1/voice/cue` | Speak a supported contextual cue |

## Service and configuration

### GET `/`

Compatibility health response. Use the dedicated health probes for orchestration.

### GET `/api/v1/health/live`

Returns success when the API process can answer. It does not inspect configuration, SQLite, connectors, models, or MCP providers.

### GET `/api/v1/health/ready`

Loads the runtime settings snapshot and executes a lightweight SQLite query. The launcher uses this route before opening the interface.

- `200` — required local state is ready.
- `503` — settings or database readiness failed.

Optional external services are deliberately excluded.

### GET `/api/v1/runtime`

Returns the backend's application/version/build identity, per-process instance UUID and PID, `hosting_mode` (`standalone` or `managed`), managed parent `launch_id` or `null`, opaque `data_root_fingerprint`, and `shutdown_timeout_seconds`. It returns `503` until application lifecycle identity is established. It includes no data-directory path, credentials, or configuration contents.

`app_version` comes from the installed Python distribution metadata. It identifies the runtime build; it does not describe SQLite schema compatibility or change the route contract.

A managed parent compares this identity with its child's private `ready` event, launch UUID, and process handle before admitting the interface. A successful health probe alone does not establish that the listener is the process it launched. Runtime identity is public status, not a shutdown capability; lifecycle control uses private process pipes. See [Backend hosting](architecture.md#backend-hosting).

### GET `/api/v1/device-context`

Returns `enabled`, `permission`, `availability`, effective default `source`, `freshness`, and optional `fix_age_seconds`. Coordinates and paths are omitted. This read does not acquire location or request Windows permission. Permission distinguishes unknown, granted, denied, revoked, and unsupported; acquisition availability separately reports unknown, available, unavailable, timed out, or unsupported. Source is device, configured, or none; freshness describes the in-memory device fix.

The saved `device_context.location_enabled` preference defaults to `false`. Native permission checks require an explicit foreground Settings action after saving it and again in each native app session. Browser, standalone, and demo runtimes retain configured-location fallback. See [Configuration](configuration.md#device-location-for-weather).

### GET `/api/v1/config`

The top-level `reduced_motion` and `show_backdrop` flags reflect saved display preferences. The response also includes boot-time interface values such as Agent query enablement, the effective model selection, voice defaults, market enablement, message limits, runtime modes, and `cortex_initial_selection` containing `canonical_name` ("APEX Agent"), default or resolved `display_name` ("Lynx"), and the saved model/runtime selection.

### GET `/api/v1/settings`

Returns the resolved settings envelope. Top-level `github_configured` and `notion_configured` indicate credential presence without revealing credentials or checking connectivity. Both are false in demo mode and the active development sandbox.

Use the generated OpenAPI schema for the full envelope and [Configuration](configuration.md#runtime-settings) for field meanings and defaults. The envelope includes `settings`, local-overlay status, load warnings, and active development/demo modes.

`football.teams`, `market.symbols`, `calendar`, `context_vault`, `tool_profiles`, and `microsoft_todo.reminder_list_id` are returned in the resolved settings snapshot. APEX Agent settings persist the selected model and independent cloud/local controls; the model catalog derives provider or local runtime. The selected provider/runtime remains in execution metadata and historical records. The optional Microsoft To Do list ID is opaque, bounded to 512 characters, and is never selected or cleared automatically. OpenAPI contains the complete shape. Tool profiles persist through the same settings store, but the dedicated `/api/v1/cortex/tool-profiles` routes are the canonical mutation workflow for built-in/custom profiles and per-runtime defaults.

Briefing profile selection is per session and does not add a Runtime Settings field. The selected model comes from `settings.ask_apex.selected_model`.

### PATCH `/api/v1/settings`

The boolean fields `ask_apex.allow_project_cloud` and `ask_apex.allow_project_search` default to false and can be updated independently. Display preferences use `ui.reduced_motion` and `ui.show_backdrop`.

The API accepts both legacy `ui.experience` values. Both open Home. A partial `ui.project_layout` patch updates only the supplied [desktop layout preferences](configuration.md#project-layout) in the selected profile.

Accepts a strict partial patch for the optional user designation, optional agent display name, connector features, sports modules, followed football teams, market symbols, Google Calendar selection and label display, Context vault enablement and scopes, Agent query settings, tool profiles, voice, desktop launch and completion-notification preferences, device-location enablement, llama.cpp enablement, loopback host, optional managed-server paths, tracked MCP enablement, and local activity report folder settings. Desktop preferences are `desktop.launch_on_startup` and `desktop.completion_notifications`, both defaulting to `false`; they configure the native shell and do not change backend process lifecycle. `device_context.location_enabled` defaults to `false`; saving it does not request OS permission. A committed disable clears pending acquisition and the in-memory fix. The supported `features` toggles are `weather`, `sports`, `calendar`, and `market`; `features.news` is retired and returns `422` as an unknown field. Unknown fields return `422`. An empty object returns the current envelope without writing. Prefer the dedicated Cortex tool-profile routes for profile creation, editing, deletion, and default assignment.

```json
{
  "user_designation": "Chief",
  "agent_display_name": "Nova",
  "voice": { "mode": "manual" },
  "context_vault": { "enabled": true, "scopes": [] },
  "mcp": { "servers": { "github": { "enabled": true } } }
}
```

The store validates and transactionally replaces `config.local.json` before publishing the new snapshot. A permanent write failure returns `500` and leaves active settings unchanged. MCP changes reconcile only after persistence succeeds. llama.cpp managed-server transitions run after persistence; changes while a managed server is starting return `409`.

`ask_apex.local.reasoning_mode` accepts `none` or `focused` for llama.cpp models. `focused` is request-level and does not trigger a local model unload/reload; unsupported model/mode combinations return `422`.

Environment modes, prompt text, credentials, MCP endpoints and commands, allowlists, and tool risks are not patchable. The optional `user_designation` and `agent_display_name` personalization fields persist to the gitignored local settings overlay. Machine-local llama.cpp `executable_path` and `preset_path` also persist only to `config.local.json`.

### GET `/api/v1/google-calendar/calendars`

Returns up to 250 sanitized calendars that APEX can read for event details, including hidden calendars. The primary calendar uses the stable ID `primary`; each choice also includes its display name and primary/hidden flags. `truncated` reports whether the bounded discovery stopped before every page was read. Demo mode returns fixed non-personal choices, and unavailable Google authorization or discovery returns `503`.

## Runtime status

### GET `/api/v1/llama-cpp/status`

Returns sanitized llama.cpp server ownership for Runtime Settings: `enabled`, `managed`, `ownership` (`none` | `external` | `apex`), `state` (`disabled` | `external_connected` | `managed_running` | `starting` | `managed_stopped` | `startup_failed`), and an optional sanitized `last_error`. Never includes executable paths, preset paths, PIDs, or raw process output.

### GET `/api/v1/diagnostics`

Returns current CPU, memory, disk, and network diagnostics for the interface. This poll is independent of telemetry and briefing state.

## Telemetry and preflight

### GET `/api/v1/telemetry/latest`

Returns the current process-local `TelemetrySnapshot`. Each module reports typed status, freshness, reason, observation time, display text, and structured data. `failed_connectors` identifies unavailable modules by their canonical names, including independent `f1` and `football` entries. The Overview workspace combines those two modules for the Sports status row.

Returns `404` before the first successful snapshot or after a process restart.

### GET `/api/v1/telemetry/reuse`

Returns `{ "reusable": true }` when a normal full refresh would return the current snapshot without connector calls, and `{ "reusable": false }` when it would collect, including when no snapshot exists and in demo mode. It reads state only and never starts a refresh. The interface uses it to skip the "collecting" voice cue when nothing will be collected.

### POST `/api/v1/telemetry/refresh`

Refreshes all enabled connectors or a selected subset. The supported connector IDs are `weather`, `email`, `calendar`, `f1`, `football`, `reminders`, and `market`. `news` is retired: explicitly requesting it returns `400` through the usual unknown-connector validation. Preflight requests naming `news` return an `invalid_input` blocker through the usual connector validation. Omitting the connector list refreshes only the supported connectors.

Market participates in this lifecycle and in Sync Health. Each symbol can make at most one Alpha Vantage request per UTC calendar day after a successful response. Successful results remain fresh cached data for that day even when the latest trading close is older, such as on weekends. Temporary provider throttling retries after a short same-day cooldown, and daily quota exhaustion waits for the next UTC day. Other failed symbols wait until a later UTC date according to their failure backoff. Briefing profiles can use the bounded Market snapshot.

Calendar reads every selected calendar independently and merges successful results in start-time order. If one selected calendar fails, the snapshot keeps events from the others and reports `degraded` with `partial_failure`; no selected calendars reports `unavailable` with `no_calendars_selected`. The calendar data includes selected, successful, and failed counts plus a truncation flag.

Football reads up to five upcoming fixtures per followed team within fourteen days, including `SCHEDULED` and `TIMED` matches. When every team read succeeds, no qualifying fixtures reports `healthy` and "No upcoming football fixtures." A failed team read reports `degraded` if fixtures remain from another team or the cache, and `unavailable` otherwise. Missing teams or credentials also report `unavailable`.

```json
{ "connectors": ["weather", "calendar"], "force": true }
```

Omit the body to perform a normal full refresh. A normal refresh may reuse a snapshot younger than five minutes; `force: true` bypasses that reuse.

- `200` — complete snapshot, including partial/stale connector outcomes.
- `400` — unknown or invalid connector selection.
- `409` — another refresh owns collection.

### POST `/api/v1/preflight`

Evaluates warnings and non-overridable blockers for one intended operation without executing it.

```json
{
  "operation": "generate_briefing_session",
  "model_id": "z-ai/glm-5.3-flash",
  "connectors": ["weather", "calendar"],
  "force": false,
  "acknowledged_warnings": []
}
```

Warnings can cover configured-network mismatch, battery use, rapid refresh, and elevated local resource use. Blockers are reserved for conditions that prevent the selected work, including missing required credentials, unavailable models, local inference contention, failed resource gates, invalid input, or broken local configuration/database state.

Calling an operation endpoint directly skips advisory acknowledgement; operation-specific hard failures still apply.

## Project scope for Lynx

Conversation creation, conversation updates, turns, runs, tool preflight and briefing creation accept an optional `project_scope` field in the JSON body. Use `{"kind":"project","project_id":"<tracked-id>"}` for one tracked project or `{"kind":"all"}` for All projects. The server selects the runtime mode. Omitting the field selects the legacy context without project access.

Repeat the same scope on subsequent requests. For list and detail reads, conversation deletion, run events and cancellation, and existing briefing resources, use `?project_scope=project&project_id=<tracked-id>` or `?project_scope=all`. A missing or different scope cannot retrieve a scoped resource. Duplicate scope parameters are invalid. Switching scopes requires a separate conversation.

The drawer sends a single `X-APEX-Portfolio-Mode` header with the displayed mode (`production`, `sandbox` or `demo`). On a mode mismatch, discard the open workspace and reload the current mode after HTTP 412. The header cannot select the server mode.

Scoped `catch_up` and `daily` briefing sessions use cached project evidence. Detailed reads cover up to eight projects. Check source coverage before interpreting a missing item as closed or resolved. Citations identify the project and the item by kind and ID. A saved citation can outlive its source.

Project turns can use five read-only tools for project lists, Desk, Library search, item details and Activity. A project-specific list returns only the selected project. Saved profiles cannot grant project access. See [Lynx and project data](privacy.md#lynx-and-project-data) for cloud and external search requirements.

## Briefing sessions

Briefings use the saved-session API. Each session records its built-in profile, selected APEX Agent model, active partition, canonical artifact, evidence, presentation state, and linked Cortex conversation. Session creation is asynchronous; callers read its detail until it reaches a terminal state. There are no legacy trigger, transcript-history, or fixed-target routes.

### GET `/api/v1/briefing-profiles`

Returns the built-in briefing profiles in a stable order. Each entry includes `id`, `label`, `purpose`, `investigation_required`, `available`, and `unavailable_reason`. `available` reports whether the profile is enabled in this runtime; unavailable profiles include a short reason. Deep is unavailable in demo mode. Model-specific capability and context checks may still reject a Deep run before session creation.

### POST `/api/v1/briefing-sessions`

Admits an asynchronous Daily, Catch Up, or Deep generation using the explicit model from the selected APEX Agent catalog entry. The server captures the active production or sandbox partition, applies the current run limits, and creates a saved session linked to a Cortex conversation. It does not fall back to another model. Demo mode uses deterministic Daily and Catch Up fixtures without contacting a model provider; Deep is unavailable in demo mode. Catch Up uses the current source inventory and the presented source history selected when the run is admitted; it calls no model when the deterministic comparison finds no material changes.

```json
{
  "idempotency_key": "ad0b4172-8cd9-4ba2-88c6-90fddc5bdd45",
  "profile_id": "daily",
  "model_id": "z-ai/glm-5.3-flash",
  "reasoning": "high",
  "context_window": 16384,
  "origin": "hud"
}
```

`local_reasoning_mode` may be supplied for a compatible local model. `origin` is constrained to `hud` or `cli` and records caller provenance; `hud` is the default. The server owns execution limits and creates the linked conversation. A successful new admission returns `202` with a session ID, conversation ID, run ID, and current run status. Replaying the same idempotency key and request returns the existing session with `200`.

- `409` — the idempotency key conflicts with a different request.
- `422` — the profile is not available, the model or requested controls are unavailable, or its context window cannot fit a useful briefing prompt.
- `429` — the run coordinator has no free execution slot.
- `503` — briefing generation is unavailable or shutting down.

Session admission uses the supplied model and controls; it does not save model preferences. Clients that want a persistent selection should update Runtime Settings separately before creating the session. [Architecture](architecture.md#briefing-routes) explains evidence collection and synthesis.

Deep requires capacity for at least two investigation turns, one tool call, and two synthesis turns; insufficient limits return `422` before creating a session. Investigation offers eligible read tools under current policy and availability checks, independently of the saved runtime tool profile. It offers no write, destructive, or provider-hosted tools. The artifact's optional `investigation` field reports completion, limits, or that no additional read was needed. Read results remain untrusted evidence; raw investigation transcripts are not saved. See [Deep investigation](architecture.md#deep-investigation) for execution limits and evidence handling.

### Catch Up comparison history

Catch Up compares each source with compatible completed sessions that the client has marked presented. Admission freezes up to 100 newest eligible sessions in the active partition. Reading a session does not make it a checkpoint; presentation uses the dedicated acknowledgment route.

The newest complete, untruncated inventory is the source's membership checkpoint. A newer partial or capped snapshot does not replace it, and incomplete membership alone cannot establish new items. Unmatched email can count as new only with a stable provider ID and a received timestamp after the prior source observation and no later than the current observation. News is no longer a collected source for new sessions; saved sessions may still contain historical News evidence and comparison data. Changed settings or normalization versions make a baseline incompatible.

The artifact's `comparison` field reports the overall outcome, each source's status, baseline/current observation times, and limitations. Failed, partial, disabled, stale, or missing sources can make the result limited. Missing values or regressed observation times also prevent a supported no-change claim.

Comparison uses each source's `observed_at`, rather than session creation, completion, or presentation time. The combined period spans the earliest comparable baseline through the latest current source observation. Material changes include:

- Reminders or calendar events entering their fixed attention window.
- Market prices moving at least 5% from the baseline.
- Weather conditions changing, or temperature moving at least 5°F, precipitation chance 20 percentage points, precipitation 0.1 inch, or wind 5 mph. Forecast-date rollover alone is not material.

See [Architecture](architecture.md#briefing-routes) for the relationship between evidence, presentation checkpoints, and no-change results.

Current source inventories are bounded: reminders include at most 8 items in the selected list; calendar includes at most 12 selected-calendar events in its 14-day window; email includes at most 8 unread primary-inbox records; weather includes current conditions and up to 3 forecast days; F1 includes the next-race snapshot; football includes at most 6 fixtures; and market includes at most 12 configured symbols. News is not collected into new sessions. Saved historical sessions may still expose their captured News evidence through the evidence routes. Personal evidence is retrieval/relevance-limited; pending reviews include at most 5 items, external reports select at most 3 relevant reports from the newest 50 candidates, and verified action outcomes include at most 20 records. The persisted observed inventory is capped at 32 evidence records and model synthesis at 18 evidence records; omitted synthesis evidence does not reduce the persisted source-coverage claim.

### GET `/api/v1/briefing-sessions`

Returns up to 100 newest session summaries whose linked Cortex conversations are active in the current production or sandbox partition. Archived conversations are excluded before `limit` and `offset` are applied. `limit` defaults to 25 and accepts 1–100; `offset` defaults to 0. Summaries include run status and the first-presentation timestamp. Listing does not change presentation state. A session linked to an archived conversation remains addressable by ID until that conversation is permanently deleted.

To repeat a session, read its captured configuration and submit a new session request with a new idempotency key. The server gathers current evidence; callers do not replay the saved evidence or context. The saved configuration must still be supported.

The read-only APEX Agent tool `get_briefing_history` uses the same active-partition boundary. Its `limit` is clamped to 1–5; one joined query filters for completed sessions with canonical artifacts before applying the bound. Archived sessions remain available to this history query until their conversations are deleted. Each result includes the session ID, profile, selected model, creation and presentation times, presentation status, up to two concise canonical items, and up to four recorded limitations. Failed and incomplete sessions are omitted. The tool does not fetch full evidence or speech data.

### GET `/api/v1/briefing-sessions/{session_id}`

Returns session identity, captured model/profile configuration, run status, a safe `run_error_code` when the run has a classified error, evidence IDs, and the canonical artifact after successful completion. While the run is active, `active_stage` may report the current briefing stage, including `investigating`. The artifact includes source comparison outcome and per-source checkpoint times when history comparison applies. Deep artifacts may include bounded investigation status and limitations in `investigation`; older artifacts omit this field. `invalid_model_output` means the model response failed host validation after one repair attempt. Failed, cancelled, interrupted, and still-running sessions return metadata without an artifact. Reading a session does not mark it presented. A session in another partition or an unknown session returns `404`.

### GET `/api/v1/briefing-sessions/{session_id}/evidence/{evidence_id}`

Returns one immutable evidence snapshot or unavailable-source entry captured with the completed artifact. The Briefing evidence inspector loads these records on demand. The conversation retains the opening artifact in its normal history. Follow-up turns may include up to 500 estimated tokens from evidence cited by that completed briefing artifact, within the selected model's existing retrieved-context budget. Saved personal context, pending reviews, external reports, action evidence, and untrusted Deep read results are included only when personal-context retrieval is enabled for that runtime. The excerpts retain their trust, comparison role, and captured-time labels; they are not fresh reads or approvals. Evidence reads are partition-scoped and have no presentation side effect. A missing session/evidence entry returns `404`; evidence for a session that has not completed returns `409`.

### POST `/api/v1/briefing-sessions/{session_id}/presented`

Records the first time the client presents a completed briefing and returns the session detail. Repeated acknowledgments preserve the original timestamp. The server rejects a session that is pending or did not complete with `409`; a session outside the active partition returns `404`. Clients should call this only after the artifact has actually been shown.

### GET `/api/v1/briefing-sessions/{session_id}/speech`

Returns the speech status, a SHA-256 binding to the exact persisted canonical artifact, and the engine and voice gender used for cached audio when available. The saved script is returned when available; audio bytes are not returned. Persisted status is `not_requested`, `preparing`, `ready`, `unavailable`, or `cancelled`; an active playback may report `playing` or `stopping`. Demo Daily and Catch Up sessions use a deterministic script from their saved fixture artifact and the configured `DEMO_TTS` engine; they do not call a model. A session outside the active partition returns `404`; unsupported fixture sessions return `403`.

### POST `/api/v1/briefing-sessions/{session_id}/speech/prepare`

Prepares spoken highlights from the completed session's persisted artifact and caches ordered audio chunks. Model-backed sessions use that session's selected model with no tools, retrieval, or other conversation context. APEX validates the highlights against the artifact, including numbers, dates, uncertainty, attribution, and review status. It can retain valid segments, use eligible exact-source text after a numeric mismatch, or make one repair call. These checks reject specific reference, numeric, date-word, and qualifier mismatches; they do not verify every factual claim. If no usable segment remains, preparation reports unavailable.

The script call is bounded by the smaller of its saved model budget and 240 seconds; a deadline reports `speech_model_timeout`. Demo Daily and Catch Up use a deterministic script from their saved artifact and `DEMO_TTS`, without a model call.

New work returns `202`; a matching ready cache returns `200`. Changing the voice engine or gender replaces the cached derivative on the next Prepare. `?force=true` rebuilds it with current voice settings without regenerating the briefing. The response includes `session_id`, `artifact_sha256`, `status`, `error_code`, `engine`, and `voice_gender`.

See [Architecture](architecture.md#speech-derived-from-briefings) for artifact ownership, [Speech Runtime](speech-runtime.md) for engines and playback, and [Privacy](privacy.md#speech) for text sharing.

### POST `/api/v1/briefing-sessions/{session_id}/speech/play`

Plays only previously prepared audio and returns `202` when playback is queued. Replay uses the exact ordered chunks in local SQLite and does not call a model or TTS engine again. Playback shares the speaker lock with voice cues and the generic `/api/v1/voice/speak` endpoint, so it will not overlap them. Audio bytes are never sent to the browser.

### POST `/api/v1/briefing-sessions/{session_id}/speech/stop`

Cancels this session's preparation or playback and returns the current status. Stop does not cancel unrelated voice cues or generic speech requests. Preparing or playing requires voice mode to be enabled (`403` otherwise); an incomplete session or play request without a ready cache returns `409`, a busy single-worker queue returns `429`, and unavailable speech/runtime services return `503`.

## Reminders

### GET `/api/v1/reminders`

Returns the unified reminder envelope. A configured selected list is authoritative: a successful read returns its newest 50 incomplete tasks as `live`; a failed read returns only that list's bounded cache as `stale`; no matching cache or no selected list is `unavailable`. Pending and uncertain local rows remain visible in every state.

```json
{
  "items": [{ "id": "todo:opaque", "note": "Review plan", "source": "todo", "sync_state": "synced" }],
  "source_state": "live",
  "cache_timestamp": null,
  "pending_sync_count": 0
}
```

### POST `/api/v1/reminders`

Accepts bounded text (maximum 500 characters). A connected selected list creates one immediately approved `create_microsoft_todo_task` action and returns `201` only after verification. Known offline/no-list requests return a local `pending` item with `201`. An ambiguous or verification-failed attempted write returns `202` with `outcome: "unknown"` and an action ID; a definitive attempted write returns `502` with its action ID and never creates a local fallback.

```json
{ "text": "Review the APEX documentation" }
```

Invalid or empty text returns `422`.

### POST `/api/v1/reminders/complete`

Accepts one opaque `{ "id": "todo:…" | "local:…" }`. Remote completion rereads the exact selected-list task before proposing the immediate verified action and uses its live `last_modified_at` rather than a cached timestamp. An unavailable remote source returns `503`; a missing task returns `404`; a changed target returns `409`. Pending local rows are dismissed, while uncertain local rows require explicit review.

### Microsoft To Do task management

`GET /api/v1/reminders/task?id=todo:…` reads one exact task from the selected list for the edit and delete dialogs. It returns the opaque ID, title, due date/timezone, importance, completion metadata, and observed `last_modified_at`.

`GET /api/v1/reminders/completed` reads one bounded live collection and returns only completed Microsoft To Do tasks. It never reads SQLite cache or local outbox rows. When no selected list or live Microsoft connection is available, it returns an empty `unavailable` envelope.

`POST /api/v1/reminders/update`, `/delete`, and `/reopen` are explicit operator commands. They require the opaque `todo:` ID and the `last_modified_at` observed by the client; update accepts only title, due date/timezone, and importance. A verified mutation returns `200`; an ambiguous execution or failed verification returns `202` with an action ID and is never replayed automatically. Stale targets return `409`, known unavailability returns `503`, absence returns `404`, and definitive action failure returns `502` with its action ID.

### POST `/api/v1/reminders/sync`

Accepts one to 50 unique, explicitly selected pending `local:` IDs. Rows are processed sequentially with one action per item and return `synced`, `failed`, or `unknown` results. Concurrent batches return `409`; uncertain rows are never replayed automatically.

### POST `/api/v1/reminders/dismiss`

Archives one explicitly reviewed uncertain local row after the operator has inspected Microsoft To Do.

```json
{ "id": "local:12" }
```

## External activity reports

### POST `/api/v1/activity/reports`

Receives one report from a local caller. The request contains a caller-declared `client_id` matching `^[a-z][a-z0-9_-]{0,63}$` and a version-one `report` object. A report requires `submission_key`, `title`, `task_status`, and `outcome`; it may contain findings, evidence links, artifact references, unresolved questions, suggested follow-up, subject or project labels, occurrence time, a native task URL, and a Markdown body. A structured finding may declare `derivation: "model_interpretation"`; omitted derivation remains `unknown`.

APEX records the server-derived production or sandbox partition, the local operator principal, and the claimed source ID as both `client_id` and the new receipt's `client_display_name`. The ID is attribution only and does not authenticate the submitting program. Repeating identical content with the same source ID, partition, and submission key returns the original report with `duplicate: true`; changed content with the key returns `409`.

Report content is limited to 256 KiB and remains immutable. Artifact references are stored without fetching URLs, reading directories, or accepting binary uploads. Stable future-review evidence locations are `/findings/<index>` when structured findings exist, or `/outcome` and `/markdown_body` when no structured finding exists. `DEMO_MODE` rejects submissions. The local route requires a loopback Host header, permits only the documented local browser origins, and requires `application/json`.

### GET `/api/v1/activity/reports`

Lists up to 100 newest reports in the current partition. `client_id`, `disposition` (`new`, `reviewed`, or `dismissed`), and `limit` are optional filters.

### GET `/api/v1/activity/report-folder/status`

Returns the main backend's local report-folder settings state, configured-folder availability, and the latest scan time, import count, and retryable error. The report folder remains disabled unless Runtime Settings enable it.

### POST `/api/v1/activity/report-folder/scan`

Scans the folder from Runtime Settings and waits for the result. Each top-level JSON file must be an `ActivitySubmissionRequest` envelope with `client_id` and `report`; bare report objects are rejected. The request takes no body or path; callers cannot choose a directory. Concurrent manual and scheduled scans share one in-progress scan. The route is available only on the main loopback service, not the narrow activity gateway. A failed or partial scan returns status and an error while leaving existing Reports workspace entries available for the caller to reload. See [Optional local report folder](configuration.md#optional-local-report-folder) for file format, size, attribution, and retry behavior.

### GET `/api/v1/activity/reports/{report_id}`

Returns one report only when it belongs to the current partition, including immutable content and receipt metadata.

### PATCH `/api/v1/activity/reports/{report_id}`

Sets the operator's report disposition to `new`, `reviewed`, or `dismissed`. This changes no report content, evidence, retrieval state, or context review decision. Setting `new` reopens a report.

### GET `/api/v1/activity/reports/{report_id}/context-reviews`

Returns the report's linked context reviews and their current decisions in the current partition. Links are returned only for the selected report; this route does not expose unrelated reviews.

### POST `/api/v1/activity/reports/{report_id}/context-proposals`

The local operator can select a stable finding reference and submit the normal context capture fields, with an optional `correction_record_id`. The server reads the finding from the immutable stored report; callers cannot replace its evidence text. A new proposal creates a pending context review. Retrying the same proposal returns its linked review with its current decision, including `accepted` or `rejected`. Acceptance, rejection, refresh, and verification use the normal context-review routes.

Accepted claims retain an `external_activity` source with the report-and-finding locator, original selected text, `external_tool` origin, occurrence time when the report supplied one, and the report's declared derivation. A report is never indexed directly.

Reports remain untrusted and are not indexed or automatically accepted as personal context. Outside DEV mode, briefing generation can select relevant non-dismissed reports when personal context is enabled for the selected model runtime. The evidence keeps its source attribution and untrusted label. Report disposition and context-review decisions are independent; dismissing a report excludes it from subsequent report selection without retracting an accepted claim. Retraction remains an explicit context operation.

The separately started activity gateway is not part of this API schema. It exposes a liveness probe, JSON submission, and a Streamable HTTP MCP endpoint; see [External activity gateway](configuration.md#external-activity-gateway) for its startup and boundary contract.

## APEX Agent and local models

### GET `/api/v1/cortex/tool-catalog`

Returns the current catalog for one selected model (`?model_id=...`; omitted uses the saved selection). Individual entries
include the stable capability name, model-facing label and description, native or
MCP origin, source/server, risk, availability reason, Agent-policy result, and
estimated schema tokens. Groups contain curated APEX families or MCP servers with
tool counts and schema-token subtotals. The response also includes built-in and
saved profiles, the Agent's default profile, known local context capacity, and
the active provider-hosted grounding names. Provider-hosted grounding is
separate from APEX/MCP schema profiles.

The selector is a prompt-level exposure layer. It does not enable an MCP server,
connect or authenticate it, change a persistent allowlist, or bypass sandbox
policy when `DEV_MODE` and `ask_apex.sandbox_mode` are active.

### POST `/api/v1/cortex/tool-preflight`

Accepts an Agent, optional model override, optional context window, optional local reasoning mode, selected stable names, optional profile, prompt, optional conversation ID, and an optional current telemetry snapshot ID. The backend reconstructs
the bounded active branch when a conversation ID is present. It returns estimates for
system instructions, conversation history, telemetry context, reserved retrieved context, selected schemas,
prompt, total, configured context, reserved response capacity, and remaining
capacity. Every value is marked as an estimate by the response contract.
Rejected selections remain in the response as structured diagnostics with
`can_proceed=false`; the endpoint does not turn those diagnostics into a
generic HTTP error. Local context totals are generic UI warnings only. The
provider serializes the actual request, applies its template allowance and
safety margin, trims complete older interactions, and is authoritative for
whether the current interaction fits.

`model_id`, `context_window`, and `local_reasoning_mode` are all optional. When supplied, the estimate uses those values instead of the Agent's saved Cortex presets. Briefing follow-up turns use these fields to estimate token use against the selected model and its ephemeral overrides without touching saved Cortex settings.

### GET `/api/v1/cortex/tool-profiles`

Returns built-in and persisted custom profiles. Built-in profiles are `No APEX
Tools`, `All APEX Tools`, `Personal Ops`, `Daily Planning`, `Research`, and
`Markets`. `All APEX Tools` resolves dynamically against
current Agent policy and runtime availability; other profiles retain explicit
stable names. Custom profile references are preserved when a tool later becomes
unavailable. Profile writes persist non-secret settings in `config.local.json`
and never modify MCP runtime configuration. Mutation responses include the
stable `affected_profile_id` when a profile was created, updated, deleted, or
assigned as a default.

### POST `/api/v1/cortex/tool-profiles`

Creates a custom profile from explicit stable capability names.

### PATCH `/api/v1/cortex/tool-profiles/{profile_id}`

Edits a saved custom profile. Its missing or unavailable tool references remain
in the profile.

### DELETE `/api/v1/cortex/tool-profiles/{profile_id}`

Deletes a saved custom profile and clears runtime defaults that pointed to it.

### POST `/api/v1/cortex/tool-profiles/default`

Assigns an existing built-in or custom profile as the default for one runtime (`cloud` or `local`).

### GET `/api/v1/cortex/agent`

Returns the single APEX Agent and its ordered model catalog. Its `canonical_name` is "APEX Agent", and `display_name` defaults to "Lynx" unless a custom `agent_display_name` is saved. Each entry supplies model/provider/runtime, supported reasoning and local controls, grounded-tool state, pricing, and availability/lifecycle diagnostics. Provider capability fields describe `streaming` (`native` or `completed_turn`), `structured_output` (`native` or `unavailable`), `usage_reporting` (`reported`, `estimated`, or `unavailable`), and the allowlisted `supported_runtime_measurements`. Native streaming is available for OpenRouter, Google AI Studio (Gemini), and llama.cpp. Structured output is enforced only on final tool-free turns by providers whose `structured_output` capability is `native`.

Cloud status starts as `configured` when a credential exists; it does not imply a provider has been reached. Explicit checks and completed inferences can report `verified`; sanitized errors can report unauthorized access, unavailable models, rate limits, quota or billing blocks, unreachable providers, or provider errors. Local availability distinguishes an unreachable runtime, missing model, loading model, busy execution slot, and provider-reported residency. Local catalog entries publish model-specific context and reasoning values, options, and defaults.

Registered cloud models include `z-ai/glm-5.3-flash`, `openai/gpt-6-luna`, and `gemini-3.7-flash`. The registered local model is `gemma-4-E2B-Q4_K_M.gguf`.

### POST `/api/v1/cortex/models/verify`

Runs one user-triggered, non-generative metadata check for a visible credential-backed cloud model:

```json
{ "model_id": "z-ai/glm-5.3-flash" }
```

Google AI Studio uses the Gemini API model metadata endpoint. OpenRouter uses authenticated `GET /api/v1/endpoints/zdr` and verifies that the selected model has a ZDR route. The five-second probe sends no prompt, context, or provider tool call. Results are sanitized and cached; polling never triggers a probe.

- `400` / `422` — the model is local or has no supported verification path.
- `403` — demo mode disallows provider contact.
- `404` — the model is not registered or visible.
- `409` — credentials are missing or that model already has a verification in progress.

### POST `/api/v1/cortex/local-model/load`

Pre-warms one installed local model before a request:

```json
{ "model_id": "gemma-4-E2B-Q4_K_M.gguf" }
```

`model_id` must be a registered local model. The route uses the same execution lock, resource gates, model-switch policy, and warmup options as a normal local turn. It returns success only after the local runtime confirms residency. Demo mode rejects pre-warming without contacting the local provider.

- `403` — demo mode disallows model calls.
- `409` — a local generation or lifecycle action is active.
- `503` — local inference is disabled, gated, unreachable, or could not be verified.

### POST `/api/v1/cortex/local-model/unload`

Canonical provider-neutral manual unload route. Returns success only when no APEX local model is resident or the active model's backend confirms it is absent after the request.

It also rejects a competing lifecycle action, and reports a failed post-action verification as unavailable.

- `403` — manual unload is disabled.
- `409` — local generation or lifecycle action is in progress.
- `503` — the unload request or post-action residency verification failed.

### GET `/api/v1/cortex/conversations`

Lists conversations in the current server-derived partition. Pass `archived=true` to list archived conversations instead of active ones.

### POST `/api/v1/cortex/conversations`

Creates a durable `hud` or `cli` conversation.

### GET `/api/v1/cortex/conversations/{conversation_id}`

Returns one conversation and every stored message node in stable creation order.

### PATCH `/api/v1/cortex/conversations/{conversation_id}`

Updates title, archive state, active branch, or saved Agent/tool-selection state.

### DELETE `/api/v1/cortex/conversations/{conversation_id}`

Permanently deletes an archived conversation and its stored message tree. The
conversation must belong to the current server-derived partition and must not
have a pending turn or active run. Active conversations cannot be deleted; archive them first. The route returns `409 Conflict` while retrieval persistence has an unsupported schema, preserving both conversation history and derived retrieval records until a compatible schema is available.

### Cortex turns

APEX owns Cortex conversation history in `apex_memory.db`. Conversations contain a tree of user and Agent messages, an active branch, Agent/tool selection state, timestamps, and archive state. Unsaved interface threads remain browser-local until their first accepted turn; archived conversations can be permanently deleted through the archived-only DELETE route. A background sweep also deletes archived conversations after the configured retention period, measured from when they were archived. Repeating Archive does not extend that period; restoring and later archiving starts a new period. A pending turn or active run postpones automatic deletion until a later sweep. An unsupported retrieval schema also postpones deletion: the route returns `409 Conflict`, and the maintenance worker logs the failed sweep and retries on its next scheduled pass.

`POST /api/v1/cortex/conversations/{conversation_id}/turns` runs one Cortex Engine turn. Clients send generated user and Agent message UUIDs, an optional parent ID, and the current turn inputs.
Finalized Agent messages may include `response_metadata.activity_steps`, a bounded
chronological list of observable model, tool, retry, action, response-start, and
terminal events. It contains no prompts, response text, tool arguments or results,
or provider reasoning. Existing `tool_trace` metadata remains available for older
messages and detailed tool outcomes.

```json
{
  "prompt": "What should I prioritize this afternoon?",
  "agent": "apex",
  "effort": "medium",
  "model_id": null,
  "context_window": null,
  "local_reasoning_mode": null,
  "user_message_id": "6dce6f5e-9f1e-4b2f-9930-0ca2668bd248",
  "agent_message_id": "d0b972df-2af6-42d3-9371-0433ccf9bd0a",
  "snapshot_id": "optional-current-snapshot-id",
  "selected_tool_names": [],
  "tool_profile_id": null
}
```

`model_id`, `context_window`, and `local_reasoning_mode` are optional per-turn overrides. When supplied, the turn uses those values instead of saved model preferences. Briefing follow-ups and their tool preflight use the shared APEX Agent selection: the saved cloud reasoning effort, or the saved local context window and reasoning mode. These per-turn values are ephemeral and are not written back by a follow-up.

`snapshot_id` is optional explicit current telemetry context; when absent, APEX injects no telemetry context. A stale snapshot ID is omitted rather than replaced with the latest data. A briefing session owns its linked Cortex conversation and canonical opening artifact; callers continue that session by using the returned conversation ID, not by attaching a legacy briefing ID. The server derives `sandbox` only when both `DEV_MODE` and the saved sandbox setting are active; clients cannot select or cross partitions. Snapshot context is included only when its ID matches the process-current telemetry snapshot.

The effective exposure is `selected tools ∩ APEX Agent policy ∩ runtime availability ∩ persistent MCP allowlists`. An explicit empty `selected_tool_names` list means `No APEX Tools`; omitted selection uses the configured default profile for the effective request model's runtime, including a turn-specific model override. Fresh defaults are All APEX Tools for cloud and No APEX Tools for local. Invalid, unauthorized, disconnected, risk-rejected, or unavailable selected names are returned as structured per-tool failures. Cloud models can receive approved APEX capabilities and optional provider-hosted grounding where supported. `effort` is accepted only for models with reasoning levels. Responses contain APEX Agent and resolved model metadata, tool trace, usage, timing, and cost evidence.

Turn responses expose flat fields and one `resolved_tool_selection` object containing requested, offered, and rejected tools, schema-token estimates, and active-profile diagnostics. They do not duplicate those diagnostics at the top level or wrap response fields in a `metadata` envelope. Saved messages retain their durable `response_metadata`, including historical tool traces and activity. Conversation IDs own turn history; query payloads have no temporary `session_id` grouping field.

- `400` — selected tools are invalid, outside policy, or unavailable.
- A provider-authoritative local context overflow is returned as an actionable
  stable response error after history trimming; the generic preflight estimate
  does not block the request.
- `403` — Agent queries are disabled.
- `429` — another local generation owns the execution slot.
- `503` — selected provider/model unavailable, cold-load gate failed, or model load failed.

Cortex Engine loops are bounded by the selected model profile. The final model turn is answer-only, leaving bounded tool-calling turns for workflows that need list resolution, task lookup, and approval-gated proposals.

### Cortex runs

The run-control routes expose the durable metadata for the same Cortex Engine
path used by synchronous turns. Run records contain status, the immutable
stop-limit snapshot, cumulative token accounting, runtime measurements,
completion evidence, and safe error information; conversation messages remain
the source of prompt and answer text. Per-request provider context-window
checks remain independent of cumulative usage. Responses are limited to the
current server-derived partition.

### POST `/api/v1/cortex/conversations/{conversation_id}/runs`

Accepts the same `ConversationTurnRequest` payload as the synchronous turns
route and creates a server-generated run ID. The request reserves one of the
configured worker slots before it mutates conversation history, then returns
the durable run record with `202 Accepted`. Work is started asynchronously;
there is no internal request queue.

An identical replay using the same `agent_message_id` returns the existing run
and does not create another message or consume another slot. A different active
run for the conversation returns `409`; a full run capacity returns `429`
without mutating the conversation. Invalid conversation IDs return `404`.

### GET `/api/v1/cortex/runs`

Lists runs newest-first in the current server-derived partition. The optional
`status` filter accepts `queued`, `running`, `cancelling`, `completed`,
`failed`, `cancelled`, or `interrupted`. `limit` defaults to `25` and accepts
values from `1` through `100`.

### GET `/api/v1/cortex/runs/{run_id}`

Returns one durable run record when its ID belongs to the current server-derived
partition. A run from another partition is indistinguishable from a missing run
and returns `404`.

### POST `/api/v1/cortex/runs/{run_id}/cancel`

Requests cooperative cancellation for a queued or running run and returns its
current durable record. Cancellation is idempotent for already-cancelling or
terminal runs. A queued run is cancelled before execution; a provider or tool
call already in progress finishes before the next execution checkpoint observes
the request. Cancellation writes an empty interrupted Agent message with a safe
cancellation marker and finalizes the run as `cancelled`. A run from another
partition or an unknown ID returns `404`.

### GET `/api/v1/cortex/runs/{run_id}/events`

Streams live run activity as Server-Sent Events. It is scoped to the current
server-derived partition; an unknown or cross-partition run returns `404`.
`Last-Event-ID` accepts a non-negative event sequence for reconnect replay.
Malformed values return `400`.

Each event uses the following JSON envelope:

```json
{
  "sequence": 12,
  "run_id": "6dce6f5e-9f1e-4b2f-9930-0ca2668bd248",
  "type": "response.delta",
  "timestamp": "2026-09-03T12:00:00Z",
  "payload": { "text": "Working " }
}
```

The closed event types are `run.snapshot`, `run.status`, `briefing.stage`, `briefing.preview`, `model.started`,
`model.completed`, `response.delta`, `response.reset`, `response.completed`,
`tool.started`, `tool.completed`, `action.proposed`, `usage.updated`,
`runtime.updated`, and `run.completed`. `run.snapshot` includes `activity_steps`,
a maximum of 64 sanitized timeline entries with event sequence, timestamp, type,
and allowlisted fields. Response text is provisional until
`response.completed`; `response.reset` tells a client to discard provisional
text after a late tool call.

`briefing.stage` carries a bounded `{ "stage": "investigating", "state": "started" }`
payload for briefing progress. Valid stages include `preparing`, `collecting`,
`selecting`, `investigating`, `synthesizing`, and `persisting`; state is
`started`, `completed`, `failed`, or `cancelled`.

`briefing.preview` carries at most 12 completed, individually validated synthesis
sections as plain title, category, and body text. It omits evidence identifiers
and source links. A payload with `reset: true` discards the preview before a
repair attempt or provider stream rewrite. Failed and cancelled terminal events
clear it. `run.snapshot` includes the current preview while its process-local
buffer is retained. A successful run keeps its preview until the caller loads
the canonical saved artifact.

The stream replays events after the supplied cursor. If that cursor is older
than the run's bounded replay buffer, APEX sends a fresh `run.snapshot`
instead. A snapshot contains safe run metadata and visible answer text only
while the process still holds that buffer. The backend keeps the 32 most
recent terminal buffers; older runs and runs recovered after a restart return
a durable snapshot with no replayed answer text. Comment heartbeats keep an
active stream open, and the stream closes after its terminal event. Closing a
client connection never cancels the run.

Live event replay is process-local and is not written to the run ledger. Finalized
conversation messages retain their sanitized `activity_steps` in existing response
metadata. The timeline does
not include prompts, provider reasoning or payloads, tool arguments/results,
action targets, citations, or raw errors.

### POST `/api/v1/cortex/context/captures`

Creates a `remember_personal_context` action proposal and a linked durable review from direct operator input. The review freezes the evidence and expected record revisions; no knowledge record is written until the normal action approval, execution, and verification flow completes. Structured captures require a subject, predicate, and exactly one entity or scalar value. Requests that resemble credentials or private keys are rejected before proposal creation.

When an Agent proposes the same capability from a durable Cortex turn, APEX stores the initiating user message as the source evidence. The model cannot select another conversation or source message.

### Context inspection and reconciliation

`GET /api/v1/cortex/context` lists up to 100 newest matching records in the
server-derived `production` or `sandbox` partition. It accepts repeated
`status` filters, an optional record kind, and a local text query over saved
text and structured entity fields. `GET /api/v1/cortex/context/{record_id}`
adds immutable source snapshots, source origin, source occurrence and capture
times, per-claim derivation, predecessor and successor links, and append-only
knowledge history. Legacy rows with unavailable provenance report `unknown`
rather than inferred attribution. `GET /api/v1/cortex/context/entities` exposes
only current entities and their exact aliases for the local merge selector.

`POST /api/v1/cortex/context/actions` creates a normal durable action proposal
and linked review for `correct`, `retract`, `restore`, `set_current`,
`add_alias`, or `merge_entities`. It never changes knowledge directly. The
server freezes the selected record revision and current partition with the
proposal, so a queued operation fails safely when the underlying record
changes. Retraction is a destructive action; all other reconciliation
operations are write actions.
Entity merges are explicit and one-way: record references and aliases move to
the selected target, while the source is retained only as a merged entity.

### Context saves and review

`POST /api/v1/cortex/context/saves` applies clear direct operator input and
returns `review_required` for sensitive entries or known structured conflicts.
Exact duplicates attach evidence only when kind, structured value, and effective
time agree. A review retains frozen evidence, proposal fields, reasons, and
the affected record, entity, and alias snapshot; pending proposals do not enter
retrieval. Acceptance checks the same snapshot and runs through a verified
action. A `409` refresh-required response leaves the review untouched;
`POST .../refresh` creates a new review marked `refresh_revalidated` for a
deliberate subsequent decision. Expired attempts are replaced after
revalidation, and unknown outcomes are verified before a replacement is created.
Rejection preserves the current claim. Record detail includes pending review IDs.

Demo mode leaves context inspection available but rejects saves, action proposals, and review decisions with `403`. Context capture text that resembles credentials or private keys is rejected with `422` rather than stored as evidence.

### Sensitivity and Context vault preview

The [Context vault guide](context-vault.md) covers setup, generated files, and sharing. This section describes the API contract.

Context record responses include the persisted `sensitive` flag. `PATCH /api/v1/cortex/context/{record_id}/sensitivity` accepts `sensitive` and the observed `expected_updated_at`; a stale revision returns `409`. Each change is recorded in append-only knowledge history. Sensitivity is carried forward by corrections and conflict resolution when any affected predecessor is sensitive; clearing it requires this explicit revision-checked operation.

`GET /api/v1/cortex/vault` reports saved global and per-scope settings plus local export state: current and exported knowledge revisions, dirty and in-progress state, attempt and file counts, timestamps, sanitized errors, destination, and any old roots whose copies were retained.

`POST /api/v1/cortex/vault/preview` accepts either `{ "scope_id": "<stable-scope-id>" }` for a saved scope or `{ "candidate_scope": { "id": "<stable-scope-id>", "name": "Project", "enabled": false, "selected_entity_ids": [], "record_ids": [], "excluded_record_ids": [], "include_sensitive": false } }` for a draft. Candidate previews read the same complete production snapshot without saving settings and evaluate records as if the global vault and scope were enabled; `hypothetical_enabled` distinguishes that result from current settings. The response returns matching production records, eligibility, exclusion reasons, selection issues, projected stable paths, and `projection_changes` for files under that scope plus the shared root `index.md`. Each change has an `action` of `added`, `updated`, or `removed`.

The root index is compared using the prospective set of enabled scopes, so activation, removal, or rename can appear even when sibling scope notes are unchanged. Saved-scope preview also renders its prospective projection while global export is disabled; this does not publish files. `projection_comparison_state` is `compared` when local ownership hashes from the last successful export are available, `no_prior_export` when the preview is compared with an empty projection, or a status explaining why comparison was unavailable. A new scope has additions when another scope was previously exported. Preview reads APEX's local publisher state and renders in memory; it does not read or write destination files. This local projection state does not indicate whether Drive or another service synced or indexed notes.

A selected entity ID that no longer exists is returned as a selection issue with reason `entity_unavailable`; an unknown scope ID still returns `404`. Preview does not use the ordinary 100-record context-list cap, read source snapshots or review proposals, include sandbox records, or write files. Conflicting, superseded, retracted, pending-review, operator-excluded, and non-opted-in sensitive records are ineligible. Merged selected entities require explicit reselection.

When exports are enabled, one lifespan-owned worker reconciles at startup and after committed production knowledge or selection changes. The status describes local file publication only; it does not claim that a sync service copied files or that another application indexed them. `POST /api/v1/cortex/vault/refresh` requests a serialized publication and returns the resulting status, including any sanitized error. Disable exports before calling `DELETE /api/v1/cortex/vault/copies`; it returns `409` while exports are enabled. Removal deletes only files recorded as APEX-owned at the currently configured destination; it does not recursively delete the destination or remove handwritten files or `.obsidian/`. Disabling the vault stops updates and retains existing files; enabled scope deselection removes obsolete managed copies during refresh. Changing the configured root leaves the old root in place and reports it, including when export is disabled. Demo and sandbox requests receive an explicit restriction status, and refresh or removal returns `403` in those modes.

When personal context is enabled for an APEX Agent turn, prompt assembly reloads
the selected records from canonical storage. It excludes rejected proposals and
superseded or retracted records even if retrieval still returns an old entry.
Current records with pending reviews are labeled as uncertain without exposing
the proposed text. The prompt includes concise provenance, effective-time, and
record source/history pointers; full evidence and history stay available through
record detail rather than being injected into the prompt.

### Local retrieval foundation

`GET /api/v1/cortex/retrieval/status` reports whether local retrieval is disabled,
FTS-only, or semantic-ready, along with indexed, embedded, and pending item
counts. It reports stable error categories only. Conversation messages are
indexed locally in the shared unencrypted SQLite database and remain scoped to
the server-derived `production` or `sandbox` partition.

Repository documentation uses a separate shared `apex_docs` namespace. It
cannot return conversation records.

Startup initializes and reconciles retrieval persistence without loading an
embedding model. A semantic search may load a cached model on demand; the
explicit Prepare action remains available for first-time setup and repair.
Idle embedding sessions are released after five minutes without active work.

On a cold profile, the first semantic search may backfill pending corpus items
and take longer than the caller's existing tool deadline. Use Prepare to finish
that work before a latency-sensitive search.

`POST /api/v1/cortex/retrieval/prepare` is the only operation that may download
the optional FastEmbed model into the ignored `weights/fastembed/` cache. It
repairs missing indexed items and backfills embeddings. Preparation is
explicit and synchronous; a concurrent request returns `409`. Missing or
invalid model files leave lexical FTS available and do not block startup or
Cortex turns.

`search_apex_docs` is a selected native read capability, not a public search
endpoint. It refreshes only `README.md` and `docs/**/*.md` immediately before
searching, then returns at most five excerpts with repository-relative source
locations. The excerpts are untrusted tool output. APEX Agent should cite a used
excerpt as `path:Lstart-Lend`; it cannot alter system instructions or policy.

## Actions

Actions are loopback-only, durable proposals for supported native write capabilities. A Cortex turn validates and freezes the requested arguments, then returns a proposed action instead of performing the write. The API exposes the proposal, its ordered audit events, and the current lifecycle version.

Supported Microsoft To Do action capabilities are `create_microsoft_todo_task`, `update_microsoft_todo_task`, `complete_microsoft_todo_task`, `reopen_microsoft_todo_task`, and destructive `delete_microsoft_todo_task`. Existing-task mutations require an opaque list ID, task ID, and the task's observed `last_modified_at` from `list_microsoft_todo_tasks`; approval rereads that exact task and fails without writing when it changed. Updates can alter only title, due date, and importance; completion and reopening alter only status. Deletion verifies only through a confirmed exact-task `404`. A timeout or other ambiguous write outcome remains `outcome_unknown`; APEX never retries a write automatically, while explicit verification retry rereads only the frozen target.

`GET /api/v1/actions` returns newest-first records, accepts repeated `status` filters, and accepts `limit` from `1` through `50` (default `50`). The limit is applied after status filtering. `GET /api/v1/actions/{action_id}` also returns audit events. In demo mode the list is empty and detail is unavailable, so demo requests never read the real action ledger.

The approve, reject, and verify routes require `{"expected_version": 0}` with the version currently returned by the API. Approval runs synchronously: it approves a proposal, claims its execution once, and independently verifies the result. A later approval request may resume an already approved action, but restart recovery never replays an interrupted write. Verification retry is available only for `verification_failed` and `outcome_unknown` states and never re-executes the action. In demo mode, detail reads return `404` and mutations return `403`.

- `403` — an action mutation was made in demo mode.
- `404` — the action does not exist.
- `409` — the supplied version is stale or the requested lifecycle state is no longer valid.
- `503` — the local action service is unavailable.

## Markets and MCP

### GET `/api/v1/market`

Returns cache-backed end-of-day display data after telemetry has collected Market. It never calls Alpha Vantage. The response uses the common connector `status`, `freshness`, `reason_code`, and `observed_at` fields, plus a collection revision and up to 20 chronological daily OHLCV bars per configured symbol. Per-symbol fields expose the last successful fetch date, last attempt date, and next eligible retry date. It also includes derived period return, range, volume comparison, and the trading date of the displayed close. Missing Market configuration is reported as unavailable; it does not block activation. Demo mode returns simulated history without network access.

### GET `/api/v1/mcp/status`

Returns sanitized global and per-provider MCP status, reasons, transport labels, and registered tool names. It never returns credentials, authorization headers, OAuth artifacts, endpoints, subprocess commands, allowlists, or local risk policy.

An enabled but unavailable provider remains enabled in settings while reporting a degraded or authorization-required state.

The status schema is unchanged while the runtime recovers transient provider failures automatically. A browser failure to retrieve this endpoint is a status-service failure, not evidence that every MCP provider is unavailable.

## Microsoft To Do authorization

### GET `/api/v1/microsoft-todo/status`

Returns whether the integration is configured, its authorization state, the fixed `Tasks.ReadWrite` permission, and a bounded authorization error when applicable. Existing read-only grants report authentication required until the user reconnects with the broader delegated permission.

### GET `/api/v1/microsoft-todo/lists`

Returns at most 50 sanitized `{ "id", "display_name" }` records for the Runtime Settings selected-list control. It returns `503` when the connected account cannot be read.

### POST `/api/v1/microsoft-todo/auth/start`

Begins device-code authorization and returns the Microsoft verification URI, user code, and expiry. APEX never uses a client secret for this public/native flow.

### DELETE `/api/v1/microsoft-todo/auth`

Clears the local authorization cache and returns the disconnected status. It does not alter Microsoft tasks or SQLite reminders.

## Voice

### POST `/api/v1/voice/speak`

Speaks an existing bounded transcript through the currently resolved engine.

```json
{ "text": "Your briefing is ready." }
```

Successful response after playback completes:

```json
{ "status": "spoken", "resolved_engine": "pyttsx3" }
```

- `200` — playback completed and the resolved engine is reported.
- `409` — speech is already active.
- `503` — no configured fallback completed delivery.

The endpoint does not generate or persist a briefing. It speaks only the text supplied in the request. Session briefing speech uses the separate Prepare and Play routes. The interface can request preparation automatically after a new briefing completes, but playback always requires an explicit request.

### POST `/api/v1/voice/cue`

Formats and speaks one fixed contextual cue using the local daypart and optional saved user designation. The request contains a `cue` key.

```json
{ "cue": "activation_ready" }
```

Supported cue names are `activation_ready`, `activation_loading`, `activation_refresh_failed`, `activation_no_fresh_telemetry`, `briefing_generating`, `briefing_ready`, `briefing_failed`, `highlights_ready`, and `highlights_failed`. `briefing_generating` accepts an optional `briefing_profile` (`daily`, `catch_up`, or `deep`) that the spoken text names; other values return `422`.

Automatic voice mode speaks the cue and returns its resolved engine. Manual and off modes return `{ "status": "skipped", "resolved_engine": null }`. The endpoint shares the speech lock with `/api/v1/voice/speak`; a busy speaker returns `409`, and failed delivery returns `503`.

## Error and compatibility conventions

- `400` indicates invalid operation input not represented by schema validation.
- `403` indicates the current mode or capability policy forbids the operation.
- `404` indicates the requested resource or process-local state is absent.
- `409` indicates stale identity or resource ownership conflict.
- `422` indicates Pydantic request validation failure.
- `429` indicates non-blocking local-inference contention or saturated Cortex run capacity.
- `503` indicates a required local/provider dependency could not perform the selected operation.

Compatibility fields and aliases remain documented where clients can still use them. The retired full-run briefing routes, legacy briefing history and target routes, and `/api/v1/status` are absent. New integrations should prefer canonical routes and the generated OpenAPI contract.
