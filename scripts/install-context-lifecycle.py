#!/usr/bin/env python3
"""Install additive context checkpoint hooks for the current user's coding agents."""
import argparse
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import tempfile
from datetime import datetime, timezone


def save(path: Path, content: str) -> bool:
    if path.exists() and path.read_text(encoding="utf-8") == content:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        mode = stat.S_IMODE(path.stat().st_mode)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        shutil.copy2(path, path.with_name(path.name + ".bak-" + stamp))
    else:
        mode = 0o600
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as out:
        out.write(content)
        temp = Path(out.name)
    temp.chmod(mode)
    os.replace(temp, path)
    return True


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", type=Path, default=Path.home(), help="Home directory to configure")
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    binary = home / ".local/bin/context-checkpoint"
    hooks_path = home / ".codex/hooks.json"
    hooks_data = json.loads(hooks_path.read_text(encoding="utf-8")) if hooks_path.exists() else {}
    if not isinstance(hooks_data, dict) or not isinstance(hooks_data.setdefault("hooks", {}), dict):
        raise ValueError("Codex hooks must be a JSON object")
    hooks = hooks_data["hooks"]
    claude_path = home / ".claude/settings.json"
    claude_data = json.loads(claude_path.read_text(encoding="utf-8")) if claude_path.exists() else {}
    if not isinstance(claude_data, dict) or not isinstance(claude_data.setdefault("hooks", {}), dict):
        raise ValueError("Claude settings and hooks must be JSON objects")
    claude_groups = claude_data["hooks"].setdefault("PreCompact", [])
    if not isinstance(claude_groups, list):
        raise ValueError("Claude PreCompact hooks must be an array")
    bridge = home / ".codex/hooks/gitamesh-context-precompact.py"
    claude_bridge = home / ".claude/hooks/context-checkpoint-gitamesh-precompact.py"
    previous_claude_bridge = home / ".claude/hooks/gitamesh-context-precompact.py"
    claude_command = f"python3 {shlex.quote(str(claude_bridge))} --agent claude-code"
    for group in claude_groups:
        for handler in group.get("hooks", []):
            previous = handler.get("command", "")
            try:
                parts = shlex.split(previous)
            except ValueError:
                continue
            if parts in ([str(binary), "hook", "PreCompact", "--quiet"],
                         ["python3", str(previous_claude_bridge), "--agent", "claude-code"]):
                handler["command"] = claude_command
    if not any(h.get("command") == claude_command for g in claude_groups for h in g.get("hooks", [])):
        claude_groups.append({"hooks": [{"type": "command", "command": claude_command, "timeout": 60}]})
    for event, timeout in (("PreCompact", 60), ("SessionStart", 20)):
        command = (f"python3 {shlex.quote(str(bridge))}" if event == "PreCompact" else
                   f"{shlex.quote(str(binary))} hook {event} --agent codex --quiet")
        groups = hooks.setdefault(event, [])
        if not isinstance(groups, list):
            raise ValueError(f"Codex {event} hooks must be an array")
        if event == "PreCompact":
            old_command = f"{shlex.quote(str(binary))} hook PreCompact --agent codex --quiet"
            for group in groups:
                for handler in group.get("hooks", []):
                    if handler.get("command") == old_command:
                        handler["command"] = command
        if not any(h.get("command") == command for g in groups for h in g.get("hooks", [])):
            groups.append({"hooks": [{"type": "command", "command": command, "timeout": timeout}]})
    codex_content = json.dumps(hooks_data, indent=2, ensure_ascii=False) + "\n"
    plugin_content = (Path(__file__).parent / "context-precompact-opencode.js").read_text(encoding="utf-8")
    bridge_content = (Path(__file__).parent / "context-precompact-codex.py").read_text(encoding="utf-8")
    plugin_path = home / ".config/opencode/plugin/gitamesh-context-precompact.js"
    print(f"Codex checkpoint guard: {'updated' if save(bridge, bridge_content) else 'unchanged'}")
    print(f"Claude checkpoint guard: {'updated' if save(claude_bridge, bridge_content) else 'unchanged'}")
    print(f"Codex hooks: {'updated' if save(hooks_path, codex_content) else 'unchanged'}")
    print(f"Claude hooks: {'updated' if save(claude_path, json.dumps(claude_data, indent=2, ensure_ascii=False) + chr(10)) else 'unchanged'}")
    print(f"OpenCode plugin: {'updated' if save(plugin_path, plugin_content) else 'unchanged'}")


if __name__ == "__main__":
    main()
