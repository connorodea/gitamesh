#!/usr/bin/env python3
"""Gate compaction on an initialized repository's saved checkpoint."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def respond(**values):
    print(json.dumps(values))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--agent", choices=("codex", "claude-code"), default="codex")
    agent = parser.parse_args().agent

    def fail(reason):
        if agent == "claude-code":
            respond(decision="block", reason=reason)
        else:
            respond(**{"continue": False, "stopReason": reason})

    try:
        payload = json.load(sys.stdin)
        if not isinstance(payload, dict):
            raise ValueError("expected hook payload object")
        cwd = payload.get("cwd") or os.getcwd()
        binary = os.environ.get("GITAMESH_CONTEXT_CHECKPOINT_BIN") or str(
            Path.home() / ".local/bin/context-checkpoint"
        )
        command = [binary, "precompact", "--repo", cwd, "--agent", agent, "--json"]
        if payload.get("session_id"):
            command.extend(["--session-id", payload["session_id"]])
        result = subprocess.run(command, capture_output=True, text=True, timeout=45)
        data = json.loads(result.stdout)
        if not isinstance(data, dict):
            raise ValueError("expected checkpoint result object")
        status = data.get("status")
        if result.returncode == 0 and status in ("uninitialized", "disabled"):
            if agent == "claude-code":
                respond()
            else:
                respond(systemMessage=f"Context checkpoint is {status}; no checkpoint was saved.")
            return
        if result.returncode == 0 and status in ("ok", "noop"):
            root = Path(data["repo"]) / data.get("agent_dir", ".agent")
            if all((root / name).is_file() for name in ("CHECKPOINT.md", "HANDOFF.md")):
                respond()
                return
            status = "missing checkpoint or handoff"
        elif result.returncode != 0 and status in ("ok", "noop"):
            status = "command exited nonzero"
        fail(f"Context checkpoint failed ({status or 'unknown status'}). Save it before compaction.")
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
        fail("Context checkpoint could not be verified. Save it before compaction.")


if __name__ == "__main__":
    main()
