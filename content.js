(() => {
  const MAX_TOTAL = 20000;
  const DEFAULTS = { on: true, pausedUntil: 0, offSites: [], onSites: [], dict: [] };
  let settings = { ...DEFAULTS };
  const loadSettings = () =>
    chrome.storage.local.get(Object.keys(DEFAULTS)).then((s) => { settings = { ...DEFAULTS, ...s }; });
  // this page's address, plus the pages around it when we are inside an iframe
  const hosts = () => [location.hostname, ...Array.from(location.ancestorOrigins || [], (o) => { try { return new URL(o).hostname; } catch { return ""; } })].filter(Boolean);
  const active = () => {
    const h = hosts();
    return settings.on && Date.now() >= settings.pausedUntil
      && !h.some((x) => HARD_SKIP.test(x) || settings.offSites.includes(x))
      && (h.some((x) => settings.onSites.includes(x)) || !looksSensitive(h, location.pathname));
  };
  const shortLine = (e) => e instanceof HTMLInputElement && e.value.trim().split(/\s+/).length < 4; // names, search words...
  const ignored = (word) => settings.dict.includes(word.toLowerCase().trim());
  const tell = (m) => { try { chrome.runtime.sendMessage(m).catch(() => {}); } catch {} };

  const marks = new Map();    // text box -> [{at, end, wrong, right, range | node}]
  const overlays = new Map(); // plain text field -> layer that draws its underlines
  const timers = new WeakMap();
  const cache = new Map();    // checked piece of text -> mistakes found in it
  const pending = new Map();
  const highlight = new Highlight();
  CSS.highlights.set("fixly", highlight);
  let badge, panel, current, message, badgeLabel, closeTimer, fixing = false;

  // ----- which boxes we work in -----
  // code editors, search boxes and drop-downs are not writing
  const SKIP_AREAS = ".monaco-editor,.cm-editor,.CodeMirror,.ace_editor,.view-lines,pre,code,[role=combobox],[role=searchbox]";
  const isPlain = (e) => e instanceof HTMLTextAreaElement || e instanceof HTMLInputElement;
  const SENSITIVE = /pass|card|cvv|cvc|cc-|otp|\bpin\b|ssn|secret|token|iban|account|e-?mail|search|url|user ?name|login/i;
  function isPlainField(el) {
    if (el instanceof HTMLInputElement && el.autocomplete && !/^(on|off)$/i.test(el.autocomplete)) return false; // name, address, phone...
    if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === "text")) {
      const label = el.getAttribute("aria-label") || "";
      const hint = [el.name, el.id, el.autocomplete, el.placeholder, label].join(" ");
      return !el.readOnly && !el.disabled && !SENSITIVE.test(hint) && !/^(to|cc|bcc|recipients?)$/i.test(label);
    }
    return false;
  }

  const STYLES = "::highlight(fixly){text-decoration:underline wavy #ff4d4f;background:rgba(255,77,79,.12)}" + `
/* slim coral scroll bar: invisible until you scroll, brighter when you point at it */
.fixly-scroll::-webkit-scrollbar { width: 8px; height: 8px; }
.fixly-scroll::-webkit-scrollbar-track { background: transparent; margin: 6px 0; }
.fixly-scroll::-webkit-scrollbar-corner { background: transparent; }
.fixly-scroll::-webkit-scrollbar-thumb { background-color: transparent; border-radius: 8px; border: 2px solid transparent; background-clip: padding-box; transition: background-color .3s; }
.fixly-scroll.fixly-scrolling::-webkit-scrollbar-thumb { background-color: rgba(255, 95, 91, .5); }
.fixly-scroll::-webkit-scrollbar-thumb:hover { background-color: rgba(255, 138, 112, .9); }
`;
  const styled = new WeakSet();
  // a constructable stylesheet still works on sites whose security rules block <style> tags
  function addStyle(root) {
    const target = root instanceof ShadowRoot ? root : document;
    if (styled.has(target)) return;
    styled.add(target);
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(STYLES);
      target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
    } catch {
      const style = document.createElement("style");
      style.textContent = STYLES;
      (target === document ? document.head : target).appendChild(style);
    }
  }

  // Plain text of the box, plus where each piece lives on the page
  function read(editor) {
    if (isPlain(editor)) return { text: editor.value, parts: null };
    let text = "", parts = [], lastBlock = null;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode()); ) {
      const skip = node.parentElement.closest(".gmail_quote, [contenteditable=false], pre, code"); // quoted email text and code blocks
      if (skip && editor.contains(skip)) continue;
      const block = node.parentElement.closest("div,p,li");
      if (lastBlock && block !== lastBlock) text += "\n";
      lastBlock = block;
      parts.push({ node, start: text.length });
      text += node.data;
    }
    return { text, parts };
  }

  function toRange(parts, start, end) {
    const find = (pos) => [...parts].reverse().find((p) => p.start <= pos);
    const a = find(start), b = find(end - 1);
    const range = document.createRange();
    range.setStart(a.node, start - a.start);
    range.setEnd(b.node, Math.min(end - b.start, b.node.length));
    return range;
  }

  // ----- underlines -----
  function redraw() {
    highlight.clear();
    for (const [editor, list] of marks) {
      if (!editor.isConnected) { marks.delete(editor); removeOverlay(editor); continue; }
      if (isPlain(editor)) drawOverlay(editor, list);
      else list.forEach((m) => highlight.add(m.range));
    }
  }

  function removeOverlay(editor) { overlays.get(editor)?.remove(); overlays.delete(editor); }

  // A see-through copy of a textarea's text laid on top of it, with the mistakes underlined
  function drawOverlay(editor, list) {
    if (!list.length) return removeOverlay(editor);
    let box = overlays.get(editor);
    if (!box) {
      box = document.createElement("div");
      box.dataset.fixlyLayer = "";
      box.popover = "manual";
      (editor.closest("dialog,[role=dialog]") || document.documentElement).appendChild(box);
      box.showPopover();
      overlays.set(editor, box);
      editor.addEventListener("scroll", () => placeOverlays());
    }
    const cs = getComputedStyle(editor);
    const own = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "wordSpacing", "textTransform",
      "textIndent", "lineHeight", "textAlign", "direction", "tabSize", "paddingTop", "paddingLeft", "boxSizing"];
    box.style.cssText = "position:fixed;inset:auto;margin:0;background:none;pointer-events:none;overflow:hidden;color:transparent;z-index:2147483647;border-style:solid;border-color:transparent;";
    own.forEach((p) => (box.style[p] = cs[p]));
    box.style.borderWidth = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(" ");
    const bar = editor.offsetWidth - editor.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    box.style.paddingRight = parseFloat(cs.paddingRight) + Math.max(0, bar) + "px";
    box.style.paddingBottom = cs.paddingBottom;
    const multi = editor instanceof HTMLTextAreaElement;
    box.style.whiteSpace = multi ? "pre-wrap" : "pre";
    box.style.overflowWrap = multi ? "break-word" : "normal";

    const text = editor.value;
    let pos = 0;
    box.textContent = "";
    for (const m of list) {
      box.append(text.slice(pos, m.at));
      const span = document.createElement("span");
      span.style.cssText = "text-decoration:underline wavy #ff4d4f;text-decoration-skip-ink:none;background:rgba(255,77,79,.12)";
      span.textContent = text.slice(m.at, m.end);
      box.append(span);
      m.node = span;
      pos = m.end;
    }
    box.append(text.slice(pos));
    placeOverlays();
  }

  function placeOverlays() {
    for (const [editor, box] of overlays) {
      if (!editor.isConnected) { removeOverlay(editor); continue; }
      const r = editor.getBoundingClientRect();
      Object.assign(box.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
      box.scrollTop = editor.scrollTop;
      box.scrollLeft = editor.scrollLeft;
    }
  }

  function clearAll() {
    marks.clear();
    highlight.clear();
    [...overlays.keys()].forEach(removeOverlay);
    hideUI();
    tell({ type: "count", n: 0 });
  }

  // ----- checking -----
  function remember(text, errors) {
    cache.set(text, errors);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }

  function ask(text) {
    if (!pending.has(text)) {
      pending.set(text, chrome.runtime.sendMessage({ type: "check", text }).finally(() => pending.delete(text)));
    }
    return pending.get(text);
  }

  async function check(editor) {
    if (!active()) return clearAll();
    const { text } = read(editor);
    if (shortLine(editor)) { marks.delete(editor); removeOverlay(editor); redraw(); return hideUI(); }
    const chunks = chunkText(text.slice(0, MAX_TOTAL));
    if (!chunks.length) { marks.delete(editor); removeOverlay(editor); redraw(); return hideUI(); }
    const todo = chunks.filter((c) => !cache.has(c.text)).slice(0, 12); // only what changed
    if (todo.length) {
      setBadge(editor, "…");
      for (let i = 0; i < todo.length; i += 3) {
        const batch = todo.slice(i, i + 3);
        const replies = await Promise.all(batch.map((c) => ask(c.text).catch(() => ({ problem: "Could not check. Check your internet." }))));
        replies.forEach((r, j) => r?.errors && remember(batch[j].text, r.errors));
        const bad = replies.find((r) => !r || r.problem);
        if (bad) return setBadge(editor, "!", bad.problem || "Fixly was updated. Refresh this page.");
      }
    }
    compute(editor);
  }

  function compute(editor) {
    const now = read(editor);
    const list = [];
    for (const c of chunkText(now.text.slice(0, MAX_TOTAL))) {
      for (const f of findAll(c.text, cache.get(c.text) || [], ignored)) {
        const at = c.start + f.at, end = c.start + f.end;
        list.push({ at, end, wrong: f.wrong, right: f.right, range: now.parts ? toRange(now.parts, at, end) : null });
      }
    }
    marks.set(editor, list);
    addStyle(editor.getRootNode());
    redraw();
    setBadge(editor, list.length ? String(list.length) : "✓");
    tell({ type: "count", n: list.length });
  }

  function editorFor(event) {
    const target = event.composedPath()[0];
    if (!(target instanceof Element)) return null;
    if (target.closest(SKIP_AREAS)) return null;
    if (isPlain(target)) return isPlainField(target) ? target : null;
    if (!target.isContentEditable) return null;
    let editor = target;
    while (editor.parentElement && editor.parentElement.isContentEditable) editor = editor.parentElement;
    // Notion: check only the block you are typing in, not the whole page
    const anchor = getSelection().anchorNode;
    const leaf = (anchor?.nodeType === 3 ? anchor.parentElement : anchor)?.closest?.("[data-content-editable-leaf]");
    return leaf || editor;
  }

  document.addEventListener("input", (event) => {
    const editor = editorFor(event);
    if (!editor || !active()) return;
    if (shortLine(editor)) return;
    marks.delete(editor);
    removeOverlay(editor);
    redraw();
    if (fixing) return;
    setBadge(editor, "…");
    clearTimeout(timers.get(editor));
    timers.set(editor, setTimeout(() => check(editor).catch(console.warn), 1500));
  }, true);

  // ----- the small Fixly button and its box -----
  function el(tag, css, text) {
    const node = document.createElement(tag);
    node.style.cssText = css;
    if (text) node.textContent = text;
    return node;
  }

  // "popover" keeps our box on top of dialogs such as Gmail compose or LinkedIn posts
  function float(css, editor) {
    const node = el("div", "position:fixed;inset:auto;margin:0;border:0;overflow:visible;pointer-events:auto;z-index:2147483647;font:14px sans-serif;" + css);
    node.dataset.fixly = "";
    node.popover = "manual";
    node.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); }); // keep your cursor
    node.addEventListener("mouseenter", () => clearTimeout(closeTimer));
    node.addEventListener("mouseleave", () => (closeTimer = setTimeout(closePanel, 400)));
    (editor.closest("dialog,[role=dialog]") || document.documentElement).appendChild(node);
    node.showPopover();
    return node;
  }

  function closePanel() { panel?.remove(); panel = null; }
  function hideUI() { closePanel(); badge?.remove(); badge = null; }

  function anchorRect(editor) {
    if (isPlain(editor)) {
      const r = editor.getBoundingClientRect();
      const top = r.height > 60 ? r.bottom - 32 : r.top + (r.height - 26) / 2;
      return { right: r.right - 46, bottom: top - 4 }; // setBadge adds 14 and 4
    }
    const selection = editor.getRootNode().getSelection?.() || getSelection();
    let rect = selection.rangeCount ? selection.getRangeAt(0).getClientRects()[0] : null;
    if (!rect || !rect.height) {
      const n = selection.anchorNode;
      rect = (n?.nodeType === 3 ? n.parentElement : n)?.getBoundingClientRect?.();
    }
    return rect || editor.getBoundingClientRect();
  }

  function setBadge(editor, label, problem) {
    current = editor;
    message = problem;
    badgeLabel = label;
    closePanel();
    badge?.remove();
    const r = anchorRect(editor);
    badge = float("padding:0;background:none;width:26px;height:26px;cursor:pointer", editor);
    badge.style.left = Math.max(4, Math.min(r.right + 14, innerWidth - 40)) + "px";
    badge.style.top = Math.max(4, Math.min(r.bottom + 4, innerHeight - 34)) + "px";
    // the whole logo shows the state: red = mistakes, green = all fine, amber = problem, normal = checking
    const file = label === "✓" ? "state-green" : label === "!" ? "state-amber" : label === "…" ? "icon48" : "state-red";
    const img = el("img", "width:26px;height:26px;display:block;border-radius:7px;filter:drop-shadow(0 2px 5px #0008)");
    img.src = chrome.runtime.getURL("icons/" + file + ".png");
    img.alt = "Fixly";
    badge.append(img);
    if (file === "state-red") { // how many mistakes
      badge.append(el("span", "position:absolute;top:-7px;right:-9px;min-width:17px;padding:0 3px;box-sizing:border-box;border-radius:9px;background:#fff;box-shadow:0 1px 4px #0006;text-align:center;font:bold 10px/17px system-ui,sans-serif;color:#c62f35", label));
    }
    // open only on a real mouse move (not when the button appears under a resting mouse) or a click
    badge.addEventListener("mousemove", (e) => { if (e.movementX || e.movementY) openPanel(); });
    badge.addEventListener("click", (e) => { e.stopPropagation(); openPanel(); });
  }

  function ignore(word) {
    settings.dict = [...new Set([...settings.dict, word.toLowerCase().trim()])];
    chrome.storage.local.set({ dict: settings.dict });
    compute(current);
  }

  function openPanel() {
    if (panel || !badge) return;
    const list = marks.get(current) || [];
    const b = badge.getBoundingClientRect();
    panel = float("width:320px;max-height:310px;overflow:auto;padding:8px;border-radius:14px;background:#141416;border:1px solid #2a2b30;color:#ececee;box-shadow:0 12px 32px #000b;font:13px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;color-scheme:dark", current);
    panel.className = "fixly-scroll";
    let fade;
    panel.addEventListener("scroll", () => {
      panel.classList.add("fixly-scrolling");
      clearTimeout(fade);
      fade = setTimeout(() => panel?.classList.remove("fixly-scrolling"), 900);
    });
    panel.style.left = Math.max(4, Math.min(b.left, innerWidth - 340)) + "px";
    if (b.bottom + 320 < innerHeight) panel.style.top = b.bottom + 6 + "px";
    else panel.style.bottom = innerHeight - b.top + 6 + "px";

    const hover = (node, on, off) => {
      node.addEventListener("mouseenter", () => (node.style.background = on));
      node.addEventListener("mouseleave", () => (node.style.background = off));
    };
    const button = (css, onClick, ...kids) => {
      const node = el("div", "border-radius:10px;cursor:pointer;" + css);
      node.append(...kids);
      node.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
      return node;
    };
    const span = (text, css) => el("span", css, text);

    const head = el("div", "display:flex;align-items:center;gap:8px;padding:2px 6px 9px;margin-bottom:6px;border-bottom:1px solid #26282d");
    const logo = el("img", "width:18px;height:18px;border-radius:5px");
    logo.src = chrome.runtime.getURL("icons/icon48.png");
    head.append(logo, span("Fixly", "font-weight:700;letter-spacing:.3px"),
      span(list.length ? list.length + (list.length === 1 ? " suggestion" : " suggestions") : "", "margin-left:auto;color:#8b8d94;font-size:12px"));
    panel.appendChild(head);

    const note = (text, color) => panel.appendChild(el("div", "padding:8px 6px;color:" + color, text));
    if (message) return note(message, "#ececee");
    if (!list.length) {
      return badgeLabel === "…" ? note("Checking…", "#8b8d94") : note("✓  No mistakes found", "#34d399");
    }
    for (const m of list) {
      const row = el("div", "display:flex;gap:6px;margin-top:4px");
      const fixIt = button("flex:1;min-width:0;padding:9px 11px;background:#1c1d21;white-space:nowrap;overflow:hidden;text-overflow:ellipsis",
        () => fix(current, [m]),
        span(m.wrong, "color:#ff8a80;text-decoration:line-through;text-decoration-color:#ff5f5b88"),
        span("  →  ", "color:#6b6d75"),
        span(m.right || "(remove)", "color:#fff;font-weight:600"));
      const skip = button("padding:9px 11px;background:#1c1d21;color:#8b8d94;font-size:12px;display:flex;align-items:center",
        () => ignore(m.wrong), span("Ignore", ""));
      skip.title = "Never flag this again";
      hover(fixIt, "#25272c", "#1c1d21");
      skip.addEventListener("mouseenter", () => { skip.style.background = "#25272c"; skip.style.color = "#fff"; });
      skip.addEventListener("mouseleave", () => { skip.style.background = "#1c1d21"; skip.style.color = "#8b8d94"; });
      row.append(fixIt, skip);
      panel.appendChild(row);
    }
    if (list.length > 1) {
      const all = button("margin-top:8px;padding:10px;text-align:center;background:linear-gradient(135deg,#ff5f5b,#f2956f);color:#1a0f0e;font-weight:700",
        () => fix(current, list, true), span("Fix all", ""), span("   Alt+Shift+F", "font-weight:500;font-size:11px;opacity:.65"));
      all.addEventListener("mouseenter", () => (all.style.filter = "brightness(1.08)"));
      all.addEventListener("mouseleave", () => (all.style.filter = ""));
      panel.appendChild(all);
    }
  }

  // After fixing, update the saved results instead of asking the AI again
  function remapCache(before, chosen) {
    const touched = [];
    for (const c of chunkText(before.slice(0, MAX_TOTAL))) {
      const errors = cache.get(c.text);
      const mine = chosen.filter((m) => m.at >= c.start && m.end <= c.start + c.text.length);
      if (!errors || !mine.length) continue;
      let text = c.text;
      const rest = [...errors];
      for (const m of [...mine].reverse()) {
        text = text.slice(0, m.at - c.start) + m.right + text.slice(m.end - c.start);
        const i = rest.findIndex((e) => e.wrong === m.wrong && e.right === m.right);
        if (i >= 0) rest.splice(i, 1);
      }
      remember(text, rest);
      touched.push(text);
    }
    return touched;
  }

  // Fix from the end backwards so earlier positions stay correct
  async function fix(editor, chosen, verify = false, round = 1) {
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    closePanel();
    fixing = true;
    const before = read(editor).text;
    for (const mark of [...chosen].reverse()) {
      if (isPlain(editor)) {
        if (editor.value.slice(mark.at, mark.end) !== mark.wrong) continue;
        editor.focus();
        editor.setSelectionRange(mark.at, mark.end);
        if (!document.execCommand("insertText", false, mark.right)) {
          editor.setRangeText(mark.right, mark.at, mark.end, "end");
          editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }
        continue;
      }
      const range = toRange(read(editor).parts, mark.at, mark.end);
      if (range.toString() !== mark.wrong) continue;
      editor.focus();
      const selection = editor.getRootNode().getSelection?.() || getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      await wait(50); // lets editors like WhatsApp notice the selection
      document.execCommand("insertText", false, mark.right);
      await wait(80);
    }
    const touched = remapCache(before, chosen);
    fixing = false;
    marks.delete(editor);
    // after Fix all, ask the AI to look at the corrected text again, up to 3 rounds, because it often finds more
    if (verify) touched.forEach((t) => cache.delete(t));
    await check(editor).catch(console.warn);
    const next = marks.get(editor);
    if (verify && round < 3 && next?.length) fix(editor, next, true, round + 1);
  }

  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePanel(); }, true);

  // Alt+Shift+F
  chrome.runtime.onMessage.addListener((msg) => {
    const list = current && marks.get(current);
    if (msg.type === "fixAll" && list?.length) fix(current, list, true);
  });

  // clicking an underlined word also opens the box
  document.addEventListener("click", (event) => {
    if (event.composedPath().some((n) => n.dataset && "fixly" in n.dataset)) return;
    closePanel();
    const inside = (r) => event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
    for (const [editor, list] of marks) {
      if (isPlain(editor) && !inside(editor.getBoundingClientRect())) continue;
      const hit = list.some((m) => [...(m.range || m.node)?.getClientRects?.() ?? []].some(inside));
      if (hit) { current = editor; return badge ? openPanel() : null; }
    }
  }, true);

  addEventListener("scroll", (event) => {
    const t = event.target;
    if (panel?.contains(t)) return;
    // a text field or our own underline layer scrolling should not hide the button
    if (t instanceof HTMLElement && (isPlain(t) || "fixlyLayer" in t.dataset)) return placeOverlays();
    hideUI();
    placeOverlays();
  }, true);
  addEventListener("resize", placeOverlays);

  // settings changed in the popup
  chrome.storage.onChanged.addListener((changes) => {
    if (!Object.keys(DEFAULTS).some((k) => k in changes)) return;
    loadSettings().then(() => {
      if (!active()) return clearAll();
      for (const editor of [...marks.keys()]) compute(editor);
    });
  });
  addStyle(document);
  loadSettings();
})();
