function requestEmulatedFullscreen(root) {
  const prefs = Services.prefs;
  const native = 'full-screen-api.macos-native-full-screen';
  const fade = 'full-screen-api.transition-duration.enter';
  if (!root.requestFullscreen || !root.ownerDocument.fullscreenEnabled ||
      [native, fade].some(key => !prefs.getPrefType(key) ||
        prefs.prefIsLocked(key) || prefs.prefHasUserValue(key))) {
    return null;
  }

  // Gecko must select the transition synchronously so other windows keep their defaults.
  const defaults = prefs.getDefaultBranch('');
  const originalNative = defaults.getBoolPref(native);
  const originalFade = defaults.getStringPref(fade);
  try {
    defaults.setStringPref(fade, '0 0');
    defaults.setBoolPref(native, false);
    return root.requestFullscreen();
  } finally {
    defaults.setBoolPref(native, originalNative);
    defaults.setStringPref(fade, originalFade);
  }
}

function installStyle(doc) {
  const style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'style');
  style.id = 'zotero-focused-mode-style';
  style.textContent = stylesheet;
  (doc.head || doc.documentElement).appendChild(style);
  return style;
}

function restoreAttribute(node, name, value) {
  if (value === null) node.removeAttribute(name);
  else node.setAttribute(name, value);
}

function collapsePane(win) {
  const pane = win.ZoteroContextPane;
  if (typeof pane?.collapsed === 'boolean') {
    const collapsed = pane.collapsed;
    pane.collapsed = true;
    return () => { pane.collapsed = collapsed; };
  }
  const splitter = win.document.getElementById('zotero-context-splitter');
  if (!splitter) return;
  const state = splitter.getAttribute('state');
  splitter.setAttribute('state', 'collapsed');
  return () => restoreAttribute(splitter, 'state', state);
}

FocusedWindow = class {
  constructor(window) {
    this.win = window;
    this.doc = window.document;
    this.root = this.doc.documentElement;
  }

  attach() {
    const doc = this.doc;
    this.style = installStyle(doc);
    doc.addEventListener('keydown', this.onKey, true);
    this.win.addEventListener('unload', this.onUnload, { once: true });
    const link = 'link[href="toggles.ftl"]';
    if (!doc.querySelector(link)) {
      this.win.MozXULElement.insertFTLIfNeeded('toggles.ftl');
      this.locale = doc.querySelector(link);
    }

    const view = doc.getElementById('menu_viewPopup') ||
      doc.querySelector('#view-menu > menupopup') ||
      (this.win.location.href.endsWith('/reader.xhtml') && doc.querySelectorAll('menupopup')[2]);
    if (view) {
      this.menu = this.menuItem('toggle-focused-combined', this.toggle);
      view.appendChild(this.menu);
    }
  }

  menuItem(label, command) {
    const item = this.doc.createXULElement('menuitem');
    item.setAttribute('data-l10n-id', label);
    item.addEventListener('command', command);
    return item;
  }

  onUnload = () => onMainWindowUnload({ window: this.win });

  onKey = event => {
    const matches = Zotero.isMac
      ? event.ctrlKey && event.metaKey && event.key.toLowerCase() === 'f'
      : event.key === 'F11';
    if (!matches) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) this.toggle();
  };

  toggle = () => {
    if (this.session) this.exit();
    else this.enter();
  };

  onPopup = ({ target }) => {
    if (target.id !== 'zotero-itemmenu' &&
        !(target.localName === 'menupopup' &&
          target.parentNode?.matches?.('browser.reader + popupset'))) return;
    target.append(this.separator, this.exitItem);
  };

  enter() {
    this.finishRestore?.();
    const attributes = {
      drawintitlebar: 'true',
      tabsintitlebar: 'true',
      chromemargin: Zotero.isMac ? '0,-1,-1,-1' : '0,2,2,2'
    };
    this.session = {
      attributes: Object.keys(attributes).map(name => [name, this.root.getAttribute(name)]),
      ownsFullscreen: !this.win.fullScreen,
      revealed: false
    };
    try {
      for (const [name, value] of Object.entries(attributes)) this.root.setAttribute(name, value);
      this.separator = this.doc.createXULElement('menuseparator');
      this.exitItem = this.menuItem('toggle-focused-right-click', () => this.exit());
      this.doc.addEventListener('popupshowing', this.onPopup, true);
      this.refreshPreferences();
      if (this.session.ownsFullscreen) this.enterFullscreen();
    } catch (error) {
      Zotero.logError(error);
      this.exit();
    }
  }

  enterFullscreen() {
    const session = this.session;
    if (Zotero.isMac && Zotero.Prefs.get('extensions.focusedMode.emulateFullscreen', true)) {
      const request = requestEmulatedFullscreen(this.root);
      if (request) {
        this.doc.addEventListener('fullscreenchange', this.onFullscreenChange);
        request.catch(error => {
          if (this.session !== session) return;
          this.exit();
          Zotero.logError(error);
        });
        return;
      }
    }
    this.win.fullScreen = true;
  }

  onFullscreenChange = () => {
    // Escape can end DOM fullscreen without invoking the plugin's shortcut.
    if (!this.doc.fullscreenElement && !this.win.fullScreen) this.exit();
  };

  get hideReader() {
    return !!this.session?.hideAnnotation && !this.session.revealed;
  }

  refreshPreferences() {
    const session = this.session;
    if (!session) return;
    session.hideAnnotation = Zotero.Prefs.get(hideAnnotation, true) ?? true;
    if (session.hideAnnotation) {
      session.restorePane ??= collapsePane(this.win);
    } else {
      session.restorePane?.();
      session.restorePane = null;
    }
    this.stopHover();
    if (Zotero.Prefs.get(disableHover, true)) {
      session.revealed = false;
    } else {
      this.doc.addEventListener('mousemove', this.onMove, true);
      this.doc.addEventListener('mouseleave', this.cancelHover);
    }
    this.render();
  }

  render() {
    if (this.session && !this.session.revealed) {
      this.root.setAttribute('data-zotero-focused-mode', 'window');
    } else {
      this.root.removeAttribute('data-zotero-focused-mode');
    }
    readers.refresh(this);
  }

  onMove = ({ clientY }) => {
    if (clientY >= 1 && clientY <= 50) return;
    const reveal = clientY < 1;
    const session = this.session;
    if (reveal === session.revealed) return this.cancelHover();
    if (this.hoverTimer) return;
    this.hoverTimer = this.win.setTimeout(() => {
      this.hoverTimer = null;
      if (this.session !== session) return;
      session.revealed = reveal;
      this.render();
    }, reveal ? 50 : 150);
  };

  cancelHover = () => {
    this.win.clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
  };

  stopHover() {
    this.cancelHover();
    this.doc.removeEventListener('mousemove', this.onMove, true);
    this.doc.removeEventListener('mouseleave', this.cancelHover);
  }

  exit() {
    const session = this.session;
    if (!session) return;
    this.session = null;
    this.stopHover();
    this.doc.removeEventListener('popupshowing', this.onPopup, true);
    this.doc.removeEventListener('fullscreenchange', this.onFullscreenChange);
    this.separator?.remove();
    this.exitItem?.remove();
    this.render();
    try {
      session.restorePane?.();
    } catch (error) {
      Zotero.logError(error);
    } finally {
      this.restoreChrome(session);
    }
  }

  restoreChrome({ attributes, ownsFullscreen }) {
    const win = this.win;
    let frame, timeout;
    const afterExit = () => {
      if (!win.fullScreen) frame = win.requestAnimationFrame(finish);
    };
    // Native fullscreen can reset title-bar attributes during its exit transition.
    const finish = () => {
      if (this.finishRestore !== finish) return;
      this.finishRestore = null;
      win.removeEventListener('fullscreen', afterExit);
      win.cancelAnimationFrame(frame);
      win.clearTimeout(timeout);
      for (const [name, value] of attributes) restoreAttribute(this.root, name, value);
    };
    this.finishRestore = finish;
    if (ownsFullscreen && win.fullScreen) {
      win.addEventListener('fullscreen', afterExit);
      timeout = win.setTimeout(finish, 1500);
      win.fullScreen = false;
    } else {
      frame = win.requestAnimationFrame(finish);
    }
  }

  destroy() {
    try {
      this.exit();
    } finally {
      this.finishRestore?.();
      this.doc.removeEventListener('keydown', this.onKey, true);
      this.win.removeEventListener('unload', this.onUnload);
      this.menu?.remove();
      this.locale?.remove();
      this.style?.remove();
    }
  }
};
