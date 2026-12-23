import type { MissingPart, ProjectEntry } from "../../shared/import/contracts.js";
import { translate, type Shell, type Variables } from "./command.js";
import { parseToml, type TomlTable, type TomlValue } from "./toml.js";

export interface ProjectFile {
  /** What `paseo.json` would hold; null when nothing of the project's can be told there. */
  text: string | null;
  entries: ProjectEntry[];
  /** What Paseo has no way to say. */
  missing: MissingPart[];
}

interface Script {
  name: string;
  run: string;
  isService: boolean;
  health: string | null;
}

function table(value: TomlValue | undefined): TomlTable {
  return value instanceof Map ? value : new Map();
}

function text(value: TomlValue | undefined): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** By name, as a1pa lists them; it leaves out one with nothing to run, and so do we. */
function readScripts(file: TomlTable): Script[] {
  return [...table(file.get("scripts"))]
    .flatMap(([name, value]) => {
      const declared = table(value);
      const run = text(declared.get("run"));
      if (!run || !name.trim()) return [];
      return {
        name,
        run,
        isService: declared.get("service") === true,
        health: text(declared.get("health")),
      };
    })
    .sort((left, right) => (left.name < right.name ? -1 : 1));
}

/** How a1pa names a service in a variable, and how Paseo does. */
function serviceVariables(services: readonly Script[]): Variables {
  const variables = new Map([
    ["A1PA_PORT", "PASEO_PORT"],
    ["A1PA_URL", "PASEO_URL"],
  ]);
  for (const { name } of services) {
    const theirs = name.toUpperCase().replace(/[^A-Z0-9]/gu, "_");
    const ours = name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/gu, "_")
      .replace(/^_+|_+$/gu, "");
    variables.set(`A1PA_SERVICE_${theirs}_URL`, `PASEO_SERVICE_${ours}_URL`);
  }
  return variables;
}

/** Only a setup and a teardown always have it: Paseo gives it to a script in a worktree alone. */
const LIFECYCLE_VARIABLES: Variables = new Map([["A1PA_SOURCE", "PASEO_SOURCE_CHECKOUT_PATH"]]);

/** a1pa's `.a1pa/worktree.toml` as a `paseo.json`. Throws when the file does not read. */
export function convertProjectFile(source: string, platform: NodeJS.Platform): ProjectFile {
  const file = parseToml(source);
  const isWindows = platform === "win32";
  const entries: ProjectEntry[] = [];
  const missing: MissingPart[] = [];
  const add = (entry: ProjectEntry, shell: Shell, variables: Variables): string | null => {
    const command = translate(entry.command, isWindows ? shell : "bash", variables);
    if (command === null) missing.push({ kind: "command", detail: entry.name ?? entry.command });
    else entries.push({ ...entry, command });
    return command;
  };

  const worktree: Record<string, string[]> = {};
  for (const kind of ["setup", "teardown"] as const) {
    const steps = file.get(kind);
    if (!Array.isArray(steps)) continue;
    const commands = steps
      .flatMap((step) => text(step) ?? [])
      .flatMap(
        (command) => add({ kind, name: null, command }, "powershell", LIFECYCLE_VARIABLES) ?? [],
      );
    if (commands.length > 0) worktree[kind] = commands;
  }

  const scripts: Record<string, { type?: "service"; command: string }> = {};
  const declared = readScripts(file);
  const variables = serviceVariables(declared.filter(({ isService }) => isService));
  for (const { name, run, isService, health } of declared) {
    const kind = isService ? "service" : "script";
    // Paseo tells only services the addresses.
    const command = add({ kind, name, command: run }, "cmd", isService ? variables : new Map());
    if (command === null) continue;
    scripts[name] = isService ? { type: "service", command } : { command };
    if (health) missing.push({ kind: "health", detail: `${name}: ${health}` });
  }

  for (const [key, value] of file) {
    if (["setup", "teardown", "scripts"].includes(key)) continue;
    const isPreview = key === "previewUrl" || key === "preview_url";
    missing.push({
      kind: isPreview ? "preview" : "setting",
      detail: isPreview ? String(value) : key,
    });
  }
  const config = {
    ...(Object.keys(worktree).length > 0 ? { worktree } : {}),
    ...(Object.keys(scripts).length > 0 ? { scripts } : {}),
  };
  return {
    text: entries.length > 0 ? `${JSON.stringify(config, null, 2)}\n` : null,
    entries,
    missing,
  };
}
