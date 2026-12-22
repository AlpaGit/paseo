import { existsSync } from "node:fs";
import path from "node:path";

const windows = process.platform === "win32";

/** What a process needs of this computer, and nothing that names an account or a token. */
const INHERITED = [
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "ProgramFiles",
  "ProgramData",
  "USERNAME",
  "USER",
  "LANG",
  "TERM",
];

function hasCommand(folder, name) {
  const files = windows ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];
  return files.some((file) => existsSync(path.join(folder, file)));
}

/**
 * The environment of a trial daemon: a home of its own, and only the commands it is given.
 *
 * A home of its own does not hide a login: agy and gh read the system's credential store, which has
 * one per session of the computer. So the user's PATH is not passed on, and agy is told to keep its
 * login in a file as well. `real` names the installed CLIs the trial does need.
 */
export function isolatedEnv({ home, bin = [], real = [], from = process.env }) {
  const lookup = new Map(Object.entries(from).map(([name, value]) => [name.toLowerCase(), value]));
  const folders = (lookup.get("path") ?? "").split(path.delimiter).filter(Boolean);
  const installed = ["git", ...real].flatMap((name) => {
    const folder = folders.find((candidate) => hasCommand(candidate, name));
    if (!folder && name !== "git") throw new Error(`${name} is not installed`);
    return folder ? [folder] : [];
  });
  const system = windows
    ? ["System32", "", "System32/WindowsPowerShell/v1.0", "System32/OpenSSH"].map((folder) =>
        path.join(lookup.get("systemroot") ?? "C:/Windows", folder),
      )
    : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const search = [...bin, path.dirname(process.execPath), ...installed, ...system];
  const leak = search.slice(bin.length).find((folder) => hasCommand(folder, "agy"));
  if (leak && !bin.some((folder) => hasCommand(folder, "agy")))
    throw new Error(`The real agy is in ${leak}: give this trial a fake one`);
  return {
    ...Object.fromEntries(
      INHERITED.flatMap((name) => {
        const value = lookup.get(name.toLowerCase());
        return value === undefined ? [] : [[name, value]];
      }),
    ),
    PATH: search.join(path.delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    // Discord's real bridge answers on a fixed port of this computer: nothing listens on this one.
    DISCORD_MCP_PORT: "9",
    PASEO_CORS_ORIGINS: "*",
  };
}
