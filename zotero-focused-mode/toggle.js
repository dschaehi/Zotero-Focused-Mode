Toggles = {
  id: null,
  version: null,
  rootURI: null,
  initialized: false,

  // Track UI states
  states: {
    tabBar: true,
    annotationBar: true,
    fullscreen: false,  // Add tracking for fullscreen state
    fullscreenEnteredByFocusedMode: false,
    focused: false  // Add tracking for focused mode state
  },

  // The native title-bar attributes belong to the owning Zotero window. Keep
  // their exact pre-focused-mode values until native fullscreen has settled.
  titlebarAttributeSessions: new WeakMap(),
  TITLEBAR_ATTRIBUTES: ['drawintitlebar', 'tabsintitlebar', 'chromemargin'],

  // Constants
  SHORTCUTS: {
    FOCUSED_MODE: {  // Single shortcut for focused mode
      mac: "f",     // Ctrl+Cmd+F on Mac
      other: "F11"  // F11 on Windows/Linux
    }
  },

  // Preference keys
  PREFS: {
    HIDE_ANNOTATION_BAR: 'extensions.focusedMode.hideAnnotationBar',
    DISABLE_HOVER_REVEAL: 'extensions.focusedMode.disableHoverReveal'
  },

  // Track added elements for cleanup
  addedElementIDs: [],
  registeredShortcuts: [],

  init({ id, version, rootURI }) {
    if (this.initialized) return;
    this.id = id;
    this.version = version;
    this.rootURI = rootURI;
    this.initialized = true;

    this.windows = new Map();
    this.onReader = ({ reader }) => this.syncReader(reader);
    Zotero.Reader.registerEventListener('renderToolbar', this.onReader, id);
    this.tabObserverID = Zotero.Notifier.registerObserver({
      notify: (event, type, ids) => {
        if (event === 'close') {
          for (const controller of this.windows.values()) {
            controller.pruneReaderListeners();
          }
        } else if (event === 'select' || event === 'load') {
          for (const tabID of ids) this.syncReader(Zotero.Reader.getByTabID(tabID));
        }
      }
    }, ['tab'], id);
  },

  syncReader(reader) {
    if (!reader?._iframeWindow) return;
    const controller = this.windows.get(reader._window);
    if (!controller) return;
    for (const other of this.windows.values()) {
      if (other !== controller) other.pruneReaderListeners(reader);
    }
    controller.bindReader(reader);
    controller.toggleAnnotation(!controller.states.annotationBar, [reader]);
  },

  log(msg) {
    Zotero.debug("Focused Mode: " + msg);
  },

  /**
   * Get platform information (Mac vs other)
   * @returns {boolean} True if Mac, false otherwise
   */
  getPlatform() {
    try {
      return Components.classes["@mozilla.org/xre/app-info;1"]
             .getService(Components.interfaces.nsIXULRuntime)
             .OS === "Darwin";
    } catch (e) {
      try {
        return Services.appinfo.OS === "Darwin";
      } catch (e2) {
        this.log("Platform detection failed, assuming Mac");
        return true;
      }
    }
  },

  /**
   * Add keyboard shortcut listener with simplified logic
   * @param {Document} doc - Document to attach listener to
   * @param {string|Object} key - Key to listen for, or object with platform-specific keys
   * @param {Function} callback - Function to call when shortcut triggered
   * @param {Object} options - Additional options
   */
  toggleListener(doc, key, callback, options = {}) {
    let resolvedKey = key;
    if (typeof key === 'object') {
      resolvedKey = this.getPlatform() ? key.mac : key.other;
    }

    this.registeredShortcuts = this.registeredShortcuts || [];
    if (this.registeredShortcuts.some(shortcut => shortcut.doc === doc && shortcut.key === resolvedKey)) {
      return;
    }

    // Create a named function for the event handler so we can track it
    const keydownHandler = (event) => {
      // Get platform information
      const isMac = this.getPlatform();

      // Handle platform-specific keys
      let targetKey = key;
      if (typeof key === 'object') {
        targetKey = isMac ? key.mac : key.other;
      }


      // For Cmd+Ctrl+F on Mac
      if (isMac && targetKey === 'f' && options.requireCtrlCmd &&
          event.ctrlKey && event.metaKey && event.key.toLowerCase() === 'f') {
        this.log("✓ Mac Ctrl+Cmd+F shortcut matched");
        callback();
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // For F11 on Windows/Linux
      if (!isMac && targetKey === 'F11' && options.f11Special &&
          event.key === 'F11') {
        this.log("✓ F11 shortcut matched on Windows/Linux");
        callback();
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // For standard Ctrl+key shortcuts
      const keyMatch = event.key.toLowerCase() === targetKey.toLowerCase();
      if (keyMatch && event.ctrlKey &&
          ((isMac && options.requireCtrlCmd && event.metaKey) || // Mac with Cmd
           (!isMac && options.requireCtrlCmd) ||                // Windows/Linux with Ctrl
           (!options.requireCtrlCmd))) {                        // Plain Ctrl shortcut
        this.log(`✓ ${isMac ? 'Mac' : 'Windows/Linux'} shortcut matched for key: ${targetKey}`);
        callback();
        event.preventDefault();
        event.stopPropagation();
      }
    };

    // Add the event listener at document level
    doc.addEventListener('keydown', keydownHandler, true);

    // Store reference to the handler for cleanup
    this.registeredShortcuts.push({
      doc,
      handler: keydownHandler,
      key: resolvedKey
    });
  },

  bindReader(reader) {
    const doc = reader._iframeWindow?.document;
    if (!doc || !this.shortcutCallback) return;
    this.toggleListener(doc, this.SHORTCUTS.FOCUSED_MODE, this.shortcutCallback,
      { requireCtrlCmd: true, f11Special: true });
    const shortcut = this.registeredShortcuts.find(entry => entry.doc === doc);
    shortcut.reader = reader;
  },

  pruneReaderListeners(moved) {
    this.registeredShortcuts = this.registeredShortcuts.filter(({ reader, doc, handler }) => {
      if (!reader || (reader !== moved && reader._window === this.window &&
          Zotero.Reader._readers.includes(reader))) return true;
      doc.removeEventListener('keydown', handler, true);
      return false;
    });
  },

  /**
   * Create menu item with associated command and shortcut
   */
  createMenuItem(doc, { id, l10nId, shortcutKey, callback, requireCtrlCmd = false, f11Special = false }) {
    const menuItem = doc.createXULElement('menuitem');
    menuItem.id = id;
    menuItem.setAttribute('data-l10n-id', l10nId);

    menuItem.addEventListener('command', callback);
    this.storeAddedElement(menuItem);

    // Add keyboard shortcut - always register it
    if (shortcutKey) {
      this.toggleListener(doc, shortcutKey, callback, {
        requireCtrlCmd,
        f11Special
      });
      this.shortcutCallback = callback;
      for (const reader of Zotero.Reader._readers) {
        if (reader._window === this.window) this.bindReader(reader);
      }
    }

    return menuItem;
  },

  createMenuSeparator(doc, { id }) {
    const separator = doc.createXULElement('menuseparator');
    separator.id = id;
    this.storeAddedElement(separator);
    return separator;
  },

  rightClickMenuItems: new Map(),
  getRightClickMenuItems(doc) {
    const saved = this.rightClickMenuItems.get(doc);
    if (saved) return saved;

    const focusedModeCombinedCallback = () => {
      this.toggleFocusedModeCombined(doc);
      this.log("Focused mode toggle triggered via right-click menu");
    };

    const items = {
      mainItem: this.createMenuItem(doc, {
        id: 'toggle-focused-right-click-main',
        l10nId: 'toggle-focused-right-click',
        callback: focusedModeCombinedCallback,
      }),
      mainSeparator: this.createMenuSeparator(doc, {
        id: 'toggle-focused-right-click-main-sep'
      }),
      readerItem: this.createMenuItem(doc, {
        id: 'toggle-focused-right-click-reader',
        l10nId: 'toggle-focused-right-click',
        callback: focusedModeCombinedCallback,
      }),
      readerSeparator: this.createMenuSeparator(doc, {
        id: 'toggle-focused-right-click-reader-sep'
      }),
    };
    items.mainItem.hidden = !this.states.focused;
    items.mainSeparator.hidden = !this.states.focused;

    this.rightClickMenuItems.set(doc, items);
    return items;
  },

  addMenuItems(doc, manualPopup) {
    try {
      // Find the view popup menu
      const viewPopup = manualPopup
        ? doc.querySelectorAll("menupopup")[2]
        : doc.getElementById('menu_viewPopup');

      if (!viewPopup) {
        this.log("View popup menu not found");
        return;
      }

      // Add focused mode + bars toggle
      const focusedModeCombinedCallback = () => {
        // Always allow focused mode toggle
        this.toggleFocusedModeCombined(doc);

        // Log that it was triggered
        this.log("Focused mode toggle triggered via menu/shortcut");
      };

      const focusedModeCombinedItem = this.createMenuItem(doc, {
        id: 'toggle-focused-combined',
        l10nId: 'toggle-focused-combined',
        shortcutKey: this.SHORTCUTS.FOCUSED_MODE,
        callback: focusedModeCombinedCallback,
        requireCtrlCmd: true,
        f11Special: true
      });
      viewPopup.appendChild(focusedModeCombinedItem);

      // add right-click menu items
      const { mainItem, mainSeparator } = this.getRightClickMenuItems(doc);
      const mainRightClick = doc.getElementById('zotero-itemmenu');
      mainRightClick?.appendChild(mainSeparator);
      mainRightClick?.appendChild(mainItem);
    } catch (e) {
      this.log(`Error adding menu items: ${e.message}`);
    }
  },

  toggleTabBar(doc, hide) {
    try {
      const forceState = hide !== undefined
      const shouldHide = forceState ? hide : this.states.tabBar;

      const titleBar = doc.getElementById("zotero-title-bar");
      if (!titleBar) {
        this.log("Tab bar element not found");
        return;
      }

      if (shouldHide) {
        titleBar.style.display = "none";
      } else {
        titleBar.removeAttribute("style");
      }

      this.states.tabBar = !shouldHide;
    } catch (e) {
      this.log(`Error toggling tab bar: ${e.message}`);
    }
  },

  toggleAnnotation(hide, readers = Zotero.Reader._readers) {
    try {
      this.log('hide annotation bar = ' + Zotero.Prefs.get(this.PREFS.HIDE_ANNOTATION_BAR, true))

      const forceState = hide !== undefined;
      // Use the provided state or toggle based on current state
      const shouldHide = forceState ? hide : this.states.annotationBar;

      readers.forEach(reader => {
        if (reader?._window !== this.window || !reader._iframeWindow) return;

        const doc = reader._iframeWindow.document;
        if (doc.documentElement) {
          doc.documentElement.dataset.hideAnnotationBar = this.hideAnnotationBar;
        }

        // Save scroll position before modifying styles
        const viewerContainer = doc.getElementById('viewerContainer');
        let savedScrollTop = null;
        let savedScrollLeft = null;
        if (viewerContainer) {
          savedScrollTop = viewerContainer.scrollTop;
          savedScrollLeft = viewerContainer.scrollLeft;
        }

        const styleId = 'toggle-bars-reader-style';
        let style = doc.getElementById(styleId);

        if (shouldHide) {
          // Create or update style to hide elements
          if (!style) {
            style = doc.createElement('style');
            style.id = styleId;
            doc.head.appendChild(style);
          }

          style.textContent = `
            [data-hide-annotation-bar="true"] .toolbar      { display: none !important; }
            [data-hide-annotation-bar="true"] .view-popup   { margin-top: -40px !important; }
            [data-hide-annotation-bar="true"] #sidebarContainer { display: none !important; }
            [data-hide-annotation-bar="true"] #split-view,
            [data-hide-annotation-bar="true"] .split-view     { top: 0 !important; left: 0 !important; right: 0 !important; }
            [data-hide-annotation-bar="true"] #viewerContainer { top: 0 !important; }
          `;
        } else if (style) {
          // Remove the style element to restore default appearance
          style.remove();
        }

        // Restore scroll position after modifying styles
        if (viewerContainer && savedScrollTop != null) {
          // Use requestAnimationFrame to ensure the DOM has updated
          reader._iframeWindow.requestAnimationFrame(() => {
            viewerContainer.scrollTop = savedScrollTop;
            if (savedScrollLeft != null) {
              viewerContainer.scrollLeft = savedScrollLeft;
            }
          });
        }
      });

      this.states.annotationBar = !shouldHide;

      this.log(`Annotation UI ${this.states.annotationBar ? 'visible' : 'hidden'}`);
    } catch (e) {
      this.log(`Error toggling annotation UI: ${e.message}`);
    }
  },

  captureTitlebarAttributes(window, root) {
    if (this.titlebarAttributeSessions.has(window)) {
      return;
    }

    const attributes = {};
    for (const name of this.TITLEBAR_ATTRIBUTES) {
      attributes[name] = {
        present: root.hasAttribute(name),
        value: root.getAttribute(name)
      };
    }
    this.titlebarAttributeSessions.set(window, { attributes });
  },

  restoreTitlebarAttributes(window, root) {
    const session = this.titlebarAttributeSessions.get(window);
    if (!session) {
      return;
    }

    for (const name of this.TITLEBAR_ATTRIBUTES) {
      const saved = session.attributes[name];
      if (saved.present) {
        root.setAttribute(name, saved.value);
      } else {
        root.removeAttribute(name);
      }
    }
    this.titlebarAttributeSessions.delete(window);
  },

  restoreTitlebarAttributesAfterFullscreenExit(window, root, waitForFullscreenExit) {
    const restoreAfterFrame = () => {
      window.requestAnimationFrame(() => this.restoreTitlebarAttributes(window, root));
    };

    if (!waitForFullscreenExit || !window.fullScreen) {
      restoreAfterFrame();
      return;
    }

    const onFullscreen = () => {
      if (!window.fullScreen) {
        restoreAfterFrame();
      }
    };
    window.addEventListener('fullscreen', onFullscreen, { once: true });
  },

  toggleFocusedModeCombined(doc) {
    try {
      if (!doc) {
        this.log("Error: No document provided to toggleFocusedModeCombined");
        return;
      }

      // Get the window from document
      const window = doc.defaultView;
      const wasFullscreen = window.fullScreen;

      // Ensure fullscreen CSS is in place
      this.ensureFullscreenCSS(doc);

      // Toggle fullscreen state
      const enteringFullscreen = !this.states.focused;

      // Apply fullscreen class to root element
      if (enteringFullscreen) {
        this.captureTitlebarAttributes(window, doc.documentElement);
        doc.documentElement.classList.add('fullscreen');
        doc.documentElement.setAttribute('drawintitlebar', true);
        doc.documentElement.setAttribute('tabsintitlebar', true);
        doc.documentElement.setAttribute(
          'chromemargin',
          Zotero.isMac ? '0,-1,-1,-1' : '0,2,2,2'
        );
        this.addMouseListener(doc);
        this.addRightClickMenuItem(doc);
      } else {
        doc.documentElement.classList.remove('fullscreen');
        this.removeMouseListener(doc);
        this.removeRightClickMenuItem(doc);
      }


      if (enteringFullscreen) {
        this.states.fullscreenEnteredByFocusedMode = !wasFullscreen;
        if (this.states.fullscreenEnteredByFocusedMode) {
          window.fullScreen = true;
        }
      } else {
        const exitingNativeFullscreen = this.states.fullscreenEnteredByFocusedMode && window.fullScreen;
        this.restoreTitlebarAttributesAfterFullscreenExit(
          window,
          doc.documentElement,
          exitingNativeFullscreen
        );
        if (this.states.fullscreenEnteredByFocusedMode && window.fullScreen) {
          window.fullScreen = false;
        }
        this.states.fullscreenEnteredByFocusedMode = false;
      }

      this.states.fullscreen = window.fullScreen;
      this.states.focused = enteringFullscreen;

      // Toggle UI elements
      this.toggleTabBar(doc, enteringFullscreen);
      this.toggleAnnotation(enteringFullscreen);
      if (enteringFullscreen ? this.hideAnnotationBar : this.savedPane !== undefined) {
        this.toggleContextPane(enteringFullscreen);
      }

      this.log(`Toggled focused mode: ${enteringFullscreen ? 'enabled' : 'disabled'}`);
    } catch (e) {
      this.log(`Error in focused mode combined toggle: ${e.message}`);
    }
  },

  toggleContextPane(hide) {
    try {
      const pane = this.window.ZoteroContextPane;
      if (pane && typeof pane.collapsed === 'boolean') {
        if (hide) this.savedPane = pane.collapsed;
        if (this.savedPane !== undefined) pane.collapsed = hide || this.savedPane;
      } else {
        const splitter = this.window.document.querySelector('#zotero-context-splitter');
        if (!splitter) return;
        if (hide) {
          this.savedPane = splitter.getAttribute('state');
          splitter.setAttribute('state', 'collapsed');
        } else if (this.savedPane) {
          splitter.setAttribute('state', this.savedPane);
        } else if (this.savedPane !== undefined) {
          splitter.removeAttribute('state');
        }
      }
      if (!hide) delete this.savedPane;
    } catch (e) {
      this.log(`Error toggling context pane: ${e.message}`);
    }
  },

  /**
   * A global preference determining whether to hide annotation bar on focused reading mode
   * @type {boolean}
   */
  get hideAnnotationBar() {
    return Zotero.Prefs.get(this.PREFS.HIDE_ANNOTATION_BAR, true) ?? true
  },

  /**
   * A global preference determining whether to disable hover reveal of UI in focused mode
   * @type {boolean}
   */
  get disableHoverReveal() {
    return Zotero.Prefs.get(this.PREFS.DISABLE_HOVER_REVEAL, true) ?? false
  },

  addMouseListener(doc) {
    // If hover reveal is disabled in preferences, don't add mouse listeners
    if (this.disableHoverReveal) {
      this.log('hover reveal disabled in preferences, skipping mouse listeners');
      return null;
    }

    const listenerElement = doc.querySelector('#browser');
    const fullscreenElement = doc.querySelector('.fullscreen');

    if (!listenerElement || !fullscreenElement) {
      return null;
    }

    let showMenuItemsTimeout = 0;
    const showMenuItems = () => {
      clearTimeout(hideMenuItemsTimeout);
      hideMenuItemsTimeout = 0;
      if (showMenuItemsTimeout > 0) {
        return;
      }
      showMenuItemsTimeout = setTimeout(() => {
        if (!this.states.tabBar) {
          this.toggleTabBar(doc, false);
        }
        if (!this.states.annotationBar) {
          this.toggleAnnotation(false);
        }
        fullscreenElement.classList.remove('fullscreen');
      }, 50);
    };

    let hideMenuItemsTimeout = 0;
    const hideMenuItems = () => {
      clearTimeout(showMenuItemsTimeout);
      showMenuItemsTimeout = 0;
      if (hideMenuItemsTimeout > 0) {
        return;
      }
      hideMenuItemsTimeout = setTimeout(() => {
        if (this.states.tabBar) {
          this.toggleTabBar(doc, true);
        }
        if (this.states.annotationBar) {
          this.toggleAnnotation(true);
        }
        fullscreenElement.classList.add('fullscreen');
      }, 150);
    };

    const onMoveListener = (e) => {
      if (e.y < 1) {
        showMenuItems();
      } else if (e.y > 50) {
        hideMenuItems();
      }
    }

    const onLeaveListener = (e) => {
      clearTimeout(hideMenuItemsTimeout);
      hideMenuItemsTimeout = 0;
    }

    listenerElement.addEventListener('mousemove', onMoveListener, { passive: true });
    listenerElement.addEventListener('mouseleave', onLeaveListener, { passive: true });

    this.stopHover = () => {
      clearTimeout(showMenuItemsTimeout);
      clearTimeout(hideMenuItemsTimeout);
      listenerElement.removeEventListener('mousemove', onMoveListener);
      listenerElement.removeEventListener('mouseleave', onLeaveListener);
    };
  },

  removeMouseListener() {
    this.stopHover?.();
    this.stopHover = null;
  },


  addRightClickMenuItem(doc, win = doc?.defaultView) {
    try {
      const { mainItem, mainSeparator, readerItem, readerSeparator } = this.getRightClickMenuItems(doc);
      mainSeparator.hidden = false;
      mainItem.hidden = false;

      this.onPopup = event => {
        const popup = event.target;
        if (popup.localName === 'menupopup' &&
            popup.parentNode?.matches?.('browser.reader + popupset')) {
          popup.append(readerSeparator, readerItem);
        }
      };
      doc.addEventListener('popupshowing', this.onPopup, true);
    } catch (e) {
      this.log(`Error adding popup observer: ${e.message}`);
    }
  },

  removeRightClickMenuItem(doc) {
    try {
      const { mainItem, mainSeparator } = this.getRightClickMenuItems(doc);
      mainItem.hidden = true;
      mainSeparator.hidden = true;
      doc.removeEventListener('popupshowing', this.onPopup, true);
      this.onPopup = null;
    } catch (e) {
      this.log(`Error removing popup observer: ${e.message}`);
    }
  },

  addToWindow(window, manualPopup = false) {
    if (this.windows.has(window)) return;
    const controller = Object.create(this);
    controller.window = window;
    controller.states = { ...this.states };
    controller.addedElementIDs = [];
    controller.registeredShortcuts = [];
    this.windows.set(window, controller);
    window.MozXULElement.insertFTLIfNeeded("toggles.ftl");
    controller.ensureFullscreenCSS(window.document);
    controller.addMenuItems(window.document, manualPopup);
  },

  addToAllWindows() {
    for (const win of Zotero.getMainWindows()) {
      if (win.ZoteroPane) this.addToWindow(win);
    }
    // Before Zotero 11, standalone readers bypassed the main window hooks.
    if (parseInt(Zotero.version, 10) < 11) {
      this.windowListener = {
        onOpenWindow: win => {
          const reader = win.docShell.domWindow;
          reader.addEventListener('load', () => {
            if (!reader.location.href.endsWith('/reader.xhtml')) return;
            this.addToWindow(reader, true);
            reader.addEventListener('unload', () => this.removeFromWindow(reader), { once: true });
          }, { once: true });
        }
      };
      Services.wm.addListener(this.windowListener);
    }
  },

  storeAddedElement(elem) {
    this.addedElementIDs.push(elem.id);
  },

  removeFromWindow(window) {
    const controller = this.windows.get(window);
    if (!controller) return;
    this.windows.delete(window);
    const doc = window.document;
    if (controller.states.focused) controller.toggleFocusedModeCombined(doc);
    for (const shortcut of controller.registeredShortcuts) {
      shortcut.doc.removeEventListener('keydown', shortcut.handler, true);
    }
    for (const id of controller.addedElementIDs) doc.getElementById(id)?.remove();
    controller.rightClickMenuItems.delete(doc);
    doc.querySelector('[href="toggles.ftl"]')?.remove();
  },

  removeFromAllWindows() {
    Zotero.Notifier.unregisterObserver(this.tabObserverID);
    Zotero.Reader.unregisterEventListener('renderToolbar', this.onReader);
    if (this.windowListener) Services.wm.removeListener(this.windowListener);
    for (const win of this.windows.keys()) this.removeFromWindow(win);
  },

  ensureFullscreenCSS(doc) {
    try {
      const targetDoc = doc;
      if (targetDoc.getElementById('fullscreen-style')) return;

      const style = targetDoc.createElement('style');
      style.id = 'fullscreen-style';
      style.textContent = `
        .fullscreen { margin: 0; padding: 0; overflow: hidden; }
        .fullscreen #mainPane { width: 100vw; height: 100vh; }
        .fullscreen .zotero-toolbar,
        .fullscreen .zotero-tb-button,
        .fullscreen #zotero-title-bar,
        .fullscreen #main-menubar,
        .fullscreen #titlebar,
        .fullscreen .topbar { display: none !important; }
      `;
      targetDoc.documentElement.appendChild(style);
      this.storeAddedElement(style);
      this.log("Added fullscreen CSS");
    } catch (e) {
      this.log(`Error adding fullscreen CSS: ${e.message}`);
    }
  },

  async main() {
    // Plugin initialization complete
    this.log("Focused Mode plugin initialized");
  }
};
