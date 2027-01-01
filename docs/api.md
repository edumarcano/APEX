# APEX API

This is the behavioral reference for APEX's loopback HTTP API at `http://127.0.0.1:8000`. It explains workflows, ownership, and meaningful errors. FastAPI's generated [`/docs`](http://127.0.0.1:8000/docs) and [`/openapi.json`](http://127.0.0.1:8000/openapi.json) are the canonical exhaustive request and response schemas.

The API has no authentication and is intentionally bound to loopback. A request whose Host is not `127.0.0.1` or `localhost` (any port) is rejected with HTTP 400 before routing. `APEX_ALLOWED_ORIGINS` controls browser CORS policy, including the Windows desktop shell's `http://tauri.localhost` origin; when set, its comma-separated values replace the defaults. CORS does not authorize non-browser clients or make remote binding safe. See [Configuration](configuration.md) and [Privacy](privacy.md).

The included [`uv run apex`](cli.md) command is a thin loopback client for a focused subset of these routes. It does not add routes or bypass their validation, action version checks, or runtime-mode behavior.

Use the sections below for operation behavior and examples. For a typical integration:

- Check readiness before submitting work.
- Create a conversation for an Agent request. Saved briefings are read-only.
- Poll saved run/session state or subscribe to run events for asynchronous work.
- Read the current action version or context-review revisions before making a decision.

## Local workspace

The default workspace uses `/api/v1/portfolio/workspace`. Boot config
advertises `workspace_version: 1`. Read `GET /api/v1/portfolio/workspace/mode`
first and send the displayed `X-APEX-Portfolio-Mode` on subsequent requests.
Responses use
`Cache-Control: no-store`. On `412`, clear the displayed data and reload the
active mode. Invalid input returns a redacted `422`. Missing targets return
`404`, revision or operation conflicts return `409`, and unavailable storage
returns `503`. Legacy projects require a separate upgrade before new writes.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/api/v1/portfolio/workspace/mode` | Discover the active mode without supplying a header. |
| POST | `/api/v1/portfolio/workspace/upgrade` | Preview pending projects. Repeat with the returned proof as `confirm` and a `focus` ID if required. Review any conflict before retrying. |
| GET | `/api/v1/portfolio/workspace/memory/{page_id}` | Resolve a Notion citation with the current shared memory permissions. |
| POST | `/api/v1/portfolio/workspace/owner-message` | Apply a supported local command and return a receipt for Undo. |
| POST | `/api/v1/portfolio/workspace/projects/{project_id}/erasure` | Preview deletion of an archived project or supply an archived `thought` ID. Show the impact before repeating with `confirm`. A changed impact invalidates the proof. |
| GET | `/api/v1/portfolio/workspace/projects` | Read the mode, collection revision and projects in placement order. Each project includes `has_logo`, a `bookmark` line (the bookmark or latest active writing) and activity measures (`saved`, `active`, `days_since_edit` and `weeks`). |
| POST | `/api/v1/portfolio/workspace/arrange` | Supply a UUID `operation_id`, `expected_revision`, ordered `focus` and ordered `deck`. Include every live project ID exactly once, with one through four in focus. The response contains the resulting collection revision. A stale revision returns 409. Undo submits the prior lists against the returned revision. |
| POST | `/api/v1/portfolio/workspace/projects` | Supply a name and UUID `operation_id`. Optional `color` uses six hexadecimal digits prefixed with #. Optional `logo` uses the same pixel format as the logo endpoint. The first live project enters focus. Later projects enter the front of the deck. |
| POST | `/api/v1/portfolio/workspace/projects/{project_id}/manage` | Supply a UUID `operation_id`, collection `expected_revision`, `project_revision` and `action`. Returns the collection revision. Use `edit` with a name and optional color and logo. Omit either to preserve it or send null to clear it. Use `complete` or `reopen` in any placement. Use `archive` with a deck project ID in `replacement` when removing the last focused project with live peers. Use `restore` to return to the deck or to focus if alone. Stale changes return 409. |
| GET | `/api/v1/portfolio/workspace/projects/{project_id}/logo` | Read `logo` as null or 64 × 64 RGBA pixels in row order, encoded as 32,768 lowercase hexadecimal characters. The editor converts a PNG locally before creation or a `manage` request. |
| GET | `/api/v1/portfolio/workspace/projects/{project_id}/archived` | Read the saved board of an archived project without restoring it. Ordinary board access, writing and refresh require a live project. |
| GET | `/api/v1/portfolio/workspace/projects/{project_id}/repositories` | Read cached repository identities and coverage for a live workspace project, including existing multi-repository projects. No provider request. |
| POST | `/api/v1/portfolio/workspace/projects/{project_id}/repositories` | Attach the first repository or repeat the same attachment. A different second repository returns 409. Supply `repository` as an owner/repo slug. A collision returns the existing `owner_id` and `archived` flag without restoring the owner. |
| GET | `/api/v1/portfolio/workspace/scheduled` | List scheduled thoughts in General and live projects. The client compares each instant with the current clock, including on resume. |
| GET | `/api/v1/portfolio/workspace/general` | Read active General thoughts. Use `include_archived=true` to include completed and archived thoughts. |
| GET | `/api/v1/portfolio/workspace/projects/{project_id}/thoughts` | Read active thoughts in one project. |
| GET | `/api/v1/portfolio/workspace/projects/{project_id}/history` | Read saved project moments, version text, explicit links, and cached releases and merges. Use `archived=true` only for archived projects. Workspace thought writes and reference and Desk mutations accept an optional `visit` UUID query parameter for grouping committed changes. |
| GET | `/api/v1/portfolio/workspace/projects/{project_id}/board` | Read project groups, active, completed and archived thoughts, and the ordered reference strip. `link_titles` maps available sources to labels using `item:<id>` and `reference:<id>` keys. Search and filtering run locally. |
| POST | `/api/v1/portfolio/workspace/organize` | Supply `operation_id`, `project_id`, `action` and the affected thought IDs and revisions in `thoughts`. Use `group` with a name to create a group. Use `move` with a group ID or null for Unsorted. For `remove`, include the group ID and every current member, including archived thoughts. For `bookmark`, place the new target first and include any displaced bookmark. Use `unbookmark` to clear a bookmark. Both projects and General (`project_id: null`) support `complete`, `reopen`, `archive` and `restore`. Completion and archive clear reminders and bookmarks. Restore preserves completion. |
| POST | `/api/v1/portfolio/workspace/thoughts` | Supply `operation_id`, `project_id` (null for General) and `text`. An edit also requires `thought_id` and `expected_revision`. Omitted `group_id`, `intent`, `scheduled_at` and `links` preserve existing values. For a scheduled reminder use an offset-aware `scheduled_at`. For a project revisit use the current entry UUID as `next_visit_after`. Set both to null to dismiss. Omit both to preserve the current reminder. Link entries contain `kind` (thought, item or reference) and `target`. |
| POST | `/api/v1/portfolio/workspace/file` | Supply `operation_id`, `project_id` and `thoughts` containing ID and revision pairs. File up to 100 unarchived General thoughts in one transaction, preserving completion and open edit drafts. |
| POST | `/api/v1/portfolio/workspace/undo` | Supply a new `operation_id` and the filing or organization operation ID as `receipt`. Every affected revision must still match. |
| GET | `/api/v1/portfolio/workspace/operations/{operation_id}` | Reconcile an uncertain thought save, filing or Undo before resending the identical request. The receipt describes the original result. Its `changed` flag distinguishes a committed change from an unchanged save. Reload for the latest state. |

| GET | `/api/v1/portfolio/workspace/drafts` | Read unfinished local writing in this mode. |
| PUT | `/api/v1/portfolio/workspace/drafts` | Save the draft UUID, increasing revision, context, origin, destination, text and editing metadata. An edit may carry `base_text_version` for resolving metadata conflicts. Both project IDs must still exist. A retired ID cannot be reused. |
| POST | `/api/v1/portfolio/workspace/drafts/discard` | Retire a draft by ID and revision. Returns `204`. |

Include the draft ID and revision in the optional `draft` object on a
thought save. The matching recovery text is retired in the same transaction.
A missing group or changed original leaves recovery available.

## Portfolio

The following section includes legacy contracts. Workspace hosts reject
old pin, project choice, project enrollment and Notion review mutations
with `409`. Use the workspace routes above. Shared reference and Desk
mutations require `X-APEX-Workspace: 1` in addition to the mode header.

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

A `local_file` source contains a `filename` and an opaque `binding_id` from the Windows desktop picker. Its `url` and `repository` are null. The `available` flag describes the saved metadata. The desktop app checks actual file availability on preview. Omit `title` for attachments. Creation uses the filename as the title and the binding ID as the reference ID, so retrying the same selection can return the same row. Relinking retains the title used for sorting and displays the new filename. File paths and contents stay out of the API. The desktop preview and external open commands accept only project scope, reference ID and binding ID. See [supported file types](getting-started.md).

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

The workspace sends `drawer` (`browse`, `issues`, `linked` or `activity`) and an optional `repository_id` before pagination. Pair `drawer: "issues"` with `scope: "issues"` for confirmed open issues. Use `pending_items` to include unsaved item selections in the linked view. This query never saves the selection.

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

Use `/api/v1/portfolio/projects/{project_id}/notion` with the displayed `X-APEX-Portfolio-Mode`. The preview reads only the selected page through the configured Notion integration. It returns at most 100 top-level blocks and 32,000 text characters. Unsupported, nested or clipped content marks an excerpt. It stores no body and grants no Lynx access. A changed revision returns 409. Sandbox reads use sample text.

Other operations return a local snapshot with the mapped source, connection status, last successful read, pending notes and a `truncated` flag. Responses use `Cache-Control: no-store`.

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
| POST | `/api/v1/portfolio/projects/{project_id}/notion/preview/{reference_id}` | Read one saved page on request. Supply the Library revision as `expected_revision`. Returns a title, ordered plain text block pairs and an `excerpt` flag. |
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
| GET | `/api/v1/diagnostics/resources` | CPU percentage and host RAM and active profile volume capacity. Each metric can be null. RAM and disk report total and free bytes. RAM uses available memory. |
| GET | `/api/v1/briefing-sessions` | Saved briefing-session summaries for the active partition |
| GET | `/api/v1/briefing-sessions/{session_id}` | Saved briefing-session detail and completed artifact |
| GET | `/api/v1/briefing-sessions/{session_id}/evidence/{evidence_id}` | Evidence captured by a completed session |
| GET | `/api/v1/actions` | List durable action proposals |
| GET | `/api/v1/actions/{action_id}` | Inspect one proposal and its audit events |
| POST | `/api/v1/actions/{action_id}/approve` | Approve, execute, and verify one action |
| POST | `/api/v1/actions/{action_id}/reject` | Reject one pending action |
| POST | `/api/v1/actions/{action_id}/verify` | Retry verification without replaying execution |
| GET | `/api/v1/cortex/agent` | APEX Agent and unified model catalog |
| POST | `/api/v1/cortex/models/verify` | Explicit non-generative cloud model access check |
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
| GET | `/api/v1/mcp/status` | Sanitized MCP runtime status |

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

The legacy `device_context.location_enabled` preference defaults to `false`. The unified interface has no Weather panel.

### GET `/api/v1/config`

The top-level `reduced_motion` and `show_backdrop` flags reflect saved display preferences. The response also includes boot-time interface values such as Agent query enablement, the effective model selection, voice defaults, market enablement, message limits, runtime modes, and `cortex_initial_selection` containing `canonical_name` ("APEX Agent"), default or resolved `display_name` ("Lynx"), and the saved selection. When no model is selected, `cortex_initial_selection.model_id`, `settings.ask_apex.selected_model` in the settings response and `selected_model` in the Agent catalog are null.

### GET `/api/v1/settings`

Returns the resolved settings envelope. Top-level `github_configured` and `notion_configured` indicate credential presence without revealing credentials or checking connectivity. Both are false in demo mode and the active development sandbox.

Use the generated OpenAPI schema for the full envelope and [Configuration](configuration.md#runtime-settings) for field meanings and defaults. The envelope includes `settings`, local-overlay status, load warnings, and active development/demo modes.

`football.teams`, `market.symbols`, `calendar`, `context_vault`, and `microsoft_todo.reminder_list_id` are returned in the resolved settings snapshot. APEX Agent settings persist the model selection and cloud preferences. Historical records retain the original provider and runtime. The optional Microsoft To Do list ID is opaque, bounded to 512 characters, and is never selected or cleared automatically. OpenAPI contains the complete shape.

### PATCH `/api/v1/settings`

`ask_apex.allow_project_cloud` defaults to false and controls permission to send project data to cloud models. Display preferences use `ui.reduced_motion` and `ui.show_backdrop`.

The API accepts both legacy `ui.experience` values. Both open Home. A partial `ui.project_layout` patch updates only the supplied [desktop layout preferences](configuration.md#project-layout) in the selected profile.

Accepts a strict partial patch for the optional user designation, optional agent display name, connector features, sports modules, followed football teams, market symbols, Google Calendar selection and label display, Context vault enablement and scopes, Agent query settings, voice, desktop launch, completion and scheduled notification preferences, device-location enablement, tracked MCP enablement, and local activity report folder settings. Desktop preferences are `desktop.launch_on_startup`, `desktop.completion_notifications` and `desktop.scheduled_notifications`, all defaulting to `false`. Settings responses include the read-only `archived_retention_days` for archived conversations. `device_context.location_enabled` defaults to `false`; saving it does not request OS permission. A committed disable clears pending acquisition and the in-memory fix. The supported `features` toggles are `weather`, `sports`, `calendar`, and `market`; `features.news` is retired and returns `422` as an unknown field. Unknown fields return `422`. An empty object returns the current envelope without writing.

```json
{
  "user_designation": "Chief",
  "voice": { "mode": "manual" },
  "context_vault": { "enabled": true, "scopes": [] },
  "mcp": { "servers": { "github": { "enabled": true } } }
}
```

The store validates and transactionally replaces `config.local.json` before publishing the new snapshot. A permanent write failure returns `500` and leaves active settings unchanged. MCP changes reconcile only after persistence succeeds.

A model selection must name a supported cloud model. Retired local settings are ignored when reading older files and rejected in new patches. Unrelated patches preserve an unselected model.

Environment modes, prompt text, credentials, MCP endpoints and commands, allowlists, and tool risks are not patchable. The optional `user_designation` and retired `agent_display_name` fields persist to the gitignored local settings overlay. Only the first affects how Lynx addresses you.

### GET `/api/v1/google-calendar/calendars`

Returns up to 250 sanitized calendars that APEX can read for event details, including hidden calendars. The primary calendar uses the stable ID `primary`; each choice also includes its display name and primary/hidden flags. `truncated` reports whether the bounded discovery stopped before every page was read. Demo mode returns fixed non-personal choices, and unavailable Google authorization or discovery returns `503`.

## Runtime status

### GET `/api/v1/diagnostics`

Returns current CPU, memory, disk, and network diagnostics for the interface. This poll is independent of telemetry.

## Retired dashboard routes

The main API no longer serves telemetry, dashboard preflight, market, reminder, Microsoft To Do, external activity report or speech routes. Project Activity stays available through Portfolio. Existing profile settings and historical evidence remain in local storage. Legacy voice and dashboard fields do not activate these services.

## Project scope for Lynx

Conversation creation, conversation updates, turns and runs accept an optional `project_scope` field in the JSON body. Use `{"kind":"project","project_id":"<tracked-id>"}` for one tracked project or `{"kind":"all"}` for All projects. The server selects the runtime mode. Omitting the field selects an unscoped conversation without tools.

The review workspace adds `?workspace=1` to conversation and run requests and requires an explicit scope. Use `{"kind":"general"}` or `project_scope=general` for unassigned saved thoughts. General has separate history and no project tools or activity metadata. All projects covers live focus and deck projects. In the workspace, `search_thoughts` replaces `read_desk`. It reads current saved versions and their organization and recent event dates. A turn may set `include_archived: true` to include archived thoughts in accessible projects. A thought attachment uses `item_kind: "thought"`, its ID, and the project ID or null for General. Drafts stay local. A changed source or revoked permission stops further provider attempts.

Repeat the same scope on subsequent requests. For list and detail reads, conversation deletion, run events and cancellation, and existing briefing resources, use `?project_scope=project&project_id=<tracked-id>` or `?project_scope=all`. A missing or different scope cannot retrieve a scoped resource. Duplicate scope parameters are invalid. Switching scopes requires a separate conversation.

The drawer sends a single `X-APEX-Portfolio-Mode` header with the displayed mode (`production`, `sandbox` or `demo`). On a mode mismatch, discard the open workspace and reload the current mode after HTTP 412. The header cannot select the server mode.

Scoped turns can use up to five read-only tools against the local cache. A single-project scope restricts all results to that project. Unscoped turns, including `apex ask`, have no tools. Lynx never invokes MCP or provider-hosted grounding.

| Read | Cached data |
| --- | --- |
| `list_projects` | Projects in scope |
| `read_desk` | A project's Desk |
| `search_library` | Matching Library items |
| `read_item` | One project item |
| `read_activity` | Dated project activity |

The Cortex API no longer exposes `tool-catalog`, `tool-preflight` or the `tool-profiles` routes. Get the model and shortcut catalog from `GET /api/v1/cortex/agent`.

Historical `selected_tool_names` and `tool_profile_id` remain readable. Saved restrictions can only narrow the five reads. Empty selections, `no_tools` and unknown restricted profiles grant none. A saved `all_allowed` profile remains subject to scope and any explicit selection.

## Briefing sessions

The session API is read-only. Clients can no longer create sessions or mark them presented. To ask for an update, start a new conversation and submit a normal turn with `shortcut_id` set to `catch_me_up`, `prompt` set to `Catch me up` and the conversation's project scope.

Saved sessions retain their original configuration, comparisons and evidence. Opening a session leaves its presentation timestamp unchanged.

### GET `/api/v1/briefing-sessions`

Returns up to 100 newest session summaries whose linked Cortex conversations are active in the current production or sandbox partition. Archived conversations are excluded before `limit` and `offset` are applied. `limit` defaults to 25 and accepts 1–100; `offset` defaults to 0. Summaries include run status and the first-presentation timestamp. Listing does not change presentation state. A session linked to an archived conversation remains addressable by ID until that conversation is permanently deleted.

### GET `/api/v1/briefing-sessions/{session_id}`

Returns session identity, captured model/profile configuration, run status, a safe `run_error_code` when the run has a classified error, evidence IDs, and the canonical artifact after successful completion. The artifact includes source comparison outcome and per-source checkpoint times when history comparison applies. Deep artifacts may include bounded investigation status and limitations in `investigation`; older artifacts omit this field. `invalid_model_output` means the model response failed host validation after one repair attempt. Failed, cancelled, interrupted, and still-running sessions return metadata without an artifact. Reading a session does not mark it presented. A session in another partition or an unknown session returns `404`.

### GET `/api/v1/briefing-sessions/{session_id}/evidence/{evidence_id}`

Returns one immutable evidence snapshot or unavailable-source entry captured with the completed artifact. The Briefing evidence inspector loads these records on demand. The conversation retains the opening artifact in its normal history. Saved evidence stays in the historical reader and is excluded from new turns. Evidence reads are partition-scoped and have no presentation side effect. A missing session/evidence entry returns `404`; evidence for a session that has not completed returns `409`.

## APEX Agent and cloud models

### GET `/api/v1/cortex/agent`

`shortcuts.all` and `shortcuts.project` list the available `{id, label}` pairs for All projects and a single project.

Returns the single APEX Agent and its ordered model catalog. Its `canonical_name` is "APEX Agent", and `display_name` is always "Lynx". Each entry supplies model/provider/runtime, supported reasoning controls, pricing, and availability diagnostics. Provider capability fields describe `streaming` (`native` or `completed_turn`), `structured_output` (`native` or `unavailable`), `usage_reporting` (`reported`, `estimated`, or `unavailable`), and the allowlisted `supported_runtime_measurements`. Native streaming is available for OpenRouter and Google AI Studio (Gemini). Structured output is enforced only on final tool-free turns by providers whose `structured_output` capability is `native`.

Cloud status starts as `configured` when a credential exists; it does not imply a provider has been reached. Explicit checks and completed inferences can report `verified`; sanitized errors can report unauthorized access, unavailable models, rate limits, quota or billing blocks, unreachable providers, or provider errors. The catalog remains available when no model is selected.

The top-level `demo_mode_active` flag identifies deterministic fixture responses. Demo requests need neither a selected model nor credentials. Otherwise, both turn and run submissions return `503` before admission if the provider key is missing. The CLI checks `credentials_configured` before creating a conversation.

Registered cloud models include `z-ai/glm-5.3-flash`, `meta/muse-ember-1.1`, `openai/gpt-6-luna`, and `gemini-helium`.

### POST `/api/v1/cortex/models/verify`

Runs one user-triggered, non-generative metadata check for a visible credential-backed cloud model:

```json
{ "model_id": "z-ai/glm-5.3-flash" }
```

Google AI Studio uses the Gemini API model metadata endpoint. OpenRouter uses authenticated `GET /api/v1/endpoints/zdr` and checks the route listing. For Muse Ember 1.1 the same entry must match both the model ID and `google-vertex/global`. A verified listing does not establish account access, strict retention terms or who pays for inference. See [model privacy](privacy.md#models-and-connected-services). The five-second probe sends no prompt, context, or provider tool call. Results are sanitized and cached; polling never triggers a probe.

- `400` / `422` — the model has no supported verification path.
- `403` — demo mode disallows provider contact.
- `404` — the model is not registered or visible.
- `409` — credentials are missing or that model already has a verification in progress.

### GET `/api/v1/cortex/conversations`

Lists conversations in the current server-derived partition. Pass `archived=true` to list archived conversations instead of active ones.

### POST `/api/v1/cortex/conversations`

Creates a durable `hud` or `cli` conversation.

### GET `/api/v1/cortex/conversations/{conversation_id}`

Returns one conversation and every stored message node in stable creation order.

### PATCH `/api/v1/cortex/conversations/{conversation_id}`

Updates title, archive state, active branch, or Agent.

### DELETE `/api/v1/cortex/conversations/{conversation_id}`

Permanently deletes an archived conversation and its stored message tree. The
conversation must belong to the current server-derived partition and must not
have a pending turn or active run. Active conversations cannot be deleted; archive them first. The route returns `409 Conflict` while retrieval persistence has an unsupported schema, preserving both conversation history and derived retrieval records until a compatible schema is available.

### Cortex turns

APEX owns Cortex conversation history in `apex_memory.db`. Conversations contain a tree of user and Agent messages, an active branch, Agent and historical selection metadata, timestamps, and archive state. Unsaved interface threads remain browser-local until their first accepted turn; archived conversations can be permanently deleted through the archived-only DELETE route. A background sweep also deletes archived conversations after the configured retention period, measured from when they were archived. Repeating Archive does not extend that period; restoring and later archiving starts a new period. A pending turn or active run postpones automatic deletion until a later sweep. An unsupported retrieval schema also postpones deletion: the route returns `409 Conflict`, and the maintenance worker logs the failed sweep and retries on its next scheduled pass.

`POST /api/v1/cortex/conversations/{conversation_id}/turns` runs one Cortex Engine turn. Clients send generated user and Agent message UUIDs, an optional parent ID, and the current turn inputs.

Both `/turns` and `/runs` accept an optional `shortcut_id` with the matching catalog label as `prompt` and the corresponding `project_scope`. Without an ID the prompt is literal. The conversation displays the label and retains the original expansion for follow-ups.

An optional `attachment` accepts only `{project_id, item_kind, item_id}` in the matching single-project scope. Use `project` with the project ID as `item_id` for a summary, or `pin`, `reference` or `github` for a cached item. The server checks the saved read permissions and availability before saving messages and again at dispatch. Follow-ups omit the attachment data. Repeating the same message IDs and inputs rejoins the run even if the item has changed. A different shortcut or attachment requires a new user message ID.

Successful project turns return up to 32 distinct `sources`. Each entry has
`project_id`, `item_kind`, `item_id` and `label`. The list includes the explicit
attachment and records returned by authorized lookups. Project, Desk and activity
summaries use the project identity. Sources describe the whole turn. Clients
must check current access and availability before opening an item.

The saved Agent message holds the list in `response_metadata.sources`. Completed
run records read it from that message. New answers omit raw project tool results
and tool traces. Older messages can still contain these fields.

Unscoped Agent messages may include `response_metadata.activity_steps`, a bounded
chronological list of observable model, tool, retry, action, response-start, and
terminal events. It contains no prompts, response text, tool arguments or results,
or provider reasoning.

```json
{
  "prompt": "What should I prioritize this afternoon?",
  "agent": "apex",
  "effort": "medium",
  "model_id": null,
  "user_message_id": "6dce6f5e-9f1e-4b2f-9930-0ca2668bd248",
  "agent_message_id": "d0b972df-2af6-42d3-9371-0433ccf9bd0a"
}
```

`model_id` and `effort` override saved preferences for one turn. If neither a saved model nor a supported explicit model is available, the request returns `400` before starting a run.

Conversation detail includes `continuation`. Only `eligible` conversations accept turns. A local, mixed, unverifiable or briefing history returns `read_only_local`, `read_only_mixed`, `read_only_unknown` or `read_only_briefing`. The server checks all branches and returns HTTP 409 for a blocked continuation. Start a new conversation to ask a separate question.

The server derives `sandbox` only when both `DEV_MODE` and the saved sandbox setting are active. Clients cannot select or cross partitions.

Conversation creation, updates, turns and runs reject tool selectors, `snapshot_id` and hosted-tool overrides with HTTP 422. Turn responses include `resolved_tool_selection`. Saved messages retain their `response_metadata`, including historical tool traces and activity.

- `400` — the model selection is missing or unsupported.
- `403` — Agent queries are disabled.
- `429` — Cortex run capacity is exhausted.
- `503` — selected provider or model unavailable.

Cortex Engine loops are bounded by the selected model profile. The final model turn is answer-only.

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

The closed event types are `run.snapshot`, `run.status`, `model.started`,
`model.completed`, `response.delta`, `response.reset`, `response.completed`,
`tool.started`, `tool.completed`, `action.proposed`, `usage.updated`,
`runtime.updated`, and `run.completed`. `run.snapshot` includes `activity_steps`,
a maximum of 64 sanitized timeline entries with event sequence, timestamp, type,
and allowlisted fields. Response text is provisional until
`response.completed`; `response.reset` tells a client to discard provisional
text after a late tool call.

The stream replays events after the supplied cursor. If that cursor is older
than the run's bounded replay buffer, APEX sends a fresh `run.snapshot`
instead. A snapshot contains safe run metadata and visible answer text only
while the process still holds that buffer. The backend keeps the 32 most
recent terminal buffers; older runs and runs recovered after a restart return
a durable snapshot with no replayed answer text. Comment heartbeats keep an
active stream open, and the stream closes after its terminal event. Closing a
client connection never cancels the run.

Live event replay is process-local and is not written to the run ledger. Project
answers omit the activity timeline from saved metadata. The live timeline does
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

## Actions

The action ledger retains previous proposals and their audit history. Lynx does not offer Microsoft To Do mutations.

`GET /api/v1/actions` returns newest-first records, accepts repeated `status` filters, and accepts `limit` from `1` through `50` (default `50`). The limit is applied after status filtering. `GET /api/v1/actions/{action_id}` also returns audit events. In demo mode the list is empty and detail is unavailable, so demo requests never read the real action ledger.

The approve, reject, and verify routes require `{"expected_version": 0}` with the version currently returned by the API. Approval runs synchronously: it approves a proposal, claims its execution once, and independently verifies the result. A later approval request may resume an already approved action, but restart recovery never replays an interrupted write. Verification retry is available only for `verification_failed` and `outcome_unknown` states and never re-executes the action. In demo mode, detail reads return `404` and mutations return `403`.

- `403` — an action mutation was made in demo mode.
- `404` — the action does not exist.
- `409` — the supplied version is stale or the requested lifecycle state is no longer valid.
- `503` — the local action service is unavailable.

## MCP

### GET `/api/v1/mcp/status`

Returns sanitized global and per-provider MCP status, reasons, transport labels, and registered tool names. It never returns credentials, authorization headers, OAuth artifacts, endpoints, subprocess commands, allowlists, or local risk policy.

An enabled but unavailable provider remains enabled in settings while reporting a degraded or authorization-required state.

The status schema is unchanged while the runtime recovers transient provider failures automatically. A browser failure to retrieve this endpoint is a status-service failure, not evidence that every MCP provider is unavailable.

## Error and compatibility conventions

- `400` indicates invalid operation input not represented by schema validation.
- `403` indicates the current mode or capability policy forbids the operation.
- `404` indicates the requested resource or process-local state is absent.
- `409` indicates stale identity or resource ownership conflict.
- `422` indicates Pydantic request validation failure.
- `429` indicates saturated Cortex run capacity.
- `503` indicates a required local/provider dependency could not perform the selected operation.

Compatibility fields and aliases remain documented where clients can still use them. The retired full-run briefing routes, legacy briefing history and target routes, and `/api/v1/status` are absent. New integrations should prefer canonical routes and the generated OpenAPI contract.
