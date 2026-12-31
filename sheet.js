// Narrow screens keep the read-only sheet. Wide screens borrow the page editor.
'use strict';
const CardSheet = (() => {
  const $ = s => document.querySelector(s);
  const sheet = $('#cardSheet'), band = $('#sheetBand'), body = $('#sheetBody');
  const title = $('#sheetTitle'), full = $('#sheetFull'), rows = $('#sheetRows');
  const wide = matchMedia('(min-width:900px) and (pointer:fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const returns = new Map();
  let page = null, id = '', drag = null, motion = null, entering = false;
  const busy = () => !!drag || !!motion || entering;

  function part(parent, name, text = '', tag = 'span') {
    const el = document.createElement(tag);
    el.className = name; el.textContent = text; parent.append(el);
    return el;
  }
  function children(parent) {
    return kids(parent).flatMap(it => it.title.trim() ? [it] : children(it.id));
  }
  function appendRows(container, list) {
    for (const it of list) {
      const sub = children(it.id), closed = isCollapsed(it);
      const row = part(container, 'sheet-row', '', 'div');
      if (sub.length) {
        const toggle = part(row, 'tog', closed ? '▸' : '▾', 'button');
        toggle.setAttribute('aria-expanded', String(!closed));
        toggle.setAttribute('aria-label', closed ? '展開' : '折りたたむ');
        toggle.onclick = () => { setCollapsed(it, !closed); refresh(); };
      } else part(row, 'tog');
      part(row, sub.length ? 'dot kids' : 'dot', '•');
      const box = part(row, 'box'), mark = part(row, 'mk');
      paint(part(row, 't', '', 'div'), it.title, {styled:false, refs:false});
      showResource(row, it);
      displayMarkers(it, row, box, mark, part(row, 'due'), part(row, 'el'));
      if (sub.length && !closed) appendRows(part(container, 'ch', '', 'div'), sub);
    }
  }
  function layout() {
    if (page == null || busy()) return;
    const top = $('#canvas').getBoundingClientRect().top;
    sheet.style.top = '50%';
    // As the sheet reaches the top, leave room for the outline's navigation.
    band.style.minHeight = 'max(0px, calc(100% - ' + (innerHeight - top) + 'px))';
    full.hidden = title.scrollHeight <= title.clientHeight + 1;
  }
  const readable = id => alive(items.get(id)) || !!dateFromId(id);
  function refresh() {
    const scroll = body.scrollTop;
    paint(title, id ? (items.get(id)?.title.trim() ? items.get(id).title : dateFromId(id) || '（無題）') : 'ホーム', {styled:false, refs:false, urls:false});
    showResource(band, id && items.get(id));
    full.replaceChildren(...Array.from(title.childNodes, n => n.cloneNode(true)));
    for (const tag of full.querySelectorAll('.tag')) onOutlineClick(tag, () => Search.tag(tag.textContent));
    rows.replaceChildren();
    appendRows(rows, children(id));
    layout();
    body.scrollTop = scroll;
  }
  function open(map, card) {
    if (busy() || !readable(card.dataset.id)) return;
    if (wide.matches) { SideEditor.open(map, card.dataset.id); return; }
    show(map, card.dataset.id);
    CanvasStage.reveal(card, sheet.getBoundingClientRect().top - 52);
  }
  function show(map, target, restored) {
    if (busy() || (target && !readable(target))) return;
    const scroll = restored?.scroll ?? (id === target ? body.scrollTop : 0);
    page = map; id = target;
    markCard(map, id);
    document.body.classList.add('reading');
    sheet.hidden = false;
    refresh();
    body.scrollTop = scroll;
  }
  function close() {
    if (SideEditor.active()) { SideEditor.close(); return; }
    if (page == null) return;
    motion?.cancel(); motion = drag = null; entering = false;
    const closingPage = page;
    page = null; id = '';
    sheet.hidden = true;
    document.body.classList.remove('reading');
    if (root === closingPage) CanvasStage.select(null);
    rows.replaceChildren();
    CanvasStage.releaseRender();
  }
  // Called after the destination list and breadcrumbs are in the DOM, before paint.
  function afterRender(map) {
    if (entering && root === id && map == null) {
      const offset = $('#list').getBoundingClientRect().top - body.getBoundingClientRect().top;
      outlineFrame.scrollTop = offset + body.scrollTop - (full.hidden ? 0 : full.offsetHeight + 12);
      close();
      return;
    }
    if (page != null && page !== map) close();
    if (map == null || busy()) return;
    const saved = returns.get(map);
    returns.delete(map);
    const target = page != null ? id : saved?.id;
    if (target == null) return;
    if (target && !readable(target)) close();
    else if (wide.matches) {
      close();
      SideEditor.open(map, target);
    } else show(map, target, saved);
  }
  function remember() {
    if (page != null) returns.set(page, {id, scroll:body.scrollTop});
  }
  function enter() {
    if ((id && !readable(id)) || root !== page) { close(); return; }
    entering = true;
    remember();
    enterOutline(id);
  }
  function settle(target) {
    const from = sheet.getBoundingClientRect().top;
    const finish = () => {
      motion = null;
      if (target === 0) enter();
      else if (target === 1) close();
      else { layout(); CanvasStage.releaseRender(); }
    };
    sheet.style.top = target * 100 + '%';
    if (reduced.matches || from === sheet.getBoundingClientRect().top) { finish(); return; }
    motion = sheet.animate([{top:from + 'px'}, {top:sheet.style.top}], {duration:220, easing:'ease-out'});
    motion.onfinish = finish;
  }

  band.onpointerdown = e => {
    if (wide.matches || busy() || e.button !== 0 || e.target.closest('button')) return;
    band.setPointerCapture(e.pointerId);
    drag = {pointer:e.pointerId, y:e.clientY, top:sheet.getBoundingClientRect().top, samples:[e]};
  };
  band.onpointermove = e => {
    if (drag?.pointer !== e.pointerId) return;
    const top = drag.top + e.clientY - drag.y;
    sheet.style.top = Math.max(0, Math.min(innerHeight, top)) + 'px';
    drag.samples.push(e);
    while (drag.samples.length > 1 && e.timeStamp - drag.samples[0].timeStamp > 90) drag.samples.shift();
  };
  function release(e) {
    if (drag?.pointer !== e.pointerId) return;
    const {y, top, samples} = drag;
    drag = null;
    const dy = e.clientY - y;
    if (e.type !== 'pointerup' || Math.abs(dy) < 6) { settle(.5); return; }
    // A stationary pointerup often arrives a frame after the last movement.
    const first = samples[0], last = samples.at(-1);
    const end = last.clientY === e.clientY && e.timeStamp - last.timeStamp < 40 ? last : e;
    const dt = end.timeStamp - first.timeStamp;
    const speed = dt > 0 && dt <= 110 ? (end.clientY - first.clientY) / dt : 0;
    const nearest = Math.max(0, Math.min(1, Math.round((top + dy) / innerHeight * 2) / 2));
    settle(Math.abs(speed) >= .4 ? (speed < 0 ? 0 : 1) : nearest);
  }
  band.onpointerup = band.onpointercancel = band.onlostpointercapture = release;
  $('#sheetEnter').onclick = () => { if (!busy()) settle(0); };
  $('#sheetClose').onclick = close;
  document.addEventListener('keydown', e => { if (!wide.matches && e.key === 'Escape' && !entering) close(); });
  new ResizeObserver(layout).observe($('#canvas'));
  window.addEventListener('resize', layout);
  return {remember, open, show, close, busy, afterRender, wide, target:() => id, hasReturn:map => returns.has(map)};
})();

// A link can point back to the canvas page itself, with no hash change.
function enterOutline(id, mode = 'outline') {
  if (id === root) {
    // Same URL, different view. Keep both entries traversable.
    history.replaceState({...history.state, viewMode:'canvas', mapVersion:47}, '');
    trail = [...trail, root];
    pushPage({indranoteTrail:trail, viewMode:mode, mapVersion:47}, id);
    render();
  } else { CanvasStage.choose(id, mode); location.hash = encodeURIComponent(id); }
}

// Find the enclosing card even when a link leads to a nested row.
function panelPathFor(map, id) {
  if (map === id) return [editableItem(id) || {id,title:dateFromId(id)}];
  const list = [];
  for (let it = editableItem(id); it; it = items.get(it.parent)) {
    list.unshift(it);
    if (it.parent === map) return list;
  }
  return [{id:'', title:'ホーム'}, ...list];
}
function markCard(map, id) {
  if (map === root) CanvasStage.select(id);
}

// The panel owns navigation only. The page still owns the URL and canvas.
const SideEditor = (() => {
  const panel = document.querySelector('#sideEditor');
  const divider = panel.querySelector('#divider');
  const wide = CardSheet.wide;
  let current = null, resizing = null;
  const returns = new Map();
  const active = () => !!current;
  const target = () => current?.id ?? Cards.target() ?? root;
  const valid = id => id === '' || !!dateFromId(id) || alive(editableItem(id));
  const editingTitle = id => !!id && target() === id && (!!current || !!Cards.target());

  function finish() {
    if (!current) return;
    if (pickerOpen) closePicker(false);
    if (cmd) closeCmd();
    if (focusId) flushText(focusId);
    if (panel.contains(document.activeElement)) document.activeElement.blur();
    if (creating?.id === current.id && !creating.inline) finishCard();
    focusId = homeEditId = null;
    showTb(false);
  }
  function open(map, id) {
    if (!valid(id) || !lsGet('in.rightSide',false)) return;
    finish();
    current = {map, id, stack:[], scroll:0};
    if (isDraft(id)) { focusId = id; focusOff = 0; }
    render();
    const card = $('.canvas-card.reading');
    if (card) CanvasStage.reveal(card, Infinity);
  }
  function visit(id) {
    if (Cards.target()) return Cards.visit(id);
    if (!current) { location.hash = encodeURIComponent(id); return; }
    if (!valid(id) || current.id === id) return;
    finish();
    current.stack.push(current.id);
    current.id = id;
    current.scroll = 0;
    render();
  }
  function previous() {
    finish();
    current.id = current.stack.pop();
    current.scroll = 0;
    render();
  }
  function detach() {
    finish();
    current = null;
    panel.hidden = true;
    document.body.classList.remove('edit-side');
    $('#panelTitle').replaceChildren();
    outlineFrame.prepend($('#viewBar'));
    $('#canvas').before(outlineFrame);
    $('#picker').before($('#tb'));
  }
  function follow(id) {
    if (!current || current.id === id) return false;
    finish();
    current = {map:root,id,stack:[],scroll:0};
    return true;
  }
  const toggle = document.querySelector('#rightSide');
  toggle.onclick = () => {
    if (current) return close();
    lsSet('in.rightSide',true);
    render();
  };
  function close() {
    lsSet('in.rightSide',false);
    returns.clear();
    detach();
    render();
  }
  function prepare(map) {
    if (current && current.map !== map) detach();
    toggle.hidden = !map || !wide.matches;
    toggle.setAttribute('aria-expanded',String(lsGet('in.rightSide',false)));
    if (toggle.hidden || !lsGet('in.rightSide',false)) return;
    if (!current && returns.has(map)) {
      current = returns.get(map);
      returns.delete(map);
    }
    current ||= {map,id:CanvasStage.selected(map),stack:[],scroll:0};
    current.stack = current.stack.filter(valid);
    if (!valid(current.id)) {
      finish();
      current.id = current.stack.pop() || map;
      current.scroll = 0;
    }
    if (panel.hidden) {
      outlineFrame.before($('#viewBar'));
      panel.append(outlineFrame, $('#tb'));
      panel.hidden = false;
      document.body.classList.add('edit-side');
      const preferred = lsGet('in.panelWidth', 420);
      if (Number.isFinite(preferred)) document.body.style.setProperty('--preferred', preferred + 'px');
    }
  }
  function draw() {
    if (!current) return;
    const it = editableItem(current.id) || (dateFromId(current.id) && {...blank(current.id),title:dateFromId(current.id)});
    const title = $('#panelTitle'), crumbs = $('#panelPath');
    if (it && dateOf(it)) {
      const row = document.createElement('div'); row.className = 'row';
      const text = document.createElement('div'); text.className = 't';
      paint(text, it.title);
      row.append(text);
      showResource(row, it);
      title.replaceChildren(row);
    } else title.replaceChildren(it ? node(it, true) : 'ホーム');
    crumbs.replaceChildren();
    for (const ancestor of panelPathFor(current.map, current.id)) {
      if (crumbs.childNodes.length) crumbs.append(' › ');
      const b = document.createElement('button');
      b.textContent = linkLabel(ancestor.title);
      b.onclick = () => visit(ancestor.id);
      crumbs.append(b);
    }
    crumbs.scrollLeft = crumbs.scrollWidth;
    $('#panelBack').hidden = !current.stack.length;
    $('#panelEnter').disabled = isDraft(current.id);
    if (current.mark !== current.id) {
      markCard(current.map, current.id);
      current.mark = current.id;
    }
    layout();
  }
  function scroll(fallback) {
    if (current?.scroll == null) return fallback;
    const top = current.scroll;
    delete current.scroll;
    return top;
  }
  panel.querySelector('#panelClose').onclick = close;
  panel.querySelector('#panelBack').onclick = previous;
  function rememberPanel() {
    if (!current) return;
    const scroll = outlineFrame.scrollTop;
    finish();
    returns.set(current.map, {...current, scroll});
  }
  panel.querySelector('#panelEnter').onclick = () => {
    rememberPanel();
    enterOutline(current.id);
  };
  function restoreMap(id) {
    if (returns.has(id) || CardSheet.hasReturn(id)) CanvasStage.choose(id, 'canvas');
  }
  let composing = null;
  document.addEventListener('compositionstart', e => { composing = e.target; }, true);
  document.addEventListener('compositionend', () => { composing = null; }, true);
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || composing === e.target) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z') {
      // Cards owns its enlarged editor in the window capture phase.
      if (Cards.target() || root === Cards.page || !$('#login').hidden ||
          Search.isOpen() || Tasks.picking() || StatusMenu.active() ||
          pickerOpen || e.target.closest('input, textarea, select, #memo')) return;
      e.preventDefault();
      if (cmd) closeCmd();
      doAction(e.shiftKey ? 'redo' : 'undo');
    }
    if (!current || e.key !== 'Escape') return;
    e.preventDefault();
    if (pickerOpen) closePicker(true);
    else if (cmd) closeCmd();
    else if (document.activeElement.closest('.t, #tb')) finish();
  });
  const maxWidth = () => innerWidth - $('#canvas').getBoundingClientRect().left - 360;
  function layout() {
    if (!current) return;
    panel.style.top = $('#canvas').getBoundingClientRect().top + 'px';
    divider.setAttribute('aria-valuemax', maxWidth());
    divider.setAttribute('aria-valuenow', panel.offsetWidth);
  }
  function resize(width) {
    document.body.style.setProperty('--preferred', width + 'px');
    lsSet('in.panelWidth', width);
    layout();
  }
  divider.onpointerdown = e => {
    if (e.button !== 0) return;
    e.preventDefault();
    divider.focus({preventScroll:true});
    divider.setPointerCapture(e.pointerId);
    resizing = {id:e.pointerId, start:e.clientX, width:panel.offsetWidth};
  };
  divider.onpointermove = e => {
    if (resizing?.id !== e.pointerId) return;
    resize(Math.min(maxWidth(), Math.max(320, resizing.width + resizing.start - e.clientX)));
  };
  divider.onlostpointercapture = () => { resizing = null; };
  divider.ondblclick = () => resize(420);
  divider.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    resize(Math.min(maxWidth(), Math.max(320, panel.offsetWidth + (e.key === 'ArrowLeft' ? 10 : -10))));
  };
  new ResizeObserver(layout).observe(document.querySelector('#canvas'));
  wide.addEventListener('change', () => {
    if (current && !wide.matches) {
      const {id, map} = current;
      detach();
      render();
      CardSheet.show(map, id);
    } else if (wide.matches && !$('#cardSheet').hidden) {
      const id = CardSheet.target();
      CardSheet.close();
      render();
      if (id) CanvasStage.select(id);
    } else render();
  });
  return {follow, active, target, editingTitle, finish, open, close, visit, prepare, draw, scroll, restoreMap, rememberPanel};
})();
