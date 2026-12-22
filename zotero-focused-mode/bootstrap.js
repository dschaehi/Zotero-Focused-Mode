var FocusedWindow, ReaderBindings;
var controllers = new Map();
var readers, stylesheet, tabObserver, windowObserver;
var prefObservers = [];
var hideAnnotation = 'extensions.focusedMode.hideAnnotationBar';
var disableHover = 'extensions.focusedMode.disableHoverReveal';

function install() {}
function uninstall() {}

async function startup({ id, rootURI }) {
  for (const file of ['focusedMode.js', 'reader.js']) {
    const url = rootURI + file;
    if (Zotero.platformMajorVersion >= 153) {
      Services.scriptloader.loadSubScriptWithOptions(url, { target: globalThis, allowUnsafeURL: true });
    } else {
      Services.scriptloader.loadSubScript(url);
    }
  }
  stylesheet = await Zotero.File.getResourceAsync(rootURI + 'focusedMode.css');
  readers = new ReaderBindings();
  Zotero.Reader.registerEventListener('renderToolbar', readers.onToolbar, id);
  tabObserver = Zotero.Notifier.registerObserver(readers, ['tab'], id);
  for (const name of [hideAnnotation, disableHover]) {
    prefObservers.push(Zotero.Prefs.registerObserver(name, () => {
      for (const controller of controllers.values()) {
        try {
          controller.refreshPreferences();
        } catch (error) {
          Zotero.logError(error);
        }
      }
    }, true));
  }

  for (const window of Zotero.getMainWindows()) {
    if (window.ZoteroPane) onMainWindowLoad({ window });
  }
  if (parseInt(Zotero.version, 10) < 11) {
    // Older standalone readers bypass the main window hooks.
    windowObserver = {
      onOpenWindow(win) {
        const window = win.docShell.domWindow;
        window.addEventListener('load', () => {
          if (windowObserver && window.location.href.endsWith('/reader.xhtml')) {
            onMainWindowLoad({ window });
          }
        }, { once: true });
      }
    };
    Services.wm.addListener(windowObserver);
    const windows = Services.wm.getEnumerator(null);
    while (windows.hasMoreElements()) {
      const window = windows.getNext();
      if (window.location.href.endsWith('/reader.xhtml')) onMainWindowLoad({ window });
    }
  }
  await Zotero.PreferencePanes.register({ pluginID: id, src: rootURI + 'preferences.xhtml' });
}

function onMainWindowLoad({ window }) {
  if (!readers || controllers.has(window)) return;
  const controller = new FocusedWindow(window);
  controllers.set(window, controller);
  try {
    controller.attach();
    readers.sync();
  } catch (error) {
    Zotero.logError(error);
    onMainWindowUnload({ window });
  }
}

function onMainWindowUnload({ window }) {
  const controller = controllers.get(window);
  if (!controller) return;
  controllers.delete(window);
  try {
    controller.destroy();
  } catch (error) {
    Zotero.logError(error);
  }
  readers.detachWindow(controller);
}

function shutdown() {
  if (!readers) return;
  if (windowObserver) Services.wm.removeListener(windowObserver);
  windowObserver = null;
  Zotero.Reader.unregisterEventListener('renderToolbar', readers.onToolbar);
  Zotero.Notifier.unregisterObserver(tabObserver);
  for (const id of prefObservers) Zotero.Prefs.unregisterObserver(id);
  prefObservers = [];
  for (const window of controllers.keys()) onMainWindowUnload({ window });
  readers = null;
}
