// Stage 1 canvas. All storage and sheet access remain in app.js's Store.
'use strict';
const CanvasStage = (() => {
  const GAP = 16, WIDTH = 200, MIN_W = 120, MIN_H = 48;
  const pointers = new Map();
  let mapId = '', viewport, world, view, drag = null, pinch = null, safari = null, deferred = false;
  let views;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const zoom = n => clamp(n, .25, 2);
  const getViews = () => views || (views = lsGet('in.view', {}));
  const mode = id => getViews()[id]?.mode === 'canvas' ? 'canvas' : 'outline';
  function remember() {
    if (!view) return;
    getViews()[mapId] = {mode: 'canvas', x: view.x, y: view.y, scale: view.scale};
    lsSet('in.view', getViews());
  }
  function choose(id, next) {
    const old = getViews()[id] || {};
    getViews()[id] = {...old, mode: next};
    lsSet('in.view', getViews());
  }
  function busy() { return pointers.size > 0 || !!safari || CardSheet.busy(); }
  function requestRender() {
    if (busy()) { deferred = true; return; }
    // A sync must never tear down an active contenteditable (including IME).
    const panel = SideEditor.active();
    const missing = panel && SideEditor.target() && !alive(editableItem(SideEditor.target()));
    if (creating && !panel && !viewport.hidden) {
      draw(mapId);
      return;
    }
    if (!missing && (document.activeElement?.classList.contains('t') || (panel && (pickerOpen || cmd)))) {
      if (panel) scheduleCards();
      return;
    }
    if (panel) focusId = null;
    render();
  }
  function releaseRender() { if (!busy() && deferred) { deferred = false; requestRender(); } }
  function apply() {
    world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')';
    layer.style.transform = world.style.transform;
    if (layer.scale !== view.scale) {
      layer.scale = view.scale;
      marker.setAttribute('markerWidth', 8/view.scale);
      marker.setAttribute('markerHeight', 8/view.scale);
      viewport.style.setProperty('--inverse', 1/view.scale);
      viewport.classList.toggle('tiny', view.scale < .4);
    }
    if (selected) deselect();
    viewport.style.setProperty('--handle', (44 / view.scale) + 'px');
    viewport.style.setProperty('--grip', (12 / view.scale) + 'px');
  }
  function layoutViewport() {
    if (!viewport || viewport.hidden) return;
    const bar = document.querySelector('#viewBar');
    viewport.style.top = (bar.hidden ? document.querySelector('header') : bar).getBoundingClientRect().bottom + 'px';
  }
  function visibleChildren(id, index = Tasks.indexRows().children, edit) {
    return (index.get(id) || []).map(it => it.id === edit?.id ? edit : it)
      .filter(it => it.title.trim() || index.has(it.id));
  }
  function liveRow(id) {
    const row = items.get(id);
    return alive(row) && !Tasks.inTrash(row) ? row : null;
  }
  // Keep label offsets in the displayed string, including after whitespace folding.
  function caption(it, small = false) {
    const title = it.title.trim() ? plainTitle(it.title) : '（無題）';
    const targets = new Set(links(title).map(link => link.start));
    let text = '', pos = 0;
    const spans = [];
    function append(value) {
      if (small) value = value.replace(/\s+/g, ' ').replace(/^ /, !text || text.endsWith(' ') ? '' : ' ');
      text += value;
    }
    for (const match of title.matchAll(REF)) {
      append(title.slice(pos, match.index));
      const id = match[1] || match[2], ref = items.get(id), start = text.length;
      append(alive(ref) ? linkLabel(ref.title) : '（削除済み）');
      if (targets.has(match.index) && liveRow(id))
        spans.push({start, end:text.length, id, source:it.id});
      pos = match.index + match[0].length;
    }
    append(title.slice(pos));
    return {text:small ? text.trimEnd() : text, spans};
  }
  function paintCaption(node, {text, spans}, limit = text.length) {
    let pos = 0;
    if (!spans.length) { node.textContent = text.slice(0, limit) + (limit < text.length ? '…' : ''); return; }
    node.replaceChildren();
    for (const span of spans) {
      if (span.start >= limit) break;
      const link = document.createElement('span');
      link.className = 'canvas-link';
      link.dataset.target = span.id;
      link.dataset.source = span.source;
      link.textContent = text.slice(span.start, Math.min(limit, span.end));
      node.append(text.slice(pos, span.start), link);
      pos = span.end;
    }
    node.append(text.slice(pos, limit), limit < text.length ? '…' : '');
  }
  // Derived only from the currently visible rows. Keep source offsets intact.
  let shown = new Map(), selected, layer, marker, removeButton;
  const adjacent = new Map();
  function links(title) {
    const result = [];
    if (!title.includes('[[')) return result;
    // titleParts splits references before URLs. Protect literal brackets in URLs.
    const urls = [];
    let pos = 0;
    for (const part of webParts(title)) {
      if (part.kind === 'web') urls.push([pos, pos + part.raw.length]);
      pos += part.raw.length;
    }
    pos = 0;
    for (const part of titleParts(title)) {
      const start = pos;
      pos += part.raw.length;
      if (part.kind === 'lnk' && !urls.some(([a,b]) => a <= start && start < b))
        result.push({id:part.id, start, end:pos});
    }
    let end = title.length;
    for (let i = result.length - 1; i >= 0; i--) {
      const link = result[i];
      if (title.slice(link.end, end).trim()) break;
      link.tail = true;
      end = link.start;
    }
    return result;
  }
  function rewrite(title, parts, matches, label = '') {
    let result = '', pos = 0;
    for (const link of parts) {
      if (!matches(link.id)) continue;
      const space = link.tail && title[link.start-1] === ' ' ? 1 : 0;
      result += title.slice(pos, link.start - space);
      if (!link.tail) result += label;
      pos = link.end;
    }
    return result + title.slice(pos);
  }
  function cardTitle(it) {
    const parts = links(it.title);
    const short = rewrite(it.title, parts.filter(p => p.tail),
      id => id !== it.id && shown.has(id) && !divider(shown.get(id).title));
    return short.trim() || !parts.length ? caption({...it,title:short}) : caption(it);
  }
  // Keep rows with any additional data, including fields not shown on cards.
  const basicFields = new Set(['id','parent','order','title','createdAt','updatedAt']);
  function bareLink(row, target, children) {
    return row.title.trim() === '[[' + target + ']]' && !children.has(row.id) &&
      Object.entries(row).every(([key,value]) => basicFields.has(key) || value == null || value === '');
  }
  function changeLine(a, b, removing) {
    if (a === b || mapId !== root || hashRoot() !== root) return;
    SideEditor.finish();
    // A pull can replace either row during pointer capture.
    const from = items.get(a), to = items.get(b);
    if (![from,to].every(it => alive(it) && it.parent === mapId && !divider(it.title) && shown.has(it.id))) return;
    const {children} = Tasks.indexRows();
    const sources = card => [card, ...(children.get(card.id) || [])];
    if (removing) {
      // Resolve both labels before rewriting either end.
      const changes = [];
      for (const [card,other] of [[from,to],[to,from]]) {
        const label = linkLabel(other.title);
        for (const row of sources(card)) {
          const parts = links(row.title);
          if (!parts.some(p => p.id === other.id)) continue;
          if (row !== card && bareLink(row, other.id, children)) {
            changes.push([row, {deletedAt:nowIso()}]);
          } else {
            const title = rewrite(row.title, parts, id => id === other.id, label);
            changes.push([row, {title:title.trim() ? title : label}]);
          }
        }
      }
      if (!changes.length) return;
      act(() => {
        for (const [row,patch] of changes) {
          touch(row);
          Object.assign(row, patch);
          save(row);
        }
      });
    } else {
      if (sources(from).some(row => links(row.title).some(p => p.id === b))) {
        toast('もうつながっています');
        return;
      }
      const last = children.get(a)?.at(-1);
      const row = blank(newId());
      row.parent = a;
      row.order = String(last ? num(last.order) + 1 : 1);
      row.title = '[[' + b + ']]';
      act(() => { touch(row); save(row); });
    }
    render();
    toast(removing ? '線を消しました' : 'つなぎました', '元に戻す', undo);
  }
  function svg(name, attrs, parent = layer) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    parent.append(node);
    return node;
  }
  function center(card) {
    const w = card.offsetWidth/2, h = card.offsetHeight/2;
    return {x:parseFloat(card.style.left)+w, y:parseFloat(card.style.top)+h, w,h};
  }
  function route(edge) {
    const a = center(edge.from), b = center(edge.to);
    const dx = b.x-a.x, dy = b.y-a.y;
    const horizontal = Math.abs(dx)-a.w-b.w >= Math.abs(dy)-a.h-b.h;
    const x = horizontal ? Math.sign(dx) : 0, y = horizontal ? 0 : Math.sign(dy);
    const u = a.x+x*a.w, v = a.y+y*a.h, s = b.x-x*b.w, t = b.y-y*b.h;
    const k = Math.max(6, Math.hypot(s-u,t-v)*.4);
    const d = 'M'+u+' '+v+' C'+[u+x*k,v+y*k,s-x*k,t-y*k,s,t].join(' ');
    edge.path.setAttribute('d',d);
    edge.hit.setAttribute('d',d);
  }
  function deselect() {
    selected?.path.classList.remove('chosen');
    selected = null;
    removeButton.hidden = true;
  }
  function select(edge, p) {
    selected = edge;
    edge.path.classList.add('chosen');
    removeButton.hidden = false;
    removeButton.style.left = clamp(p.x-45, 0, viewport.clientWidth-removeButton.offsetWidth)+'px';
    // Never open under the finger: the click of the same tap would remove the line.
    removeButton.style.top = (p.y < 60 ? p.y+18 : p.y-54)+'px';
    suppressClick = true;
  }
  function drawLines() {
    deselect();
    adjacent.clear();
    layer.replaceChildren(marker);
    const cards = new Map([...world.querySelectorAll('.canvas-card')].map(c => [c.dataset.id,c]));
    const pairs = new Map();
    for (const [id,from] of cards) {
      adjacent.set(id, new Set());
      if (from.classList.contains('divider')) continue;
      for (const b of from._targets) {
        const to = cards.get(b);
        if (!to || to === from || to.classList.contains('divider')) continue;
        const key = [id,b].sort().join('/');
        const edge = pairs.get(key);
        if (edge) {
          if (edge.from !== from) edge.path.setAttribute('marker-start','url(#lineArrow)');
          continue;
        }
        const path = svg('path', {class:'wire','marker-end':'url(#lineArrow)'});
        const hit = svg('path', {class:'wire-hit'});
        hit.edge = {from,to,path,hit};
        pairs.set(key, hit.edge);
      }
    }
    for (const edge of pairs.values()) {
      for (const c of [edge.from,edge.to]) adjacent.get(c.dataset.id).add(edge);
      route(edge);
    }
  }
  function cancelLine() {
    if (!drag?.wire) return;
    drag.target?.classList.remove('destination');
    drag.wire.remove();
    document.body.classList.remove('connecting');
    drag = null;
  }
  function follow(e,p) {
    const hit = document.elementFromPoint(e.clientX,e.clientY);
    let card = hit?.closest('.canvas-card');
    if (card && hit.closest('.port')) {
      const r = card.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) card = null;
    }
    drag.target?.classList.remove('destination');
    drag.target = card && card !== drag.source && !card.classList.contains('divider') ? card : null;
    drag.target?.classList.add('destination');
    drag.wire.setAttribute('d','M'+drag.anchor+' L'+[(p.x-view.x)/view.scale,(p.y-view.y)/view.scale]);
  }
  function sizeCard(card, p) {
    card.style.width = (p.w ?? WIDTH) + 'px';
    card.style.height = p.h == null ? '' : p.h + 'px';
    const tx = card.querySelector('.canvas-title');
    card.querySelector('.canvas-children')?.remove();
    const inline = card.querySelector('.canvas-inline');
    if (inline) inline.hidden = false;
    paintCaption(tx, card._caption);
    card.classList.toggle('canvas-sized', p.h != null);
    if (p.h != null && inline && !card.classList.contains('divider')) {
      const available = tx.clientHeight;
      tx.style.flex = 'none';
      const lines = Math.min(3, inline.children.length, Math.floor((available - tx.scrollHeight - 2) / 14));
      tx.style.flex = '';
      if (lines > 0) {
        inline.hidden = true;
        const list = document.createElement('div');
        list.className = 'canvas-children';
        for (let i = 0; i < lines; i++) {
          const line = document.createElement('div');
          line.append(inline.children[i].cloneNode(true));
          if (i === lines - 1 && inline.children.length > lines) {
            const rest = document.createElement('span');
            rest.className = 'canvas-rest';
            rest.textContent = 'ほか' + (inline.children.length - lines) + '件';
            line.prepend(rest);
          }
          list.append(line);
        }
        card.querySelector('.canvas-meta').after(list);
      }
    }
    if (p.h != null && tx.scrollHeight > tx.clientHeight) {
      const chars = Array.from(card._caption.text);
      let lo = 0, hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        tx.textContent = chars.slice(0, mid).join('') + '…';
        if (tx.scrollHeight <= tx.clientHeight) lo = mid; else hi = mid - 1;
      }
      paintCaption(tx, card._caption, chars.slice(0, lo).join('').length);
    }
  }
  function positionCard(card, p) {
    card.style.left = p.x + 'px'; card.style.top = p.y + 'px';
  }
  function cardFor(it, index) {
    const c = document.createElement('div'); c.className = 'canvas-card'; c.dataset.id = it.id;
    c.setAttribute('role', 'button'); c.tabIndex = 0;
    c.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); CardSheet.open(mapId, c); } });
    fillCard(c, it, visibleChildren(it.id, index));
    return c;
  }
  function fillCard(c, it, children) {
    showColor(c, it);
    c.classList.toggle('divider', divider(it.title));
    const s = state(it), meta = document.createElement('div'); meta.className = 'canvas-meta';
    if (s !== 'none') {
      const label = StatusMenu.label(it);
      const m = document.createElement('span'); m.className = 'canvas-mark';
      const box = document.createElement('span');
      box.className = 'canvas-box';
      box.textContent = s === 'done' ? '☑' : s === 'cancel' ? '×' : '□';
      const name = document.createElement('span');
      name.textContent = label;
      m.append(box, name);
      meta.append(m);
    }
    if (it.due && s !== 'done') { const d = document.createElement('span'); d.className = 'canvas-due'; d.textContent = it.due.slice(5).replace('-', '/'); meta.append(d); }
    if (children.length) {
      const count = document.createElement('span');
      count.className = 'canvas-count';
      const inline = document.createElement('span');
      inline.className = 'canvas-inline';
      for (const child of children) {
        if (!child.title.trim() || divider(child.title)) continue;
        const name = document.createElement('span');
        paintCaption(name, caption(child, true));
        if (!name.textContent) continue;
        if (['done','cancel'].includes(state(child))) name.className = 'canvas-strike';
        inline.append(inline.childElementCount ? '・' : '', name);
      }
      count.append(inline);
      if (inline.childElementCount) meta.append(count);
    }
    const t = document.createElement('div'); t.className = 'canvas-title';
    if (s === 'done' || s === 'cancel') t.classList.add('canvas-strike');
    c._targets = new Set();
    for (const row of [it, ...children]) {
      for (const link of links(row.title)) c._targets.add(link.id);
    }
    c._caption = cardTitle(it); c.setAttribute('aria-label', c._caption.text || '区切り線');
    const h = document.createElement('span'); h.className = 'canvas-handle'; h.setAttribute('aria-hidden', 'true');
    c.replaceChildren(t, meta, h);
    if (!divider(it.title)) {
      for (const side of ['top','right','bottom','left']) {
        const port = document.createElement('span');
        port.className = 'port ' + side;
        port.setAttribute('aria-hidden','true');
        c.append(port);
      }
    }
  }
  // Patch card contents only. Keep pointer capture, stacking and the viewport intact.
  function preview(id, title) {
    const edit = editableItem(id);
    if (!edit || !view) return;
    for (const card of world.children) {
      if (card === previewBox) continue;
      const it = items.get(card.dataset.id);
      if (it.id !== id && it.id !== edit.parent) continue;
      const changed = {...edit, title};
      const children = visibleChildren(it.id, undefined, changed);
      if (it.id === edit.parent && isDraft(id) && title.trim()) {
        if (draftFirst) children.unshift(changed); else children.push(changed);
      }
      fillCard(card, it.id === id ? changed : it, children);
      sizeCard(card, placementOf(it.id));
    }
    drawLines();
  }
  // Structural actions call render synchronously. Coalesce other saves, such as
  // marker toggles, without touching the editor or interrupting a drag.
  let cardFrame;
  function scheduleCards() {
    if (cardFrame) return;
    cardFrame = requestAnimationFrame(() => {
      cardFrame = null;
      if (!view || !SideEditor.active()) return;
      if (pointers.size) { scheduleCards(); return; }
      draw(mapId);
      const active = document.activeElement;
      if (active?.matches('.t[data-id]') && !active.dataset.painted) preview(active.dataset.id, editorTitle(active));
      markCard(mapId, SideEditor.target());
    });
  }
  function stackCards() {
    // Stable sort keeps outline order for equal timestamps and for automatic placements.
    const cards = [...world.children];
    const timestamp = card => getPlacement(placementMap(), card.dataset.id)?.updatedAt || '';
    cards.sort((a, b) => timestamp(a).localeCompare(timestamp(b)));
    cards.forEach((card, i) => { card.style.zIndex = i + 1; });
  }
  // Navigation alone must not enqueue newly calculated placements.
  // Those positions stay put when rows are added or removed around them.
  const automatic = new Map();
  // Home has an empty parent in Items. Placements needs a non-empty map key.
  const placementMap = () => mapId || '@home';
  const placementOf = id => getPlacement(placementMap(), id) || automatic.get(placementKey(mapId, id));
  // Once a card is arranged, save its neighbours too. Otherwise the next
  // visit would lay them out again below the card that was moved.
  function keepLayout() {
    for (const card of world.children) {
      const p = placementOf(card.dataset.id);
      if (p && !getPlacement(placementMap(), card.dataset.id)) putPlacement(p);
    }
  }
  let previewBox;
  function clearPreview() {
    previewBox?.remove();
    previewBox = null;
    document.querySelector('#canvasEmpty').hidden = !!world.childElementCount;
  }
  function showPreview(x, y) {
    previewBox = document.createElement('div');
    previewBox.className = 'canvas-preview';
    positionCard(previewBox, {x,y});
    world.append(previewBox);
  }
  function place(start, it) {
    clearPreview();
    keepLayout();
    if (mapId !== it.parent) {
      // A virtual date may have acquired a different ID during a pull.
      mapId = it.parent;
      remember();
    }
    putPlacement({mapId:placementMap(), itemId:it.id, x:start.x, y:start.y,
      w:null, h:null, updatedAt:nowIso()});
    draw(mapId);
    if (SideEditor.active()) markCard(mapId, it.id);
  }
  function draw(id, index = Tasks.indexRows().children) {
    cancelAnimationFrame(cardFrame); cardFrame = null;
    if (!viewport) {
      viewport = document.querySelector('#canvas'); world = document.querySelector('#canvasWorld'); bind();
    }
    if (drag?.wire) { cancelLine(); pointers.clear(); }
    const entering = mapId !== id || viewport.hidden;
    mapId = id; viewport.hidden = false; document.body.classList.add('canvas-mode');
    if (entering) outlineFrame.scrollTop = 0;
    layoutViewport();
    const saved = getViews()[id];
    view = saved && Number.isFinite(saved.scale) && Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? {x:saved.x, y:saved.y, scale:zoom(saved.scale)}
      : {x:12, y:12, scale:zoom(Math.min(1, (viewport.clientWidth - 24) / (WIDTH * 2 + GAP)))};
    apply(); remember();
    world.replaceChildren();
    const pendingMemo = creating && !SideEditor.active();
    let children = visibleChildren(id, index);
    if (pendingMemo) children = children.filter(it => it.id !== creating.id);
    shown = new Map(children.map(it => [it.id,it]));
    const empty = document.querySelector('#canvasEmpty');
    empty.hidden = children.length !== 0 || !!creating;
    const missing = [], placed = [];
    let bottom = -Infinity;
    for (const it of children) {
      const card = cardFor(it, index); world.append(card);
      const p = placementOf(it.id);
      if (!p) {
        sizeCard(card, {});
        missing.push([it, card]);
        continue;
      }
      positionCard(card,p); sizeCard(card,p);
      placed.push([card, p]);
    }
    // Read natural heights together before writing automatic positions.
    const heights = missing.map(([, card]) => card.offsetHeight);
    for (const [card, p] of placed) {
      bottom = Math.max(bottom, p.y + card.offsetHeight);
    }
    let y = Number.isFinite(bottom) ? bottom + GAP : 0, rowH = 0;
    missing.forEach(([it, card], i) => {
      const p = {mapId:placementMap(), itemId:it.id, x:(i % 2) * (WIDTH + GAP), y, w:null, h:null, updatedAt:''};
      positionCard(card,p);
      rowH = Math.max(rowH, heights[i]);
      automatic.set(placementKey(id, it.id), p);
      if (i % 2 === 1) { y += rowH + GAP; rowH = 0; }
    });
    stackCards();
    drawLines();
    if (pendingMemo || (creating && isDraft(creating.id))) showPreview(creating.x, creating.y);
  }
  function hide() {
    first = null;
    if (viewport) { deselect(); layer.replaceChildren(marker); adjacent.clear(); shown.clear(); revert(); pointers.clear(); pinch = null; safari = null; deferred = false; viewport.hidden = true; world.replaceChildren(); }
    document.body.classList.remove('canvas-mode');
    mapId = ''; view = null;
  }
  function controls(id, show) {
    const sw = document.querySelector('#viewSwitch');
    sw.hidden = id == null || !document.querySelector('#login').hidden;
    if (sw.hidden) return;
    const next = show ? 'outline' : 'canvas';
    sw.title = show ? 'アウトラインに切り替え' : 'キャンバスに切り替え';
    sw.setAttribute('aria-label', sw.title);
    for (const icon of sw.children) icon.toggleAttribute('hidden', icon.dataset.mode !== next);
    sw.onclick = () => {
      if (next === 'canvas') {
        const a = document.activeElement;
        if (focusId) flushText(focusId);
        if (pickerOpen) closePicker(false);
        if (cmd) closeCmd();
        a?.blur(); focusId = null; showTb(false);
      }
      // A previous visit to Search or Cards may have remembered an older mode.
      history.replaceState({...history.state, viewMode:next}, '');
      choose(id, next); render();
    };
  }
  function point(e) { const r = viewport.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top}; }
  function midpoint() {
    const [a,b] = [...pointers.values()];
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  function changeScale(scale, from, to) {
    const n = zoom(scale), ratio = n / view.scale;
    view.x = to.x - (from.x - view.x) * ratio;
    view.y = to.y - (from.y - view.y) * ratio;
    view.scale = n; apply();
  }
  function revert() {
    cancelLine();
    if (drag?.card) { positionCard(drag.card, drag.base); sizeCard(drag.card,drag.base); drag.card.style.zIndex = drag.z; adjacent.get(drag.card.dataset.id)?.forEach(route); }
    drag = null;
  }
  let first = null, suppressClick = false;
  // Compare screen-space distances only on the pressed card. A wrapped link
  // has one rectangle per line. The inline preview may be clipped by CSS.
  function pick(card, x, y) {
    if (!card || viewport.classList.contains('tiny') || card.classList.contains('divider')) return;
    let best = Infinity, result;
    const label = card.querySelector('.canvas-mark span + span')?.getBoundingClientRect();
    const onLabel = label && x >= label.left && x <= label.right && y >= label.top && y <= label.bottom;
    function offer(distance, action) {
      if (distance < best) { best = distance; result = action; }
    }
    for (const node of card.querySelectorAll('.canvas-link,.canvas-box,.port,.canvas-handle')) {
      const box = node.matches('.canvas-box');
      const clip = node.closest('.canvas-inline,.canvas-children>div');
      const bounds = clip?.getBoundingClientRect();
      for (const r of node.getClientRects()) {
        if (!r.width || !r.height) continue;
        if (node.matches('.port,.canvas-handle')) {
          if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
          const port = node.matches('.port');
          const cx = port ? r.left+r.width/2 : r.right-8;
          const cy = port ? r.top+r.height/2 : r.bottom-8;
          offer(Math.hypot(x-cx,y-cy), port ? {port:node} : {resize:true});
          continue;
        }
        if (onLabel) continue;
        const right = clip ? Math.min(r.right, bounds.right -
          (clip.scrollWidth > clip.clientWidth ? 11 * view.scale : 0)) : r.right;
        if (right <= r.left) continue;
        const dx = Math.max(0, r.left-x, x-right), dy = Math.max(0, r.top-y, y-r.bottom);
        if (box) {
          if (Math.abs(x-r.left-r.width/2) <= Math.max(15,r.width/2) &&
              Math.abs(y-r.top-r.height/2) <= Math.max(15,r.height/2))
            offer(Math.hypot(dx,dy), {tap:{box:true,id:card.dataset.id}});
        } else if (dx <= (clip ? 6 : 0) && dy <= (clip ? 10 : 0)) {
          offer(Math.hypot(dx,dy), {tap:{id:card.dataset.id, target:node.dataset.target, source:node.dataset.source}});
        }
      }
    }
    // Expanded padding must not take a tap on ordinary title or due text.
    if (result?.tap && best > 0) {
      const range = document.createRange();
      for (const text of card.querySelectorAll('.canvas-title,.canvas-due,.canvas-rest')) {
        range.selectNodeContents(text);
        for (const r of range.getClientRects()) {
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return;
        }
      }
    }
    return result;
  }
  function activate(tap) {
    const row = liveRow(tap.id);
    // The click of the same tap must not land on the page or notice that follows.
    suppressClick = true;
    if (!row || row.parent !== mapId || root !== mapId || hashRoot() !== mapId) return;
    finishNavigationEdit();
    if (tap.box && state(row) !== 'none') {
      Tasks.change(row.id, toggleBox, null, () => render());
      return;
    }
    const source = tap.source && liveRow(tap.source);
    if (tap.target && tap.target !== mapId && liveRow(tap.target) && source &&
        (source === row || source.parent === row.id) && links(source.title).some(l => l.id === tap.target)) {
      remember();
      CardSheet.close();
      location.hash = encodeURIComponent(tap.target);
      return;
    }
    const card = [...world.children].find(c => c.dataset.id === row.id);
    if (card) CardSheet.open(mapId, card);
  }
  const presses = new WeakMap();
  // The panel can cover the original screen point before the next press.
  function intercept(e) {
    suppressClick = false;
    if (drag?.wire && e.pointerId !== drag.id && !viewport.contains(e.target)) cancelLine();
    if (removeButton.contains(e.target)) return;
    deselect();
    const hit = first;
    first = null;
    if (presses.get(e)?.tap || e.target.closest('.port,.wire-hit')) return;
    if (hit?.empty) {
      if (!busy() && e.button === 0 && e.pointerType === hit.type && hit.map === mapId &&
          e.timeStamp - hit.time <= 400 && Math.hypot(e.clientX-hit.x, e.clientY-hit.y) <= (hit.type === 'touch' ? 20 : 5) &&
          e.target.closest('#canvas') && !e.target.closest('.canvas-card')) {
        e.stopImmediatePropagation();
        down(e);
        if (drag) drag.empty = hit;
      }
      return;
    }
    if (!hit || busy() || e.pointerType !== 'mouse' || e.button !== 0 || hit.map !== mapId ||
        !CardSheet.wide.matches || e.timeStamp - hit.time > 400 ||
        Math.hypot(e.clientX-hit.x, e.clientY-hit.y) > 5 ||
        !e.target.closest('#canvas, #sideEditor')) return;
    const card = e.target.closest('.canvas-card');
    if (card && card.dataset.id !== hit.id) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // Keep normal capture and drag handling, including a drag on the second press.
    down(e);
    if (drag) drag.hit = hit;
  }
  function enter(hit) {
    suppressClick = true;
    if (hit.map !== mapId || hashRoot() !== mapId ||
        !visibleChildren(mapId).some(it => it.id === hit.id)) return;
    view = hit.view;
    remember();
    const canvas = visibleChildren(hit.id).length > 0;
    SideEditor.enterCard(mapId, hit.id, hit.panel, canvas ? 'canvas' : 'outline');
  }
  function down(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    if (creating && creating.id === SideEditor.target() && !editableItem(creating.id)?.title.trim()) SideEditor.close();
    else SideEditor.finish();
    const p = point(e); pointers.set(e.pointerId, p);
    try { viewport.setPointerCapture(e.pointerId); } catch (_) {}
    if (pointers.size === 2) {
      revert(); pinch = midpoint(); return;
    }
    if (pointers.size > 2 || pinch) return;
    // Closing the memo or an empty side draft can redraw the world during pointerdown.
    // Touch target adjustment can snap a narrow line to a nearby port.
    const exact = e.pointerType === 'touch' && document.elementFromPoint(e.clientX,e.clientY);
    const target = exact && (exact.edge || e.target.closest('.port')) ? exact : e.target;
    const hit = target.closest('.canvas-card');
    const card = hit && !hit.isConnected ? [...world.children].find(c => c.dataset.id === hit.dataset.id) : hit;
    const action = presses.get(e);
    const port = action?.port || (!action && target.closest('.port'));
    if (port && card) {
      const a = center(card);
      const x = a.x + (port.matches('.left') ? -a.w : port.matches('.right') ? a.w : 0);
      const y = a.y + (port.matches('.top') ? -a.h : port.matches('.bottom') ? a.h : 0);
      drag = {id:e.pointerId,source:card,start:p,anchor:[x,y],wire:svg('path',{class:'wire chosen'})};
      document.body.classList.add('connecting');
      follow(e,p);
      return;
    }
    const base = card && placementOf(card.dataset.id);
    drag = {edge:target.edge, time:e.timeStamp, clientX:e.clientX, clientY:e.clientY, id:e.pointerId, start:p, card:base ? card : null, base, x:view.x,y:view.y, moved:false,
      tap:action?.tap, resize:!!(base && (action ? action.resize : target.closest('.canvas-handle'))),
      w:card?.offsetWidth,h:card?.offsetHeight,z:card?.style.zIndex,current:null};
  }
  function move(e) {
    if (!pointers.has(e.pointerId)) return;
    e.preventDefault(); const p = point(e); pointers.set(e.pointerId,p);
    if (pinch && pointers.size >= 2) {
      const n = midpoint(); changeScale(view.scale * n.d / pinch.d, pinch,n); pinch = n; return;
    }
    if (!drag || drag.id !== e.pointerId || pinch) return;
    if (drag.wire) { follow(e,p); return; }
    const dx = p.x-drag.start.x, dy = p.y-drag.start.y;
    if (!drag.moved && Math.hypot(dx,dy) < 8) return;
    if (!drag.moved && drag.card) drag.card.style.zIndex = world.children.length + 1;
    drag.moved = true;
    if (drag.hit && !drag.card) return;
    if (!drag.card) { view.x = drag.x + dx; view.y = drag.y + dy; apply(); return; }
    const cur = {...drag.base};
    if (drag.resize) {
      cur.w = Math.max(MIN_W, Math.round(drag.w + dx/view.scale));
      cur.h = Math.max(MIN_H, Math.round(drag.h + dy/view.scale));
      sizeCard(drag.card,cur);
    } else {
      cur.x = Math.round(drag.base.x + dx/view.scale); cur.y = Math.round(drag.base.y + dy/view.scale);
      positionCard(drag.card,cur);
    }
    adjacent.get(drag.card.dataset.id)?.forEach(route);
    drag.current = cur;
  }
  function end(e, cancelled) {
    if (!pointers.has(e.pointerId)) return;
    if (!cancelled && drag?.id === e.pointerId) move(e);
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) { if (!pointers.size) { pinch = null; remember(); releaseRender(); } } else pinch = midpoint(); return; }
    if (drag?.id === e.pointerId) {
      if (drag.wire) {
        const {source,target,start} = drag;
        const p = point(e);
        cancelLine();
        // A short edge can fit entirely under a touch handle.
        if (!cancelled && Math.hypot(p.x-start.x,p.y-start.y) < 5) {
          const hit = document.elementsFromPoint(e.clientX,e.clientY).find(n => n.edge);
          if (hit) select(hit.edge,start);
        } else if (!cancelled && target) changeLine(source.dataset.id,target.dataset.id,false);
      }
      else if (cancelled) { if (!drag.card) { view.x=drag.x; view.y=drag.y; apply(); } revert(); }
      else {
        const d = drag; drag = null;
        if (d.card && d.moved && d.current) {
          keepLayout();
          // A drop must sort above the other cards even if the clock ties or runs behind.
          let at = Date.now();
          for (const card of world.children) {
            const previous = Date.parse(getPlacement(placementMap(), card.dataset.id)?.updatedAt);
            if (Number.isFinite(previous)) at = Math.max(at, previous + 1);
          }
          putPlacement({...d.current,updatedAt:new Date(at).toISOString()});
          stackCards();
        }
        else if (!d.moved) {
          if (d.edge) select(d.edge,d.start);
          else if (d.tap) activate(d.tap);
          else if (d.hit) enter(d.hit);
          else if (d.card) {
            if (!d.resize && e.pointerType === 'mouse' && CardSheet.wide.matches) {
              first = {map:mapId, id:d.card.dataset.id, time:e.timeStamp, x:e.clientX, y:e.clientY,
                view:{...view}, panel:SideEditor.snapshot()};
            }
            CardSheet.open(mapId, d.card);
          }
          else if (d.empty && d.empty.map === root && hashRoot() === root) {
            suppressClick = true;
            beginCard(d.empty.left, d.empty.top);
          } else {
            first = {empty:true, map:mapId, type:e.pointerType, time:d.time, x:d.clientX, y:d.clientY,
              left:(d.start.x-d.x)/view.scale, top:(d.start.y-d.y)/view.scale};
            CardSheet.close();
          }
        }
      }
    }
    remember(); releaseRender();
  }
  function bind() {
    // world.children is also the placement list. Transform a sibling layer with it.
    layer = svg('svg', {id:'canvasLines','aria-hidden':'true'}, viewport);
    world.before(layer);
    marker = svg('marker', {id:'lineArrow',viewBox:'0 0 8 8',refX:8,refY:4,
      orient:'auto-start-reverse',markerUnits:'userSpaceOnUse'});
    svg('path',{d:'M0 0 L8 4 L0 8 Z',fill:'var(--acc)'},marker);
    removeButton = document.createElement('button');
    removeButton.id = 'removeLine';
    removeButton.textContent = '線を消す';
    removeButton.hidden = true;
    viewport.append(removeButton);
    removeButton.onpointerdown = e => e.stopPropagation();
    removeButton.onclick = () => {
      const edge = selected;
      deselect();
      if (edge) changeLine(edge.from.dataset.id,edge.to.dataset.id,true);
    };
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { deselect(); cancelLine(); }
    }, true);
    // Before the memo's document capture listener can rebuild the cards.
    window.addEventListener('pointerdown', e => {
      const exact = e.pointerType === 'touch' && document.elementFromPoint(e.clientX, e.clientY);
      if (exact?.edge) return;
      const card = (exact || e.target).closest('.canvas-card');
      const action = pick(card, e.clientX, e.clientY);
      if (action) presses.set(e, action);
    }, true);
    document.addEventListener('pointerdown', intercept, true);
    document.addEventListener('click', e => {
      if (!suppressClick || !e.detail) return;
      suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    document.addEventListener('wheel', () => { first = null; }, {capture:true, passive:true});
    viewport.addEventListener('pointerdown',down);
    viewport.addEventListener('pointermove',move);
    // Hover follows the same expanded hit areas, including under a handle.
    let hover;
    function clearHover() {
      hover?.classList.remove('canvas-point');
      hover = null;
    }
    viewport.addEventListener('pointerleave', clearHover);
    viewport.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse' || pointers.size) return;
      const card = e.target.closest('.canvas-card');
      const next = pick(card, e.clientX, e.clientY)?.tap ? card : null;
      if (hover === next) return;
      clearHover();
      hover = next;
      hover?.classList.add('canvas-point');
    });
    viewport.addEventListener('pointerup',e=>end(e,false));
    viewport.addEventListener('pointercancel',e=>end(e,true));
    viewport.addEventListener('lostpointercapture',e=>end(e,true));
    viewport.addEventListener('wheel',e=>{
      e.preventDefault(); if (busy()) return;
      if (e.ctrlKey || e.metaKey) { const p=point(e); changeScale(view.scale*Math.exp(-e.deltaY*.002),p,p); }
      else { const unit=e.deltaMode===1?16:e.deltaMode===2?viewport.clientHeight:1; view.x-=e.deltaX*unit; view.y-=e.deltaY*unit; apply(); }
      remember();
    },{passive:false});
    viewport.addEventListener('gesturestart',e=>{ e.preventDefault(); first = null; if (pointers.size) return; safari={scale:view.scale,point:point(e)}; },{passive:false});
    viewport.addEventListener('gesturechange',e=>{ e.preventDefault(); if (!safari) return; const p=point(e); changeScale(safari.scale*e.scale,safari.point,p); safari.point=p; remember(); },{passive:false});
    viewport.addEventListener('gestureend',e=>{ e.preventDefault(); safari=null; remember(); releaseRender(); },{passive:false});
    window.addEventListener('resize',layoutViewport); window.visualViewport?.addEventListener('resize',layoutViewport);
  }
  function reveal(card, bottom) {
    const r = card.getBoundingClientRect(), v = viewport.getBoundingClientRect();
    // For oversized cards keep the beginning readable.
    const shift = (start, end, low, high) => Math.max(low - start, Math.min(0, high - end));
    view.x += shift(r.left, r.right, v.left + 8, v.right - 8);
    view.y += shift(r.top, r.bottom, v.top + 8, Math.min(v.bottom, bottom) - 8);
    apply(); remember();
  }
  return {place,clearPreview,preview,scheduleCards,mode,controls,draw,hide,busy,requestRender,releaseRender,choose,reveal};
})();
