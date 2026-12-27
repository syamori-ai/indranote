// Pinned rows and the left sidebar. A pin is only a shortcut: the row itself is never changed.
// Pins live in their own sheet ("Pins"), so reordering them never rewrites a row of Items.
// That sheet is only ever added to: each change is a new line, and the newest line of an item counts.
// So a change that arrives late can never overwrite a newer one from another device.
'use strict';
const Pins = (() => {
  const $ = s => document.querySelector(s); // this file is read before app.js
  const HOLD_MS = 400, SLOP = 8, EDGE = 44;
  const pins = new Map();             // itemId -> { itemId, order, updatedAt, deletedAt }
  let dirty = new Set(), editing = false, overlayOpen = false, press = null, drag = null, redraw = false, raf = 0, skipClick = false, missed = false;
  const wide = matchMedia('(min-width:900px) and (pointer:fine)');
  const side = $('#side'), list = $('#sideList'), shade = $('#sideShade'), btn = $('#btnSide'), btnEdit = $('#sideEdit');

  // ---------- data ----------
  function load() {
    onOutlineClick($('#sideTasks'), () => { if (!wide.matches) setOpen(false); Tasks.open(); });
    for (const p of lsGet('in.pins', [])) pins.set(p.itemId, p);
    dirty = new Set(lsGet('in.pinDirty', []));
  }
  function persist() { lsSet('in.pins', [...pins.values()]); lsSet('in.pinDirty', [...dirty]); }
  const active = p => !!p && !p.deletedAt;
  const has = id => active(pins.get(id));
  const sorted = () => [...pins.values()].filter(active).sort((a, b) => num(a.order) - num(b.order) || (a.itemId < b.itemId ? -1 : 1));
  const shown = () => sorted().filter(p => alive(items.get(p.itemId))); // a trashed row keeps its place here
  function put(itemId, change) {
    const prior = pins.get(itemId), known = Date.parse(prior?.updatedAt) || 0;
    const updatedAt = new Date(Math.max(Date.now(), known + 1)).toISOString(); // always newer than the version it replaces
    pins.set(itemId, { itemId, order: '1', deletedAt: '', ...prior, ...change, updatedAt });
    dirty.add(itemId); persist(); scheduleSync();
  }
  function add(id) { // the fraction keeps two devices that pin at the same time from using the same number
    const last = sorted().at(-1); put(id, { order: String((last ? num(last.order) + 1 : 1) + Math.floor(Math.random() * 1e6) / 2e6), deletedAt: '' });
  }
  function remove(id) {
    if (!has(id)) return;
    put(id, { deletedAt: nowIso() }); draw();
    toast('ピン留めを外しました', '元に戻す', () => { put(id, { deletedAt: '' }); draw(); });
  }
  function toggle(id) {
    if (has(id)) { remove(id); return; }
    const it = items.get(id);
    if (!alive(it) || !it.title.trim()) { toast('名前のない行は、ピン留めできません'); return; }
    add(id); draw(); toast('ピン留めしました');
  }
  function place(id, prevId, nextId) { // between two shown pins; only the moved pin is rewritten
    const prev = pins.get(prevId), next = pins.get(nextId);
    if (!prev && !next) return;
    const low = prev ? num(prev.order) : num(next.order) - 2, high = next ? num(next.order) : num(prev.order) + 2;
    const middle = (low + high) / 2;
    if (middle > low && middle < high) { put(id, { order: String(middle) }); return; }
    const all = sorted().map(p => p.itemId).filter(x => x !== id); // no room left between the two: number them again
    all.splice(prev ? all.indexOf(prevId) + 1 : all.indexOf(nextId), 0, id);
    all.forEach((x, i) => { if (num(pins.get(x).order) !== i + 1) put(x, { order: String(i + 1) }); });
  }
  function step(id, by) {
    const ids = shown().map(p => p.itemId), i = ids.indexOf(id), j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    ids.splice(i, 1); ids.splice(j, 0, id); place(id, ids[j - 1], ids[j + 1]); draw();
  }

  // ---------- sheet ----------
  const fromRow = r => ({ itemId: String(r[0] || ''), order: String(r[1] || ''), updatedAt: String(r[2] || ''), deletedAt: String(r[3] || '') });
  const toRow = p => [p.itemId, p.order, p.updatedAt, p.deletedAt];
  const key = p => p.updatedAt + ' ' + p.deletedAt + ' ' + p.order; // same time on two devices: every device picks the same one
  // Never wait for the finger here: the notes share this sync, and the end of a touch is not always reported.
  // While an item is held, the list on the screen must stay true, so what was read is left out and read again later.
  async function sync() {
    const j = await api('/values/' + encodeURIComponent('Pins!A2:D'), { method: 'GET' });
    const remote = new Map();
    for (const r of j.values || []) {
      const p = fromRow(r), prior = remote.get(p.itemId);
      if (p.itemId && (!prior || key(p) > key(prior))) remote.set(p.itemId, p);
    }
    if (drag || press) missed = true;
    else {
      for (const [id, p] of remote) {
        const local = pins.get(id);
        if (local && key(local) > key(p)) { dirty.add(id); continue; }
        pins.set(id, p); dirty.delete(id);
      }
      persist(); draw(); // at once, so the list never shows an older order than the one kept here
    }
    const sent = new Map([...dirty].filter(id => pins.has(id)).map(id => [id, pins.get(id)]));
    if (sent.size) await api('/values/' + encodeURIComponent('Pins!A1') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: [...sent.values()].map(toRow) }) });
    for (const [id, p] of sent) if (pins.get(id) === p) dirty.delete(id); // not changed again meanwhile
    persist();
  }

  // ---------- sidebar ----------
  const isOpen = () => wide.matches ? lsGet('in.side', true) : overlayOpen;
  function setOpen(open) {
    if (wide.matches) lsSet('in.side', open);
    else {
      overlayOpen = open;
      if (open) { if (pickerOpen) closePicker(false); if (cmd) closeCmd(); document.activeElement?.blur(); showTb(false); leaveRow(); }
    }
    if (!open) editing = false;
    draw();
  }
  function leaveRow() { // otherwise the next redraw would put the caret back into the row behind the sidebar
    setTimeout(() => { if (!document.activeElement?.classList.contains('t')) focusId = null; }, 0);
  }
  const plain = text => plainTitle(text || '').replace(REF, (m, a, b) => { const it = items.get(a || b); return alive(it) ? plainTitle(it.title) || '（無題）' : '（削除済み）'; }).replace(/\s+/g, ' ').trim() || '（無題）';
  function where(it) {
    const path = []; let p = items.get(it.parent);
    while (p && path.length < 20) { path.unshift(plain(p.title)); p = items.get(p.parent); }
    return path.join(' › ') || 'ホーム';
  }
  function control(label, name, act, off) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.dataset.act = name; b.disabled = !!off;
    b.onclick = act; return b;
  }
  function entry(p, i, all) {
    const it = items.get(p.itemId), li = document.createElement('li'); li.dataset.pin = p.itemId;
    const open = document.createElement('button'); open.type = 'button'; open.className = 'go';
    const name = document.createElement('b'), sub = document.createElement('small');
    name.textContent = plain(it.title); sub.textContent = where(it); open.append(name, sub);
    if (root === p.itemId) open.setAttribute('aria-current', 'page');
    open.onclick = () => { if (editing) return; if (!wide.matches) setOpen(false); location.hash = encodeURIComponent(p.itemId); };
    li.append(open);
    if (editing) {
      const up = control('↑', 'up', () => step(p.itemId, -1), i === 0), down = control('↓', 'down', () => step(p.itemId, 1), i === all.length - 1), off = control('外す', 'off', () => remove(p.itemId));
      up.setAttribute('aria-label', name.textContent + ' を上へ'); down.setAttribute('aria-label', name.textContent + ' を下へ'); off.setAttribute('aria-label', name.textContent + ' のピン留めを外す');
      li.append(up, down, off);
    }
    return li;
  }
  function draw() {
    if (drag || press) { redraw = true; return; } // do not replace an item under the finger
    const usable = $('#login').hidden, open = usable && isOpen();
    btn.hidden = !usable; btn.setAttribute('aria-expanded', String(open));
    side.hidden = !open; shade.hidden = !open || wide.matches;
    document.body.classList.toggle('side-dock', open && wide.matches);
    if (!open) return;
    const all = shown(); if (!all.length) editing = false;
    btnEdit.hidden = !all.length; btnEdit.textContent = editing ? '完了' : '編集'; btnEdit.setAttribute('aria-pressed', String(editing));
    $('#sideEmpty').hidden = !!all.length;
    const had = list.contains(document.activeElement) && document.activeElement, id = had && had.closest('li').dataset.pin, act = had && had.dataset.act;
    const top = list.scrollTop;
    list.replaceChildren(...all.map(entry)); list.scrollTop = top;
    if (id) { // keep the keyboard position after ↑ or ↓
      const li = [...list.children].find(x => x.dataset.pin === id);
      (li?.querySelector('[data-act="' + act + '"]:not(:disabled)') || li?.querySelector('.go'))?.focus();
    }
  }
  function changed() { if (!raf && !side.hidden) raf = requestAnimationFrame(() => { raf = 0; draw(); }); } // a row was edited

  // ---------- reorder by holding an item (touch) or dragging it (mouse) ----------
  function catchUp() { // read what was left out while an item was held; after the click, which may open the item
    if (missed) setTimeout(() => { if (missed && !drag && !press) { missed = false; window.sync(); } }, 400);
  }
  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer); press = null; catchUp();
    if (redraw) setTimeout(() => { if (redraw && !press && !drag) { redraw = false; draw(); } }, 350); // after the click
  }
  function lift() {
    const p = press; press = null; if (!p || !p.li.isConnected) return;
    clearTimeout(p.timer);
    drag = { id: p.id, li: p.li, pointerId: p.pointerId, y: p.y, grab: p.y - p.li.getBoundingClientRect().top, moved: false, raf: 0 };
    p.li.classList.add('lift'); list.classList.add('sorting'); follow();
  }
  function follow() {
    const d = drag, box = list.getBoundingClientRect(); if (!d) return;
    const speed = d.y < box.top + EDGE ? -6 : d.y > box.bottom - EDGE ? 6 : 0; // scroll a long list near its ends
    if (speed) list.scrollTop += speed;
    d.li.style.transform = '';
    const height = d.li.offsetHeight, want = d.y - d.grab, middle = want + height / 2;
    // The neighbours move around the lifted item, so it never leaves the page and keeps receiving the touch.
    for (let n = d.li.previousElementSibling; n; n = d.li.previousElementSibling) { const r = n.getBoundingClientRect(); if (middle >= r.top + r.height / 2) break; d.li.after(n); d.moved = true; }
    for (let n = d.li.nextElementSibling; n; n = d.li.nextElementSibling) { const r = n.getBoundingClientRect(); if (middle <= r.top + r.height / 2) break; d.li.before(n); d.moved = true; }
    d.li.style.transform = 'translateY(' + (want - d.li.getBoundingClientRect().top) + 'px)';
    d.raf = requestAnimationFrame(follow);
  }
  function drop(keep) {
    const d = drag; if (!d) return;
    cancelAnimationFrame(d.raf); drag = null; redraw = false;
    d.li.classList.remove('lift'); d.li.style.transform = ''; list.classList.remove('sorting');
    if (keep && d.moved) {
      const ids = [...list.children].map(x => x.dataset.pin).filter(has), i = ids.indexOf(d.id);
      if (i >= 0 && ids.join() !== shown().map(p => p.itemId).join()) place(d.id, ids[i - 1], ids[i + 1]);
    }
    draw(); catchUp();
  }
  function letGo() { cancelPress(); drop(false); } // the end was not reported: put the item back where it was
  document.addEventListener('pointerdown', e => { if (e.isPrimary) letGo(); }, true); // a new touch: the old one is over
  window.addEventListener('blur', letGo);
  window.addEventListener('pagehide', letGo);
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
  list.addEventListener('pointerdown', e => {
    skipClick = false;
    const li = e.target.closest('li'); if (!li || !e.target.closest('.go') || e.button || !e.isPrimary || drag) return;
    cancelPress();
    press = { id: li.dataset.pin, li, pointerId: e.pointerId, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse', timer: 0 };
    if (!press.mouse) press.timer = setTimeout(lift, HOLD_MS);
  });
  document.addEventListener('pointermove', e => {
    if (e.pointerType === 'mouse' && !(e.buttons & 1) && (drag || press)?.pointerId === e.pointerId) { letGo(); return; } // released elsewhere
    if (drag && e.pointerId === drag.pointerId) { drag.y = e.clientY; return; }
    if (!press || e.pointerId !== press.pointerId || Math.hypot(e.clientX - press.x, e.clientY - press.y) < SLOP) return;
    if (press.mouse) { lift(); if (drag) drag.y = e.clientY; } else cancelPress(); // a moving finger is a scroll
  });
  document.addEventListener('pointerup', e => {
    if (press && e.pointerId === press.pointerId) cancelPress();
    if (drag && e.pointerId === drag.pointerId) { drag.y = e.clientY; cancelAnimationFrame(drag.raf); follow(); skipClick = true; setTimeout(() => { skipClick = false; }, 350); drop(true); }
  });
  document.addEventListener('pointercancel', e => {
    if (press && e.pointerId === press.pointerId) cancelPress();
    if (drag && e.pointerId === drag.pointerId) drop(false);
  });
  list.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false }); // no scrolling while an item is lifted
  list.addEventListener('contextmenu', e => { if (drag || press) e.preventDefault(); });
  list.addEventListener('dragstart', e => e.preventDefault());
  list.addEventListener('click', e => { if (skipClick) { skipClick = false; e.preventDefault(); e.stopPropagation(); } }, true);

  side.addEventListener('pointerdown', leaveRow); side.addEventListener('focusin', leaveRow);
  btn.onclick = () => setOpen(!isOpen());
  shade.onclick = () => setOpen(false);
  btnEdit.onclick = () => { editing = !editing; draw(); };
  wide.addEventListener('change', () => { overlayOpen = false; draw(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && overlayOpen && !wide.matches) { setOpen(false); btn.focus(); } });
  return { plain, load, has, toggle, sync, draw, changed, unsent: () => dirty.size };
})();
