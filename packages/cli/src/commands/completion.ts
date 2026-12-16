import { Command } from "commander";

import type { CliDeps } from "../context.js";
import { CliError } from "../output.js";

export interface IntrospectedCommand {
  name: string;
  description: string;
  options: string[];
  subcommands: IntrospectedCommand[];
}

function extractOptions(cmd: Command): string[] {
  const flags = new Set<string>(["--help"]);
  for (const opt of cmd.options) {
    if (opt.long) flags.add(opt.long);
    if (opt.short) flags.add(opt.short);
  }
  return [...flags].sort();
}

export function introspectProgram(root: Command): IntrospectedCommand {
  const walk = (cmd: Command): IntrospectedCommand => ({
    name: cmd.name(),
    description: cmd.description() || "",
    options: extractOptions(cmd),
    subcommands: cmd.commands
      .filter((sub) => sub.name() !== "help")
      .map((sub) => walk(sub))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
  return walk(root);
}

function renderBashCompletion(tree: IntrospectedCommand): string {
  const topCommands = tree.subcommands.map((c) => c.name).join(" ");
  const subcommandCases = tree.subcommands
    .map((c) => {
      const words = [
        ...c.subcommands.map((s) => s.name),
        ...c.options,
      ].join(" ");
      return `    ${c.name})\n      if [[ \${COMP_CWORD} -eq 2 ]]; then\n        COMPREPLY=( $(compgen -W "${words}" -- "\${cur}") )\n        return 0\n      fi\n      ;;`;
    })
    .join("\n");

  const nestedFlagCases = tree.subcommands
    .flatMap((c) =>
      c.subcommands.map(
        (sub) =>
          `    "${c.name}:${sub.name}")\n      COMPREPLY=( $(compgen -W "${sub.options.join(" ")}" -- "\${cur}") )\n      return 0\n      ;;`,
      ),
    )
    .join("\n");

  return `# bash completion for gitamesh (auto-generated from Commander tree)
_gitamesh_completions() {
  local cur prev cmd subcmd
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  cmd="\${COMP_WORDS[1]:-}"
  subcmd="\${COMP_WORDS[2]:-}"

  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "${topCommands} ${tree.options.join(" ")}" -- "\${cur}") )
    return 0
  fi

  case "\${cmd}:\${subcmd}" in
${nestedFlagCases}
  esac

  case "\${cmd}" in
${subcommandCases}
  esac
}
complete -F _gitamesh_completions gitamesh
`;
}

function escapeSingleQuotes(s: string): string {
  return s.replace(/'/g, "'\\''").replace(/:/g, "\\:");
}

function renderZshCompletion(tree: IntrospectedCommand): string {
  const topItems = tree.subcommands
    .map((c) => `'${c.name}:${escapeSingleQuotes(c.description)}'`)
    .join("\n    ");
  const subBranches = tree.subcommands
    .filter((c) => c.subcommands.length > 0)
    .map((c) => {
      const items = c.subcommands
        .map((s) => `'${s.name}:${escapeSingleQuotes(s.description)}'`)
        .join(" ");
      return `    ${c.name})\n      local -a subcmds=(${items})\n      _describe '${c.name} subcommand' subcmds\n      ;;`;
    })
    .join("\n");

  return `#compdef gitamesh
# zsh completion for gitamesh (auto-generated from Commander tree)
_gitamesh() {
  local -a commands=(
    ${topItems}
  )

  if (( CURRENT == 2 )); then
    _describe 'gitamesh command' commands
    return
  fi

  case "\${words[2]}" in
${subBranches}
  esac
}
compdef _gitamesh gitamesh
`;
}

function renderFishCompletion(tree: IntrospectedCommand): string {
  const lines: string[] = [
    "# fish completion for gitamesh (auto-generated from Commander tree)",
    "complete -c gitamesh -f",
  ];
  for (const c of tree.subcommands) {
    const desc = c.description.replace(/"/g, '\\"');
    lines.push(
      `complete -c gitamesh -n "__fish_use_subcommand" -a "${c.name}" -d "${desc}"`,
    );
    for (const sub of c.subcommands) {
      const subDesc = sub.description.replace(/"/g, '\\"');
      lines.push(
        `complete -c gitamesh -n "__fish_seen_subcommand_from ${c.name}" -a "${sub.name}" -d "${subDesc}"`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export function registerCompletionCommand(program: Command, deps: CliDeps): void {
  program
    .command("completion <shell>")
    .description("Generate dynamic shell completion script for bash, zsh, or fish")
    .action((shell: string) => {
      const normalized = shell.trim().toLowerCase();
      const tree = introspectProgram(program);
      if (normalized === "bash") {
        deps.sink.log(renderBashCompletion(tree));
        return;
      }
      if (normalized === "zsh") {
        deps.sink.log(renderZshCompletion(tree));
        return;
      }
      if (normalized === "fish") {
        deps.sink.log(renderFishCompletion(tree));
        return;
      }
      throw new CliError(
        `Unsupported shell "${shell}". Expected one of: bash, zsh, fish`,
      );
    });
}
