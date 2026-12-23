// The desktop window of our fork: Paseo's own Electron app, unpackaged, beside an installed Paseo.
// Unpackaged, it never updates itself nor registers `paseo://` links. What it cannot be told by its
// environment is set here, before it loads. `../start.mjs` gives the environment.
const { existsSync, mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, net, protocol } = require("electron");

const userData = process.env.PASEO_ELECTRON_USER_DATA_DIR;
if (!userData || !process.env.PASEO_HOME) {
  console.error("Start it with scripts/alpa/start.mjs, which says where its data is.");
  app.exit(1);
} else {
  // Before anything else: the lock and the logs are in this folder.
  mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
  const quits = process.argv.includes("--quit");
  if (app.requestSingleInstanceLock({ quits }) && !quits) start();
  else app.exit(0);
}

function start() {
  // Its own name for Windows: its notifications show it, and the taskbar does not group it with an
  // installed Paseo.
  app.setAppUserModelId(process.env.ALPA_APP_ID ?? "Paseo.Fork");
  // Paseo opens one more window at each launch. Ours shows the one there is.
  app.on("second-instance", (_event, _args, _folder, asked) => {
    if (asked?.quits) return app.quit();
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  if (process.env.ALPA_WINDOW === "hidden") app.on("browser-window-created", keepOutOfTheWay);
  writeFirstSettings();
  // An unpackaged Paseo downloads React DevTools from Google unless this folder is there.
  mkdirSync(path.join(userData, "extensions", "fmkadmapgofadopljbjfkapdkoienihi"), {
    recursive: true,
  });

  const desktop = path.join(__dirname, "../../../packages/desktop/dist");
  serveOurBuild(desktop);
  require(path.join(desktop, "main.js"));
}

/** Agents outlive the window, even when it is the app that restarted the daemon. */
function writeFirstSettings() {
  const file = path.join(userData, "desktop-settings.json");
  if (existsSync(file)) return;
  const document = {
    version: 1,
    settings: {
      updates: { mode: "off" },
      daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
    },
    migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: true },
  };
  writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
}

/**
 * Paseo reads its pages from `packages/app/dist`, which `build:daemon-web-ui` fills with the build for
 * browsers, where the browser pane does not exist. Ours are kept apart.
 */
function serveOurBuild(desktop) {
  const { APP_SCHEME, createAppProtocolHandler } = require(path.join(desktop, "app-scheme.js"));
  const ours = createAppProtocolHandler({
    appDistDir: path.join(desktop, "renderer"),
    fetchFile: (url) => net.fetch(url),
  });
  const handle = protocol.handle.bind(protocol);
  protocol.handle = (scheme, handler) => handle(scheme, scheme === APP_SCHEME ? ours : handler);
}

/** For trials: a window that is drawn, but off the screen, and never takes the focus. */
function keepOutOfTheWay(_event, window) {
  window.setSkipTaskbar(true);
  window.setFocusable(false);
  window.setPosition(-20_000, -20_000);
  window.show = () => window.showInactive();
  window.focus = () => {};
}
