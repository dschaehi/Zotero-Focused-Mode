var Toggles;

function log(msg) {
  Zotero.debug("Focused Mode: " + msg);
}

function install() {
  log("Installed");
}

async function startup({ id, version, rootURI }) {
  log("Starting");

  Zotero.PreferencePanes.register({
    pluginID: 'zotero-focused-mode@jaeheelee.de',
    src: rootURI + 'preferences.xhtml',
    scripts: [rootURI + 'preferences.js']
  });

  const url = rootURI + 'toggle.js';
  if (Zotero.platformMajorVersion >= 153) {
    Services.scriptloader.loadSubScriptWithOptions(url, { target: globalThis, allowUnsafeURL: true });
  } else {
    Services.scriptloader.loadSubScript(url);
  }
  Toggles.init({ id, version, rootURI });
  Toggles.addToAllWindows();
  await Toggles.main();
}

function onMainWindowLoad({ window }) {
  Toggles.addToWindow(window);
}

function onMainWindowUnload({ window }) {
  Toggles.removeFromWindow(window);
}

function shutdown() {
  log("Shutting down");
  Toggles.removeFromAllWindows();
  Toggles = undefined;
}

function uninstall() {
  log("Uninstalled");
}
