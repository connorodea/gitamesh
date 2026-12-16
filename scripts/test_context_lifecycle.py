import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parent


class ContextLifecycleTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("context-checkpoint"), "context-checkpoint is not installed")
    def test_real_checkpoint_survives_guard_and_session_reload(self):
        binary = shutil.which("context-checkpoint")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            env = {**os.environ, "HOME": str(root), "GITAMESH_CONTEXT_CHECKPOINT_BIN": binary}
            def run(*args, **kwargs):
                return subprocess.run(args, env=env, check=True, capture_output=True, text=True,
                                      timeout=30, **kwargs)

            run(binary, "init", "--repo", str(root), "--no-register", "--objective", "Recover the test session")
            run(binary, "decide", "Keep the recovery marker", "--repo", str(root),
                "--decision", "Recovery marker remains visible")
            result = run("python3", str(SCRIPTS / "context-precompact-codex.py"),
                         input=json.dumps({"cwd": str(root), "session_id": "recovery-test"}))
            self.assertEqual(json.loads(result.stdout), {})
            briefing = run(binary, "hook", "SessionStart", "--repo", str(root),
                           "--agent", "codex", "--session-id", "recovery-test", "--quiet",
                           input=json.dumps({"cwd": str(root)})).stdout
            self.assertIn("Recover the test session", briefing)
            self.assertIn("Keep the recovery marker", briefing)
            self.assertIn("Keep the recovery marker", (root / ".agent/HANDOFF.md").read_text())

    def test_install_preserves_existing_hooks_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            config = home / ".codex/hooks.json"
            config.parent.mkdir()
            original = {"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "existing"}]}]}}
            config.write_text(json.dumps(original))
            command = ["python3", str(SCRIPTS / "install-context-lifecycle.py"), "--home", str(home)]
            subprocess.run(command, check=True, capture_output=True)
            first = config.read_bytes()
            result = subprocess.run(command, check=True, capture_output=True, text=True)
            self.assertEqual(config.read_bytes(), first)
            self.assertIn("unchanged", result.stdout)
            hooks = json.loads(first)["hooks"]
            self.assertEqual(hooks["SessionStart"][0], original["hooks"]["SessionStart"][0])
            self.assertEqual(len(hooks["SessionStart"]), 2)
            self.assertEqual(len(hooks["PreCompact"]), 1)
            self.assertEqual(len(list(config.parent.glob("hooks.json.bak-*"))), 1)
            self.assertTrue((home / ".config/opencode/plugin/gitamesh-context-precompact.js").is_file())
            self.assertTrue((home / ".codex/hooks/gitamesh-context-precompact.py").is_file())
            self.assertTrue((home / ".claude/hooks/context-checkpoint-gitamesh-precompact.py").is_file())
            self.assertEqual(len(json.loads((home / ".claude/settings.json").read_text())["hooks"]["PreCompact"]), 1)

    def test_installer_upgrades_claude_checkpoint_hook_and_preserves_others(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            config = home / ".claude/settings.json"
            config.parent.mkdir()
            old = f"{home.resolve()}/.local/bin/context-checkpoint hook PreCompact --quiet"
            config.write_text(json.dumps({"hooks": {"PreCompact": [{"hooks": [
                {"type": "command", "command": old},
                {"type": "command", "command": "another-hook"},
            ]}]}, "other": "kept"}))
            subprocess.run(["python3", str(SCRIPTS / "install-context-lifecycle.py"), "--home", str(home)], check=True, capture_output=True)
            data = json.loads(config.read_text())
            handlers = data["hooks"]["PreCompact"][0]["hooks"]
            self.assertEqual(len(handlers), 2)
            self.assertIn("context-checkpoint-gitamesh-precompact.py", handlers[0]["command"])
            self.assertIn("--agent claude-code", handlers[0]["command"])
            self.assertEqual(handlers[1]["command"], "another-hook")
            self.assertEqual(data["other"], "kept")

    def test_installer_upgrades_only_its_old_precompact_hook(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            config = home / ".codex/hooks.json"
            config.parent.mkdir()
            old = f"{home.resolve()}/.local/bin/context-checkpoint hook PreCompact --agent codex --quiet"
            config.write_text(json.dumps({"hooks": {"PreCompact": [{"hooks": [
                {"type": "command", "command": old},
                {"type": "command", "command": "another-hook"},
            ]}]}}))
            subprocess.run(["python3", str(SCRIPTS / "install-context-lifecycle.py"), "--home", str(home)], check=True, capture_output=True)
            handlers = json.loads(config.read_text())["hooks"]["PreCompact"][0]["hooks"]
            self.assertEqual(len(handlers), 2)
            self.assertIn("gitamesh-context-precompact.py", handlers[0]["command"])
            self.assertEqual(handlers[1]["command"], "another-hook")

    def test_codex_guard_checks_result_and_saved_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            agent_dir = root / ".agent"
            agent_dir.mkdir()
            for name in ("CHECKPOINT.md", "HANDOFF.md"):
                (agent_dir / name).write_text("saved")
            fake = root / "checkpoint"
            fake.write_text('#!/usr/bin/env python3\nimport os\nprint(os.environ["GITAMESH_FAKE_RESULT"])\n')
            fake.chmod(0o700)
            for status in ("ok", "noop", "locked", "deferred", "invalid", "uninitialized", "disabled"):
                with self.subTest(status=status):
                    env = {**os.environ, "GITAMESH_CONTEXT_CHECKPOINT_BIN": str(fake),
                           "GITAMESH_FAKE_RESULT": json.dumps({"status": status, "repo": str(root), "agent_dir": ".agent"})}
                    result = subprocess.run(["python3", str(SCRIPTS / "context-precompact-codex.py")],
                                            input=json.dumps({"cwd": str(root)}), env=env,
                                            check=True, capture_output=True, text=True, timeout=10)
                    response = json.loads(result.stdout)
                    if status in ("ok", "noop"):
                        self.assertEqual(response, {})
                    elif status in ("uninitialized", "disabled"):
                        self.assertIn(status, response["systemMessage"])
                    else:
                        self.assertIs(response["continue"], False)
                        self.assertIn(status, response["stopReason"])
            (agent_dir / "HANDOFF.md").unlink()
            env["GITAMESH_FAKE_RESULT"] = json.dumps({"status": "noop", "repo": str(root), "agent_dir": ".agent"})
            result = subprocess.run(["python3", str(SCRIPTS / "context-precompact-codex.py")],
                                    input=json.dumps({"cwd": str(root)}), env=env,
                                    check=True, capture_output=True, text=True, timeout=10)
            self.assertIs(json.loads(result.stdout)["continue"], False)
            env["GITAMESH_FAKE_RESULT"] = "[]"
            result = subprocess.run(["python3", str(SCRIPTS / "context-precompact-codex.py")],
                                    input=json.dumps({"cwd": str(root)}), env=env,
                                    check=True, capture_output=True, text=True, timeout=10)
            self.assertIs(json.loads(result.stdout)["continue"], False)
            for status in ("locked", "deferred", "invalid", "uninitialized", "disabled"):
                env["GITAMESH_FAKE_RESULT"] = json.dumps({"status": status, "repo": str(root)})
                result = subprocess.run(["python3", str(SCRIPTS / "context-precompact-codex.py"), "--agent", "claude-code"],
                                        input=json.dumps({"cwd": str(root)}), env=env,
                                        check=True, capture_output=True, text=True, timeout=10)
                response = json.loads(result.stdout)
                if status in ("uninitialized", "disabled"):
                    self.assertEqual(response, {})
                else:
                    self.assertEqual(response["decision"], "block")

    def test_opencode_compaction_invokes_checkpoint_and_includes_briefing(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            plugin = root / "plugin.mjs"
            plugin.write_text((SCRIPTS / "context-precompact-opencode.js").read_text())
            fake = root / "checkpoint"
            fake.write_text('''#!/usr/bin/env python3
import json, os, sys
sys.stdin.read()
if sys.argv[1] == "precompact":
    print(json.dumps({"status": os.environ.get("GITAMESH_FAKE_STATUS", "ok"), "repo": os.environ["GITAMESH_FAKE_REPO"]}))
else:
    print("briefing " + " ".join(sys.argv[1:]))
''')
            fake.chmod(0o700)
            (root / ".agent").mkdir()
            for name in ("CHECKPOINT.md", "HANDOFF.md"):
                (root / ".agent" / name).write_text("saved")
            runner = root / "runner.mjs"
            runner.write_text('''import { GitameshContextCheckpoint } from "./plugin.mjs";
const hook = await GitameshContextCheckpoint({ directory: "/repo path" });
const system = { system: [] };
await hook["experimental.chat.system.transform"]({ sessionID: "session-1" }, system);
const output = { context: [] };
await hook["experimental.session.compacting"]({ sessionID: "session-1" }, output);
console.log(JSON.stringify({ system: system.system, context: output.context }));
''')
            env = {**os.environ, "GITAMESH_CONTEXT_CHECKPOINT_BIN": str(fake), "GITAMESH_FAKE_REPO": str(root)}
            result = subprocess.run(["node", str(runner)], env=env, check=True, capture_output=True, text=True, timeout=10)
            output = json.loads(result.stdout)
            self.assertIn("hook SessionStart --repo /repo path --agent opencode", output["system"][0])
            briefing = output["context"][0]
            self.assertIn("hook SessionStart --repo /repo path --agent opencode", briefing)
            self.assertIn("--session-id session-1", briefing)
            env["GITAMESH_FAKE_STATUS"] = "locked"
            failure = subprocess.run(["node", str(runner)], env=env, capture_output=True, text=True, timeout=10)
            self.assertNotEqual(failure.returncode, 0)
            self.assertIn("checkpoint locked", failure.stderr)
            env["GITAMESH_FAKE_STATUS"] = "uninitialized"
            missing = subprocess.run(["node", str(runner)], env=env, check=True, capture_output=True, text=True, timeout=10)
            self.assertIn("no checkpoint was saved", json.loads(missing.stdout)["context"][0])


if __name__ == "__main__":
    unittest.main()
