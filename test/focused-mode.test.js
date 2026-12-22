const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = name => fs.readFileSync(path.join(__dirname, '../zotero-focused-mode', name), 'utf8');
const mode = 'data-zotero-focused-mode';

class Element {
  attributes = new Map();
  listeners = new Map();
  children = new Set();

  hasAttribute(name) { return this.attributes.has(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(node) {
    node.remove();
    this.children.add(node);
    node.parentNode = this;
  }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  remove() { this.parentNode?.children.delete(this); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  emit(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }
}

function makeWindow(fullScreen = false) {
  const frames = new Map(), timers = new Map();
  let next = 0;
  const nodes = new Map();
  const document = Object.assign(new Element(), {
    nodes,
    documentElement: new Element(),
    createElementNS: () => new Element(),
    createXULElement: () => new Element(),
    getElementById: id => nodes.get(id),
    querySelector: () => null,
    querySelectorAll: () => []
  });
  const win = Object.assign(new Element(), {
    fullScreen, document, frames, timers, location: { href: 'zoteroPane.xhtml' },
    ZoteroPane: {}, ZoteroContextPane: { collapsed: false },
    MozXULElement: { insertFTLIfNeeded() {} },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn) { timers.set(++next, fn); return next; },
    clearTimeout(id) { timers.delete(id); },
    flush(queue) {
      for (const [id, fn] of [...queue]) {
        queue.delete(id);
        fn();
      }
    }
  });
  document.defaultView = win;
  return win;
}

async function start(...windows) {
  const legacy = windows[0]?.location.href.endsWith('/reader.xhtml');
  const prefs = new Map(), observers = new Map();
  const context = vm.createContext({
    Services: {
      scriptloader: {
        loadSubScript(file) { vm.runInContext(source(file), context); },
        loadSubScriptWithOptions(file) { this.loadSubScript(file); }
      },
      wm: {
        addListener(listener) { this.listener = listener; },
        removeListener(listener) { assert.equal(listener, this.listener); delete this.listener; },
        getEnumerator() {
          const pending = [...windows];
          return { hasMoreElements: () => pending.length, getNext: () => pending.shift() };
        }
      }
    },
    Zotero: {
      version: legacy ? '9.0' : '11.0', platformMajorVersion: legacy ? 140 : 153,
      getMainWindows: () => windows,
      logError(error) { throw error; },
      File: { getResourceAsync: source },
      Reader: {
        _readers: [],
        registerEventListener(type, fn) { this.render = fn; },
        unregisterEventListener(type, fn) { assert.equal(this.render, fn); delete this.render; }
      },
      Notifier: {
        registerObserver(observer) { this.tabs = observer; return 1; },
        unregisterObserver() { delete this.tabs; }
      },
      PreferencePanes: { register() {} },
      Prefs: {
        get: name => prefs.get(name),
        registerObserver(name, fn) { observers.set(name, fn); return name; },
        unregisterObserver(name) { observers.delete(name); },
        set(name, value) { prefs.set(name, value); observers.get(name)?.(); }
      }
    }
  });
  vm.runInContext(source('bootstrap.js'), context);
  await context.startup({ id: 'test', rootURI: '' });
  return context;
}

function press(win, options = {}) {
  win.document.emit('keydown', { key: 'F11', preventDefault() {}, stopPropagation() {}, ...options });
}

test('re-entry cancels stale restoration and preserves pre-existing fullscreen and styles', async () => {
  const win = makeWindow(true);
  const root = win.document.documentElement;
  const title = new Element();
  title.setAttribute('style', 'color: red');
  win.document.nodes.set('zotero-title-bar', title);
  root.setAttribute('chromemargin', 'original');
  root.setAttribute('tabsintitlebar', '');
  const plugin = await start(win);
  press(win);
  press(win, { repeat: true });
  assert.equal(root.getAttribute(mode), 'window');
  press(win);
  const [delayed] = win.frames.values();
  press(win);
  delayed();
  assert.equal(root.getAttribute('drawintitlebar'), 'true');
  press(win);
  win.flush(win.frames);
  assert.equal(win.fullScreen, true);
  assert.equal(root.getAttribute('chromemargin'), 'original');
  assert.equal(root.getAttribute('tabsintitlebar'), '');
  assert.equal(root.hasAttribute('drawintitlebar'), false);
  assert.equal(title.getAttribute('style'), 'color: red');
  plugin.shutdown();
});

test('native exit waits for fullscreen event and next frame, with a fallback', async () => {
  const win = makeWindow();
  const plugin = await start(win);
  const root = win.document.documentElement;
  press(win);
  assert.equal(win.fullScreen, true);
  press(win);
  assert.equal(win.fullScreen, false);
  win.emit('fullscreen');
  assert.ok(root.hasAttribute('chromemargin'));
  win.flush(win.frames);
  assert.equal(root.attributes.size, 0);
  assert.equal(win.timers.size, 0);
  press(win);
  press(win);
  win.flush(win.timers);
  assert.equal(root.attributes.size, 0);
  plugin.shutdown();
});

test('context pane and legacy splitter retain open, collapsed, empty and missing states', async () => {
  const win = makeWindow();
  const plugin = await start(win);
  for (const collapsed of [true, false]) {
    win.ZoteroContextPane.collapsed = collapsed;
    press(win);
    assert.equal(win.ZoteroContextPane.collapsed, true);
    press(win);
    assert.equal(win.ZoteroContextPane.collapsed, collapsed);
  }
  delete win.ZoteroContextPane;
  const splitter = new Element();
  win.document.nodes.set('zotero-context-splitter', splitter);
  for (const state of [null, '', 'open', 'collapsed']) {
    if (state !== null) splitter.setAttribute('state', state);
    press(win);
    assert.equal(splitter.getAttribute('state'), 'collapsed');
    press(win);
    assert.equal(splitter.getAttribute('state'), state);
  }
  plugin.shutdown();
});

test('reader moves between independent windows, keeps scroll and has exactly one shortcut', async () => {
  const a = makeWindow(true), b = makeWindow(), frame = makeWindow();
  const plugin = await start(a, b);
  const doc = frame.document;
  doc.head = new Element();
  const viewer = { scrollTop: 72, scrollLeft: 9 };
  doc.nodes.set('viewerContainer', viewer);
  const reader = { _window: a, _iframeWindow: frame };
  plugin.Zotero.Reader._readers.push(reader);
  press(a);
  plugin.Zotero.Reader.render({ reader });
  assert.equal(doc.documentElement.getAttribute(mode), 'reader');
  viewer.scrollTop = viewer.scrollLeft = 0;
  frame.flush(frame.frames);
  assert.deepEqual(viewer, { scrollTop: 72, scrollLeft: 9 });
  reader._window = b;
  plugin.Zotero.Notifier.tabs.notify('select');
  assert.equal(doc.documentElement.hasAttribute(mode), false);
  assert.equal(doc.listeners.get('keydown').size, 1);
  press(frame);
  assert.equal(b.fullScreen, true);
  press(a);
  assert.equal(a.fullScreen, true);
  assert.equal(doc.documentElement.getAttribute(mode), 'reader');
  plugin.Zotero.Prefs.set(plugin.hideAnnotation, false);
  assert.equal(doc.documentElement.hasAttribute(mode), false);
  assert.equal(b.ZoteroContextPane.collapsed, false);
  plugin.Zotero.Prefs.set(plugin.hideAnnotation, true);
  assert.equal(b.ZoteroContextPane.collapsed, true);
  plugin.Zotero.Reader._readers.pop();
  plugin.Zotero.Notifier.tabs.notify('close');
  assert.equal(doc.listeners.get('keydown').size, 0);
  assert.equal(doc.head.children.size, 0);
  assert.equal(doc.documentElement.hasAttribute(mode), false);
  plugin.shutdown();
});

test('hover, menus and pending work are cleaned up on disable', async () => {
  const win = makeWindow();
  const doc = win.document;
  const menu = new Element();
  doc.nodes.set('menu_viewPopup', menu);
  const plugin = await start(win);
  plugin.Zotero.isMac = true;
  press(win);
  assert.equal(win.fullScreen, false);
  const [item] = menu.children;
  item.emit('command');
  doc.emit('mousemove', { clientY: 0 });
  win.flush(win.timers);
  assert.equal(doc.documentElement.hasAttribute(mode), false);
  doc.emit('mousemove', { clientY: 60 });
  win.flush(win.timers);
  assert.equal(doc.documentElement.hasAttribute(mode), true);
  const popup = Object.assign(new Element(), { id: 'zotero-itemmenu' });
  doc.emit('popupshowing', { target: popup });
  const [, exit] = popup.children;
  exit.emit('command');
  assert.equal(popup.children.size, 0);
  assert.equal(win.fullScreen, false);
  press(win, { key: 'F', ctrlKey: true, metaKey: true });
  doc.emit('mousemove', { clientY: 0 });
  plugin.Zotero.Prefs.set(plugin.disableHover, true);
  assert.equal(win.timers.size, 0);
  plugin.Zotero.Prefs.set(plugin.disableHover, false);
  doc.emit('mousemove', { clientY: 0 });
  plugin.shutdown();
  assert.equal(win.fullScreen, false);
  assert.equal(win.ZoteroContextPane.collapsed, false);
  assert.equal(doc.documentElement.attributes.size, 0);
  assert.equal(doc.documentElement.children.size, 0);
  assert.equal(menu.children.size, 0);
  assert.equal(win.timers.size + win.frames.size, 0);
  for (const target of [win, doc]) {
    for (const listeners of target.listeners.values()) assert.equal(listeners.size, 0);
  }
});

test('legacy standalone windows attach once, close independently and stop listening on shutdown', async () => {
  const first = makeWindow(), second = makeWindow();
  for (const win of [first, second]) {
    win.location.href = 'chrome://zotero/content/reader.xhtml';
    delete win.ZoteroPane;
  }
  const plugin = await start(first);
  const wm = plugin.Services.wm;
  wm.listener.onOpenWindow({ docShell: { domWindow: second } });
  second.emit('load');
  plugin.onMainWindowLoad({ window: second });
  assert.equal(second.document.listeners.get('keydown').size, 1);
  press(first);
  press(second);
  second.emit('unload');
  assert.equal(second.fullScreen, false);
  assert.equal(second.document.listeners.get('keydown').size, 0);
  assert.equal(first.fullScreen, true);
  plugin.shutdown();
  assert.equal(first.fullScreen, false);
  assert.equal(wm.listener, undefined);
});

test('exiting during a hover delay never hides the UI again', async () => {
  const win = makeWindow(true);
  const plugin = await start(win);
  plugin.Zotero.Prefs.set(plugin.hideAnnotation, false);
  press(win);
  assert.equal(win.ZoteroContextPane.collapsed, false);
  win.document.emit('mousemove', { clientY: 0 });
  win.flush(win.timers);
  win.document.emit('mousemove', { clientY: 90 });
  const [delayed] = win.timers.values();
  press(win);
  assert.equal(win.timers.size, 0);
  delayed();
  assert.equal(win.document.documentElement.hasAttribute(mode), false);
  plugin.shutdown();
});

const emulation = 'extensions.focusedMode.emulateFullscreen';
const nativeKey = 'full-screen-api.macos-native-full-screen';
const fadeKey = 'full-screen-api.transition-duration.enter';
const macKeys = { key: 'f', ctrlKey: true, metaKey: true };

function simulateMac(plugin, win) {
  plugin.Zotero.isMac = true;
  const values = new Map([[nativeKey, true], [fadeKey, '200 200']]);
  plugin.Services.prefs = {
    prefIsLocked: () => false,
    prefHasUserValue: () => false,
    getPrefType: key => values.has(key),
    getDefaultBranch: () => ({
      getBoolPref: key => values.get(key),
      getStringPref: key => values.get(key),
      setStringPref: (key, value) => values.set(key, value),
      setBoolPref: (key, value) => values.set(key, value)
    })
  };
  const doc = win.document;
  doc.fullscreenEnabled = true;
  doc.documentElement.ownerDocument = doc;
  return values;
}

test('Mac opt-in uses DOM fullscreen and restores Gecko defaults synchronously', async () => {
  const win = makeWindow();
  const plugin = await start(win);
  const values = simulateMac(plugin, win);
  const doc = win.document;
  doc.documentElement.requestFullscreen = () => {
    assert.equal(values.get(nativeKey), false);
    assert.equal(values.get(fadeKey), '0 0');
    win.fullScreen = true;
    doc.fullscreenElement = doc.documentElement;
    return Promise.resolve();
  };
  plugin.Zotero.Prefs.set(emulation, true);
  press(win, macKeys);
  assert.equal(doc.fullscreenElement, doc.documentElement);
  assert.equal(values.get(nativeKey), true);
  assert.equal(values.get(fadeKey), '200 200');
  win.fullScreen = false;
  doc.fullscreenElement = null;
  doc.emit('fullscreenchange');
  win.flush(win.frames);
  assert.equal(doc.documentElement.attributes.size, 0);
  assert.equal(win.ZoteroContextPane.collapsed, false);
  assert.equal(doc.listeners.get('fullscreenchange').size, 0);
  plugin.shutdown();
});

test('native mode remains the default and respects platform, existing fullscreen and custom settings', async () => {
  const win = makeWindow();
  const plugin = await start(win);
  simulateMac(plugin, win);
  win.document.documentElement.requestFullscreen = () => assert.fail('Unexpected DOM fullscreen');
  press(win, macKeys);
  assert.equal(win.fullScreen, true);
  press(win, macKeys);
  plugin.Zotero.Prefs.set(emulation, true);
  plugin.Zotero.isMac = false;
  press(win);
  assert.equal(win.fullScreen, true);
  press(win);
  plugin.Zotero.isMac = true;
  win.fullScreen = true;
  press(win, macKeys);
  press(win, macKeys);
  assert.equal(win.fullScreen, true);
  win.fullScreen = false;
  plugin.Services.prefs.prefHasUserValue = key => key === fadeKey;
  press(win, macKeys);
  assert.equal(win.fullScreen, true);
  plugin.shutdown();
});

test('failed emulation restores defaults and unwinds only the originating session', async () => {
  const win = makeWindow();
  const plugin = await start(win);
  const values = simulateMac(plugin, win);
  const errors = [];
  plugin.Zotero.logError = error => errors.push(error);
  plugin.Zotero.Prefs.set(emulation, true);
  const root = win.document.documentElement;
  for (const fail of [() => { throw Error('failed'); }, () => Promise.reject(Error('denied'))]) {
    root.requestFullscreen = fail;
    press(win, macKeys);
    assert.equal(values.get(nativeKey), true);
    assert.equal(values.get(fadeKey), '200 200');
    await Promise.resolve();
    win.flush(win.frames);
    assert.equal(root.attributes.size, 0);
    assert.equal(win.ZoteroContextPane.collapsed, false);
  }
  assert.equal(errors.length, 2);
  press(win, macKeys);
  press(win, macKeys);
  plugin.Zotero.Prefs.set(emulation, false);
  press(win, macKeys);
  await Promise.resolve();
  assert.equal(root.getAttribute(mode), 'window');
  assert.equal(win.fullScreen, true);
  plugin.shutdown();
});
