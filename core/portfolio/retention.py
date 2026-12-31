"""Archive-only erasure with an impact check in the same transaction."""

import json
from hashlib import sha256

from core.portfolio.store import PortfolioConflictError, PortfolioStore
from core.portfolio.workspace import validate_workspace


def erase(store: PortfolioStore, scope: str, project: str, thought: str | None, confirm: str | None):
    with store._transaction(write=confirm is not None) as conn:
        version = validate_workspace(conn)
        if not version:
            raise PortfolioConflictError("Workspace unavailable.")
        keys = (scope, project)
        row = conn.execute("""SELECT w.revision,w.placement,p.name FROM workspace_projects w
            JOIN portfolio_projects p ON (w.partition,w.project_id)=(p.partition,p.id)
            WHERE w.partition=? AND w.project_id=?""", keys).fetchone()
        whole = thought is None
        if not row or whole != (row["placement"] == "archived"):
            raise PortfolioConflictError("Open the matching archive.")
        notes = dict(conn.execute("""SELECT id,revision FROM workspace_thoughts WHERE partition=? AND project_id=?
            AND (? IS NULL OR (id=? AND archived=1))""", (*keys, thought, thought)))
        if not whole and not notes:
            raise PortfolioConflictError("Thought is not archived.")
        drafts = {}
        for draft in conn.execute("SELECT * FROM workspace_drafts WHERE partition=? AND payload IS NOT NULL", (scope,)):
            value = json.loads(draft["payload"])
            if value.get("thought_id") in notes or (whole and project in (value["origin"], value["project_id"])):
                drafts[draft["id"]] = draft["revision"]
        refs = list(conn.execute("SELECT id,source_kind,source_value FROM portfolio_references WHERE partition=? AND project_id=?", keys))
        files = [json.loads(ref[2])["binding_id"] for ref in refs if whole and ref[1] == "local_file"]
        affected = [ref[0] for ref in refs if whole or (ref[1] == "pin" and ref[2] in notes)]
        versions = conn.execute("""SELECT COUNT(*) FROM workspace_versions v JOIN workspace_thoughts t
            ON (v.partition,v.thought_id)=(t.partition,t.id) WHERE t.partition=? AND t.project_id=?
            AND (? IS NULL OR t.id=?)""", (*keys, thought, thought)).fetchone()[0]
        impact = dict(name=row["name"], thoughts=len(notes), versions=versions,
                      drafts=len(drafts), references=len(affected))
        proof = sha256(json.dumps([scope, project, thought, row["revision"], notes, drafts, affected, files,
                                   impact, store._home_revision(conn, scope)], sort_keys=True).encode()).hexdigest()
        if confirm is None:
            return dict(impact, proof=proof)
        if confirm != proof:
            raise PortfolioConflictError("Archive changed.")
        conn.executemany("UPDATE workspace_drafts SET payload=NULL WHERE partition=? AND id=?",
                         [(scope, key) for key in drafts])
        # Keep tombstones for replay. A shared operation must still describe the
        # surviving entries to History but must never be usable for Undo.
        for op in conn.execute("SELECT * FROM workspace_operations WHERE partition=? AND kind IN ('project','thought','retired')", (scope,)).fetchall():
            value = json.loads(op["result"])
            touched = whole and (value.get("project_id") == project or
                                 (op["kind"] == "project" and value.get("id") == project))
            for part in ("thoughts", "previous"):
                if part not in value:
                    continue
                kept = [t for t in value[part] if t["id"] not in notes]
                touched |= len(kept) != len(value[part])
                value[part] = kept
            if touched:
                if not value.get("thoughts"):
                    value = {}
                conn.execute("UPDATE workspace_operations SET kind='retired', result=? WHERE partition=? AND operation_id=?",
                             (json.dumps(value), scope, op["operation_id"]))
        ids = [(scope, key) for key in notes]
        # Invalidate stale edits before removing the links they would restore.
        for args in ids:
            conn.execute("""UPDATE workspace_thoughts SET revision=revision+1 WHERE partition=? AND id IN (
                SELECT thought_id FROM workspace_links WHERE partition=? AND kind='thought' AND target=?
            )""", (scope, *args))
        conn.executemany("DELETE FROM workspace_links WHERE partition=? AND kind='thought' AND target=?", ids)
        for table in ("workspace_links", "workspace_pin_aliases", "workspace_events", "workspace_details", "workspace_versions"):
            if table != "workspace_details" or version >= 2:
                conn.executemany(f"DELETE FROM {table} WHERE partition=? AND thought_id=?", ids)
        conn.executemany("DELETE FROM workspace_thoughts WHERE partition=? AND id=?", ids)
        for ref in affected:
            args = (*keys, ref)
            conn.execute("DELETE FROM portfolio_desk_items WHERE partition=? AND project_id=? AND reference_id=?", args)
            conn.execute("UPDATE portfolio_project_choices SET start_here_id=NULL WHERE partition=? AND project_id=? AND start_here_id=?", args)
            conn.execute("UPDATE portfolio_project_choices SET waiting_reference_id=NULL WHERE partition=? AND project_id=? AND waiting_reference_id=?", args)
            conn.execute("DELETE FROM portfolio_references WHERE partition=? AND project_id=? AND id=?", args)
        for key in notes:
            if conn.execute("DELETE FROM portfolio_pins WHERE partition=? AND project_id=? AND id=?", (*keys, key)).rowcount:
                conn.execute("INSERT OR REPLACE INTO portfolio_pin_receipts VALUES (?,?,NULL)", (scope, key))
        if thought == "waiting:" + project:
            conn.execute("UPDATE portfolio_project_choices SET waiting_reason=NULL WHERE partition=? AND project_id=?", keys)
        if whole:
            conn.execute("""DELETE FROM portfolio_open_feeds WHERE partition=? AND repository_id IN
                (SELECT id FROM portfolio_repositories WHERE partition=? AND project_id=?)""", (scope, *keys))
            tables = ["portfolio_project_choices", "portfolio_desks", "portfolio_acknowledgements",
                      "portfolio_pins", "portfolio_open_work", "portfolio_items", "portfolio_repositories"]
            if version >= 2:
                tables.append("workspace_groups")
            if version >= 3:
                tables.extend(["workspace_logos", "workspace_milestones"])
            if version >= 4:
                tables.append("workspace_reference_events")
            for table in [*tables, "workspace_projects"]:
                conn.execute(f"DELETE FROM {table} WHERE partition=? AND project_id=?", keys)
            conn.execute("DELETE FROM portfolio_projects WHERE partition=? AND id=?", keys)
            archived = conn.execute("""SELECT project_id FROM workspace_projects WHERE partition=?
                AND placement='archived' ORDER BY position""", (scope,)).fetchall()
            for index, (key,) in enumerate(archived):
                conn.execute("UPDATE workspace_projects SET position=? WHERE partition=? AND project_id=?", (index, scope, key))
        for binding in files:
            store._queue_retirement(conn, scope, project, binding)
        store._advance_home_revision(conn, scope)
        return {"deleted": True, "bindings": files}
