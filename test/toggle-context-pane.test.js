const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'zotero-focused-mode', 'toggle.js'),
  'utf8'
);

function createSplitter(state) {
  return {
    dataset: {},
    getAttribute(name) {
      return name === 'state' ? state : null;
    },
    setAttribute(name, value) {
      if (name === 'state') state = value;
    },
    removeAttribute(name) {
      if (name === 'state') state = '';
    }
  };
}

function createToggles(splitter) {
  const document = {
    querySelector(selector) {
      return selector === '#zotero-context-splitter' ? splitter : null;
    }
  };
  const sandbox = {
    Zotero: {
      Reader: { _readers: [], registerEventListener() {} },
      Notifier: { registerObserver() {} },
      Prefs: { get() {} },
      debug() {},
      getMainWindow() {
        return { document };
      }
    }
  };

  vm.runInNewContext(source, sandbox, { filename: 'toggle.js' });
  const toggles = sandbox.Toggles;
  toggles.init({ id: 'test' });
  toggles.window = sandbox.Zotero.getMainWindow();
  toggles.readers = sandbox.Zotero.Reader._readers;
  return toggles;
}

test('ordinary UI restoration does not reopen a manually closed context pane', () => {
  const splitter = createSplitter('collapsed');
  const toggles = createToggles(splitter);

  toggles.toggleContextPane(false);

  assert.equal(splitter.getAttribute('state'), 'collapsed');
});

test('focused mode restores an open context pane', () => {
  const splitter = createSplitter('open');
  const toggles = createToggles(splitter);

  toggles.toggleContextPane(true);
  assert.equal(splitter.getAttribute('state'), 'collapsed');
  toggles.toggleContextPane(false);

  assert.equal(splitter.getAttribute('state'), 'open');
});

test('focused mode preserves an already collapsed context pane', () => {
  const splitter = createSplitter('collapsed');
  const toggles = createToggles(splitter);

  toggles.toggleContextPane(true);
  toggles.toggleContextPane(false);

  assert.equal(splitter.getAttribute('state'), 'collapsed');
});

test('windows keep separate fullscreen, pane and reader state when moving a tab', () => {
  const toggles = createToggles();
  function makeWindow(fullScreen) {
    const win = {
      fullScreen,
      MozXULElement: { insertFTLIfNeeded() {} },
      ZoteroContextPane: { collapsed: false },
      requestAnimationFrame: callback => callback(),
      document: {
        documentElement: {
          classList: { add() {}, remove() {} },
          hasAttribute() {}, getAttribute() {}, setAttribute() {}, removeAttribute() {}
        }
      }
    };
    win.document.defaultView = win;
    toggles.addToWindow(win);
    return win;
  }
  for (const method of ['ensureFullscreenCSS', 'addMenuItems', 'toggleTabBar',
    'addMouseListener', 'addRightClickMenuItem', 'removeRightClickMenuItem']) {
    toggles[method] = () => {};
  }
  const a = makeWindow(true);
  const b = makeWindow(false);
  const first = toggles.windows.get(a);
  const second = toggles.windows.get(b);
  let style;
  const listeners = new Set();
  const reader = { _window: a, _iframeWindow: { document: {
    documentElement: { dataset: {} },
    head: { appendChild(node) { style = node; } },
    createElement() { return { remove() { style = null; } }; },
    getElementById(id) { return id === 'toggle-bars-reader-style' && style; },
    addEventListener(type, fn) { listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); }
  } } };
  toggles.readers.push(reader);
  first.shortcutCallback = second.shortcutCallback = () => {};
  first.toggleFocusedModeCombined(a.document);
  assert.ok(style);
  assert.equal(a.ZoteroContextPane.collapsed, true);
  assert.equal(b.ZoteroContextPane.collapsed, false);
  assert.equal(second.states.focused, false);
  toggles.syncReader(reader);
  reader._window = b;
  toggles.syncReader(reader);
  assert.equal(style, null);
  assert.equal(listeners.size, 1);
  assert.equal(first.registeredShortcuts.length, 0);
  second.toggleFocusedModeCombined(b.document);
  assert.ok(style);
  assert.equal(b.fullScreen, true);
  first.toggleFocusedModeCombined(a.document);
  assert.equal(a.fullScreen, true);
  assert.equal(a.ZoteroContextPane.collapsed, false);
  assert.ok(style);
});
