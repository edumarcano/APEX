import sqlite3
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from pydantic import ValidationError

from core.portfolio.models import PortfolioEnrollment, PortfolioProjectPatch
from core.context import ContextPolicy
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectScope, admit_project, bind_project, current_access


class ProjectAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.store = PortfolioStore(sqlite3.connect(":memory:"))
        self.addCleanup(self.store.close)
        self.agent = SimpleNamespace(sandbox_mode=False, allow_project_cloud=False, allow_project_search=False)
        settings = self.enterContext(patch("core.settings.get_settings_store"))
        self.snapshot = settings.return_value.get_snapshot
        settings.return_value.get_snapshot.return_value = SimpleNamespace(ask_apex=self.agent)
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=True))

    def test_absence_never_implies_all_or_inherits_an_outer_run(self):
        access = admit_project(ProjectScope(kind="all"), self.store)
        with bind_project(access):
            with bind_project(admit_project(None, None)):
                self.assertIsNone(current_access())
            self.assertIs(current_access(), access)
        self.assertIsNone(current_access())
        for payload in ({"kind": "project"}, {"kind": "all", "project_id": "other"},
                        {"kind": "all", "mode": "production"}):
            with self.assertRaises(ValidationError):
                ProjectScope.model_validate(payload)

    def test_untracking_or_partition_change_revokes_an_admitted_project(self):
        project = self.store.enroll("production", PortfolioEnrollment(name="Example", repository="example/repo"))
        scope = ProjectScope(kind="project", project_id=project.id)
        access = admit_project(scope, self.store)
        self.agent.sandbox_mode = True
        with self.assertRaises(PermissionError):
            access.require_model("local")
        with self.assertRaises(PermissionError):
            admit_project(scope, self.store)
        self.agent.sandbox_mode = False
        self.store.update("production", project.id, PortfolioProjectPatch(tracked=False))
        with self.assertRaises(PermissionError):
            access.validate()

    def test_project_turn_cannot_search_unscoped_personal_history(self):
        policy = ContextPolicy("apex", "production", True)
        with bind_project(admit_project(ProjectScope(kind="all"), self.store)):
            self.assertFalse(policy.permits_retrieval)
        self.assertTrue(policy.permits_retrieval)

    def test_mode_and_consent_are_never_combined_across_settings_revisions(self):
        scope = ProjectScope(kind="all")
        self.agent.allow_project_cloud = self.agent.allow_project_search = True
        access = admit_project(scope, self.store)
        production = SimpleNamespace(ask_apex=SimpleNamespace(
            sandbox_mode=False, allow_project_cloud=False, allow_project_search=False,
        ))
        sandbox = SimpleNamespace(ask_apex=SimpleNamespace(
            sandbox_mode=True, allow_project_cloud=True, allow_project_search=True,
        ))
        self.snapshot.side_effect = [production, sandbox]
        with self.assertRaises(PermissionError):
            access.require_model("cloud")
        self.snapshot.side_effect = [production, sandbox]
        self.assertFalse(access.search_allowed())
        self.snapshot.side_effect = [sandbox, production, production]
        admitted = admit_project(scope, self.store)
        self.assertEqual(admitted.mode, "sandbox")

    def test_new_consent_requires_a_new_run_and_revocation_takes_effect_immediately(self):
        scope = ProjectScope(kind="all")
        original = admit_project(scope, self.store)
        self.agent.allow_project_cloud = self.agent.allow_project_search = True
        with self.assertRaises(PermissionError):
            original.require_model("local")
        with self.assertRaises(PermissionError):
            original.require_model("cloud")
        self.assertFalse(original.search_allowed())
        allowed = admit_project(scope, self.store)
        allowed.require_model("cloud")
        with self.assertRaises(PermissionError):
            allowed.require_model("local")
        self.assertFalse(allowed.search_allowed())
        self.agent.allow_project_cloud = self.agent.allow_project_search = False
        with self.assertRaises(PermissionError):
            allowed.require_model("cloud")
        self.assertFalse(allowed.search_allowed())
