/** The daemon's side is packages/server/src/server/plugins/builtin/alpa-access.ts. */
const HOST = Symbol.for("paseo.fork.alpa.access");

export function setFullByDefault(on: boolean): void {
  const host = (globalThis as Record<symbol, unknown>)[HOST] as
    | { setFullByDefault(on: boolean): void }
    | undefined;
  host?.setFullByDefault(on);
}
