ReaderBindings = class {
  bindings = new Map();

  onToolbar = ({ reader }) => this.bind(reader);

  notify(event) {
    if (['select', 'load', 'close'].includes(event)) this.sync();
  }

  sync() {
    const current = new Set(Zotero.Reader._readers);
    for (const reader of this.bindings.keys()) {
      if (!current.has(reader)) this.detach(reader);
    }
    for (const reader of current) this.bind(reader);
  }

  bind(reader) {
    try {
      const owner = controllers.get(reader._window);
      const doc = reader._iframeWindow?.document;
      const previous = this.bindings.get(reader);
      if (previous?.owner === owner && previous?.doc === doc) return;
      if (previous) this.detach(reader);
      if (!owner || !doc?.head) return;

      const style = installStyle(doc);
      doc.addEventListener('keydown', owner.onKey, true);
      const binding = { doc, owner, style };
      this.bindings.set(reader, binding);
      this.update(binding, owner.hideReader);
    } catch (error) {
      Zotero.logError(error);
    }
  }

  refresh(owner) {
    for (const binding of this.bindings.values()) {
      if (binding.owner !== owner) continue;
      try {
        this.update(binding, owner.hideReader);
      } catch (error) {
        Zotero.logError(error);
      }
    }
  }

  update(binding, hidden) {
    const { doc } = binding;
    const root = doc.documentElement;
    if (root.hasAttribute('data-zotero-focused-mode') === hidden) return;
    const viewer = doc.getElementById('viewerContainer');
    const top = viewer?.scrollTop;
    const left = viewer?.scrollLeft;
    if (hidden) root.setAttribute('data-zotero-focused-mode', 'reader');
    else root.removeAttribute('data-zotero-focused-mode');

    if (viewer) {
      const win = doc.defaultView;
      win.cancelAnimationFrame(binding.frame);
      binding.frame = win.requestAnimationFrame(() => {
        viewer.scrollTop = top;
        viewer.scrollLeft = left;
      });
    }
  }

  detach(reader) {
    const binding = this.bindings.get(reader);
    this.bindings.delete(reader);
    const { doc, owner, style, frame } = binding;
    try {
      doc.removeEventListener('keydown', owner.onKey, true);
      doc.defaultView?.cancelAnimationFrame(frame);
      doc.documentElement?.removeAttribute('data-zotero-focused-mode');
      style.remove();
    } catch (error) {
      Zotero.logError(error);
    }
  }

  detachWindow(owner) {
    for (const [reader, binding] of this.bindings) {
      if (binding.owner === owner) this.detach(reader);
    }
  }
};
