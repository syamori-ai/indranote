// Coordinates are relative to the centre. Measure all labels before laying out either side.
'use strict';
function layoutMindMap(root, sides) {
  const gap = 28;
  const stack = list => list.reduce((h,n) => h + n.height + gap, 0) - (list.length ? gap : 0);
  function measure(n) {
    n.children.forEach(measure);
    n.height = Math.max(n.h, stack(n.children));
  }
  measure(root);
  if (!sides.size) {
    let sum = 0, best = Infinity, split = 0;
    const total = stack(root.children) + gap;
    root.children.forEach((n,i) => {
      sum += n.height + gap;
      const difference = Math.abs(total - 2 * sum);
      if (difference <= best) { best = difference; split = i + 1; }
    });
    root.children.forEach((n,i) => sides.set(n.id, i < split ? 1 : -1));
  }
  // Rows keep their side, but each side always follows Sort_Order.
  const group = side => root.children.filter(n => sides.get(n.id) === side);
  for (const n of root.children) {
    if (!sides.has(n.id)) sides.set(n.id, stack(group(1)) <= stack(group(-1)) ? 1 : -1);
  }
  root.x = root.y = 0;
  function place(parent, list, side) {
    let y = parent.y - stack(list) / 2;
    for (const n of list) {
      n.side = side;
      n.x = parent.x + side * ((parent.w + n.w) / 2 + 92);
      n.y = y + n.height / 2;
      place(n,n.children,side);
      y += n.height + gap;
    }
  }
  place(root, group(1), 1);
  place(root, group(-1), -1);
}

const CanvasStage = (() => {
  const pointers = new Map();
  let mapId = '', viewport, world, view, drag = null, pinch = null, safari = null, deferred = false;
  let views;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const zoom = n => clamp(n, .25, 2);
  const getViews = () => views || (views = lsGet('in.map47', {}));

  let folds;
  const sessions = new Map();
  let session, nodes, button, frame, first, pendingMode, anchor;
  // Navigation can override the current history entry. Only the switch saves a preference.
  function choose(id, next) {
    if (hashRoot() === id) history.replaceState({...history.state,viewMode:next, mapVersion:47}, '');
    else pendingMode = {id,next};
  }
  function mode(id) {
    if (!id) return 'outline';
    if (pendingMode?.id === id && hashRoot() === id) {
      choose(id,pendingMode.next);
      pendingMode = null;
    }
    return (hashRoot() === id && history.state?.mapVersion === 47 && history.state.viewMode) || getViews()[id]?.mode ||
      (CardSheet.wide.matches ? 'canvas' : 'outline');
  }
  function remember() {
    if (!view) return;
    getViews()[mapId] = {...getViews()[mapId], ...view};
    lsSet('in.map47', getViews());
  }
  function busy() { return pointers.size > 0 || !!safari || CardSheet.busy(); }
  function requestRender() {
    if (busy()) { deferred = true; return; }
    // Keep the active branch stable even if a remote move hides it.
    if (edit) { Tasks.changed(); edit.syncPending = true; return; }
    // A sync must never tear down an active contenteditable (including IME).
    const panel = SideEditor.active();
    const missing = panel && SideEditor.target() && !dateFromId(SideEditor.target()) && !alive(editableItem(SideEditor.target()));
    if (creating && !panel && !viewport.hidden) {
      draw(mapId);
      return;
    }
    if (!missing && (!view || liveRow(root) || dateFromId(root)) && (document.activeElement?.classList.contains('t') || (panel && (pickerOpen || cmd)))) {
      if (panel) scheduleCards();
      return;
    }
    if (panel) focusId = null;
    render();
  }
  function releaseRender() { if (!busy() && deferred) { deferred = false; requestRender(); } }
  function apply() {
    clearWire();
    world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')';
    layer.style.transform = world.style.transform;

    viewport.classList.toggle('tiny', view.scale < .4);
    if (layer.scale !== view.scale) {
      layer.scale = view.scale;
      viewport.style.setProperty('--hit', 42/view.scale + 'px');
      marker.setAttribute('markerWidth', 8/view.scale);
      marker.setAttribute('markerHeight', 8/view.scale);
    }
    positionButton();
    Tasks.positionMap();
  }
  function layoutViewport() {
    if (!viewport || viewport.hidden) return;
    viewport.style.scrollPaddingTop = safeTop() + 'px';
    if (view && session) positionButton();
  }
  function revealAfterResize() {
    // Only a card being written may move the map: returning to the map or opening
    // a sidebar must keep the place the user had moved it to.
    if (view && !viewport.hidden && edit) resizeEdit();
  }
  function liveRow(id) {
    const row = items.get(id);
    return alive(row) && !Tasks.inTrash(row) ? row : null;
  }
  function caption(it) {
    const {parts} = parseTitle(it.title.trim() ? it.title : '（無題）');
    const title = parts.map(p=>p.raw).join('');
    const targets = new Set(links(title).map(link => link.start));
    let text = '', pos = 0;
    const spans = [];
    for (const part of parts) {
      const {raw, kind, id} = part;
      const start = text.length;
      if (kind === 'lnk' || kind === 'emb') {
        const ref = items.get(id);
        text += alive(ref) ? linkLabel(ref.title) : '（削除済み）';
        if (targets.has(pos) && liveRow(id)) spans.push({start,end:text.length,id});
      } else {
        text += raw;
        if (kind === 'tag') spans.push({start,end:text.length});
      }
      pos += raw.length;
    }
    return {text, spans};
  }
  function paintCaption(node, {text, spans}) {
    let pos = 0;
    for (const span of spans) {
      const link = document.createElement('span');
      link.className = span.id ? 'canvas-link' : 'canvas-tag';
      if (span.id) link.dataset.target = span.id;
      link.textContent = text.slice(span.start, span.end);
      node.append(text.slice(pos, span.start), link);
      pos = span.end;
    }
    node.append(text.slice(pos));
  }
  // Derived only from the currently visible rows. Keep source offsets intact.

  let shown = new Map(), layer, marker;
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
  // Record only the fields this gesture owns. A concurrent edit must never be
  // hidden by undoing an insertion, or overwritten by undoing a title change.
  function changeLine(a,b,removing) {
    if (a===b || mapId!==root || hashRoot()!==root) return;
    SideEditor.finish();
    const from=liveRow(a), to=liveRow(b);
    if (![from,to].every(it=>it && nodes.has(it.id) && !divider(it.title) && !isDraft(it.id))) {
      toast('つなげませんでした');
      return;
    }
    const {children}=Tasks.indexRows();
    const changes=[];
    if (removing) {
      for (const [card,other] of [[from,to],[to,from]]) {
        const parts=links(card.title);
        if (parts.some(p=>p.id===other.id)) {
          const label=linkLabel(other.title);
          const title=rewrite(card.title,parts,id=>id===other.id,label);
          changes.push([card,'title',title.trim()?title:label]);
        }
        for (const id of nodes.get(card.id).lineRows || []) {
          const row=liveRow(id);
          if (row?.parent===card.id && bareLink(row,other.id,children))
            changes.push([row,'deletedAt',nowIso()]);
        }
      }
      if (!changes.length) return;
    } else {
      const rows=children.get(a) || [];
      if (links(from.title).some(p=>p.id===b) || rows.some(r=>bareLink(r,b,children))) {
        toast('もうつながっています');
        return;
      }
      const row=blank(newId());
      row.parent=a;
      row.order=String(rows.length ? num(rows.at(-1).order)+1 : 1);
      row.title='[['+b+']]';
      changes.push([row,'deletedAt','']);
      anchor=nodes.get(a);
      select(a);
    }
    act(()=>{
      pending.wire=new Map();
      for (const [row,key,value] of changes) {
        touch(row);
        row[key]=value;
        save(row);
        pending.wire.set(row.id,{key,value,title:row.title,parent:row.parent});
      }
    });
    const step=undoStack.at(-1);
    render();
    toast(removing?'線を消しました':'つなぎました','元に戻す',()=>{
      if (undoStack.at(-1)===step) undo();
    });
  }

  function restoreLine(snap,back) {
    const {children}=Tasks.indexRows();
    back.wire=new Map();
    for (const [id,before] of snap) {
      const row=items.get(id), expected=snap.wire.get(id);
      const {key}=expected;
      if (!row || row[key]!==expected.value) continue;
      const value=before ? before[key] : nowIso();
      if (key==='deletedAt' && value && (row.parent!==expected.parent ||
          row.title!==expected.title || !bareLink(row,links(row.title)[0]?.id,children))) continue;
      back.set(id,{...row});
      back.wire.set(id,{...expected,value});
      save({...row,[key]:value});
    }
    if (back.size!==snap.size) toast('ほかの変更がある行はそのまま残しました');
  }

  function svg(name, attrs, parent = layer) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    parent.append(node);
    return node;
  }
  function fillCard(c, it) {
    showColor(c, it);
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
      m.classList.toggle('review', it.status === '再検討');
      meta.append(m);
    }
    if (it.due && s !== 'done') { const d = document.createElement('span'); d.className = 'canvas-due'; d.classList.toggle('late', it.due < today()); d.textContent = it.due.slice(5).replace('-', '/'); meta.append(d); }

    const t = document.createElement('div');
    t.className = 'canvas-title';
    if (s === 'done' || s === 'cancel') t.classList.add('canvas-strike');
    const label = it.id === mapId ? caption(it) : cardTitle(it);
    paintCaption(t,label);
    c.setAttribute('aria-label',label.text);
    c.append(t,meta);
  }

  let edit = null;
  const editor = id => edit && edit.id === id ? edit.t : null;
  const selected = id => sessions.get(id)?.selected || id;

  function follow(id) {
    select(id);
    if (SideEditor.follow(id || root)) render();
  }
  function placeDraft(parent, after) {
    const rows = kids(parent);
    const i = after ? rows.findIndex(r => r.id === after) : rows.length - 1;
    draft.parent = parent;
    draft.order = String(i < 0 ? 1 : num(rows[i].order) + 1);
    creating.after = after;
    if (after && parent === root) session.sides.set(draft.id, session.sides.get(after) || 1);
    else session.sides.delete(draft.id);
    folds[parent] = true;
    lsSet('in.mapFolds', folds);
  }
  function startEdit(id, add = false, child = false) {
    if (!CardSheet.wide.matches) return;
    first = null;
    SideEditor.finish();
    const ref = editableItem(id);
    const previous = session.selected || root;
    if (add || dateFromId(id) || dateOf(ref)) {
      beginCard(true);
      if (child || id === root || dateOf(ref)) placeDraft(id);
      else placeDraft(ref.parent, id);
      id = draft.id;
    }
    const it = editableItem(id);
    const card = document.createElement('div');
    card.className = 'canvas-card writing' + (id === root ? ' centre' : '');
    card.dataset.id = id;
    const t = node(it,true,null,true).querySelector('.t');
    card.append(t);
    edit = {id, card, t, previous, source:it, map:root, fresh:isDraft(id)};
    t.oncompositionstart = () => { if (editor(id)) edit.composing = true; };
    t.oncompositionend = () => {
      if (!editor(id)) return;
      edit.composing = false;
      onText(id,t);
    };
    session.selected = id;
    SideEditor.follow(id);
    focusId = null;
    if (view.scale < .5) view.scale = .7;
    render();
    focusItem(id,null);
    resizeEdit();
  }
  function finish() {
    if (!edit) return;
    const {id,t,previous,fresh,card,syncPending} = edit;
    t.blur();
    edit.finishing = true;
    const current = items.get(id);
    const replaced = current && current !== edit.source && current.title !== originalText.get(t);
    const remove = edit.changed && !editorTitle(t).trim() && !kids(id).length &&
      !replaced && !edit.rescue && !Tasks.inTrash(current);
    if (remove && !fresh) {
      clearTimeout(textTimers[id]);
      delete textTimers[id];
    } else flushText(id,t);
    if (cmd) closeCmd();
    const it = items.get(id);
    if (fresh) {
      // Fold formatting and check changes into the original creation snapshot.
      const at = undoStack.findLastIndex(step=>step.get(id) === null);
      if (at >= 0 && undoStack.slice(at+1).every(step=>step.size === 1 && step.has(id))) {
        undoStack.splice(at+1);
      }
      finishCard();
    } else if (alive(it) && remove) {
      act(() => trashTree(id));
      toast('ゴミ箱へ移しました','元に戻す',undo);
    }
    if (SideEditor.target() === id && alive(it)) {
      const side = $('#panelTitle .t');
      if (side) {
        originalText.set(side,it.title);
        paint(side,it.title,{styled:false});
      }
    }
    edit = null;
    card.remove();
    focusId = null;
    showTb(false);
    session.selected = alive(it) ? id : (previous === id ? root : previous);
    SideEditor.follow(session.selected);
    if (syncPending) requestAnimationFrame(requestRender);
    scheduleCards();
  }
  function editKey(e) {
    if (!edit || edit.composing || e.defaultPrevented) return;
    const {id,t} = edit;
    if (cmd) { if (e.key === 'Tab') e.preventDefault(); return; }
    if (!['Enter','Tab','Escape'].includes(e.key)) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      if (editorTitle(t).trim() || !isDraft(id)) doAction('check');
      return;
    }
    if (e.key === 'Enter' && e.shiftKey) return insertBreak();
    const empty = !editorTitle(t).trim() && !kids(id).length;
    if (e.key === 'Tab' && isDraft(id) && empty) {
      const parent = draft.parent;
      if (e.shiftKey) {
        if (parent === root) return;
        placeDraft(items.get(parent).parent,parent);
      } else {
        const prev = creating.after || kids(parent).at(-1)?.id;
        if (!prev) return;
        placeDraft(prev);
      }
      draw(root);
      return;
    }
    if (e.key === 'Tab' && e.shiftKey) return;
    finish();
    if (e.key === 'Escape' || empty || !liveRow(id) || !nodes.has(id)) render();
    else startEdit(id,true,e.key === 'Tab');
  }
  // Only explicit commands (format, picker, undo) may replace the editor text.
  function refreshEdit() {
    if (!edit || edit.composing) return;
    const {id,t} = edit;
    const it = editableItem(id);
    if (!alive(it)) return finish();
    edit.source = it;
    if (it.title !== editorTitle(t)) {
      t.textContent = it.title;
      originalText.set(t,it.title);
      focusItem(id,focusOff);
    }
  }
  function resizeEdit() {
    if (!edit) return;
    const n = nodes.get(edit.id);
    if (!n) return;
    const {card,t} = edit;
    const side = $('#panelTitle .t');
    if (side && SideEditor.target() === edit.id && !edit.composing) {
      originalText.set(side,editorTitle(t));
      paint(side,editorTitle(t),{styled:false});
    }
    if (card.offsetWidth !== n.w || card.offsetHeight !== n.h) {
      anchor = {...n};
      n.w = card.offsetWidth;
      n.h = card.offsetHeight;
      arrange(nodes.get(root),false);
    }
    const bottom = safeBottom();
    reveal(card,bottom);
    const range = getSelection();
    if (range.isCollapsed && range.rangeCount && t.contains(range.focusNode)) {
      const rect = range.getRangeAt(0).getClientRects()[0];
      if (rect && rect.bottom > bottom - 10) {
        view.y -= rect.bottom - bottom + 10;
        apply();
        remember();
      }
    }
  }
  function input(t) {
    if (edit?.t !== t) return false;
    edit.changed = true;
    if (!edit.frame) edit.frame = requestAnimationFrame(() => {
      if (edit?.t !== t) return;
      edit.frame = null;
      resizeEdit();
    });
    return edit.composing;
  }
  document.addEventListener('pointerdown', e => {
    if (!edit || e.target.closest('.canvas-card.writing,#tb,#cmd,#picker,#tagMenu')) return;
    const cancelled = !editorTitle(edit.t).trim() && !kids(edit.id).length;
    finish();
    if (cancelled && SideEditor.active()) render();
  },true);
  document.addEventListener('focusin', e => {
    if (edit && e.target.closest('#sideEditor .t')) finish();
  });
  window.addEventListener('pagehide',finish);
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden && edit) flushText(edit.id,edit.t);
  });

  function buildTree(id,index,editedRoot) {
    if (edit && isDraft(edit.id)) {
      const rows = [...(index.get(draft.parent) || [])];
      const at = creating.after ? rows.findIndex(r=>r.id===creating.after)+1 : rows.length;
      rows.splice(at,0,draft);
      index.set(draft.parent,rows);
    }
    folds ||= lsGet('in.mapFolds', {});
    nodes = new Map();
    shown.clear();
    function visit(it,depth,visible,parent) {
      const children = index.get(it.id) || [];
      const n = {id:it.id,it,parent,parentId:it.parent,childIds:children.map(c=>c.id),children:[],count:0,open:depth === 0 || (folds[it.id] ?? depth < 2)};
      if (visible) {
        nodes.set(it.id,n);
        shown.set(it.id,it);
      }
      for (const child of children) {
        if (!editor(child.id) && (divider(child.title) || (!child.title.trim() && !index.has(child.id)))) continue;
        const next = visit(child,depth+1,visible && n.open,n);
        n.count += 1 + next.count;
        if (visible && n.open) n.children.push(next);
      }
      return n;
    }
    const centre = visit(editedRoot || liveRow(id) || {...blank(id),title:dateFromId(id)},0,true,null);
    // A closed branch contributes only its immediate, data-free link rows.
    for (const n of nodes.values()) {
      if (n.open) continue;
      for (const row of index.get(n.id) || []) {
        const target=links(row.title)[0]?.id;
        if (!target || target===n.id || !nodes.has(target) || !bareLink(row,target,index)) continue;
        nodes.get(target).destination=true;
        (n.extra ||= []).push(target);
        (n.lineRows ||= []).push(row.id);
      }
    }
    for (const n of nodes.values()) {
      n.targets = links(n.it.title).map(l=>l.id);
      const target = n.targets[0];
      if (editor(n.id) || !n.parent || !target || target === n.id || target === n.parent.id || !nodes.has(target) || !bareLink(n.it,target,index)) continue;
      // Keep a destination if another collapsed link already points to it.
      if (n.destination) continue;
      nodes.get(target).destination = true;
      (n.parent.extra ||= []).push(target);
      (n.parent.lineRows ||= []).push(n.id);
      nodes.delete(n.id);
      shown.delete(n.id);
    }
    for (const n of nodes.values()) n.children = n.children.filter(c=>nodes.has(c.id));
    return centre;
  }

  let handle, erase, selectedWire;
  function clearWire() {
    if (!selectedWire) return;
    selectedWire.path.classList.remove('chosen');
    selectedWire=null;
    erase.hidden=true;
  }
  function chooseWire(d) {
    first=null;
    selectedWire={...d.wire,session,start:d.start};
    selectedWire.path.classList.add('chosen');
    erase.style.left=clamp(d.start.x-52,4,viewport.clientWidth-112)+'px';
    erase.style.top=clamp(d.start.y-52,safeTop(),safeBottom()-46)+'px';
    erase.hidden=false;
  }
  function lineTarget(d,p) {
    if (!inside(p)) return;
    const rect=viewport.getBoundingClientRect();
    const id=document.elementFromPoint(rect.left+p.x,rect.top+p.y)?.closest('.canvas-card')?.dataset.id;
    if (id && id!==d.item && nodes.has(id) && !isDraft(id)) return id;
  }
  function previewLine(d) {
    const n=nodes.get(d.item), p=d.point;
    d.line ||= svg('path',{class:'wire'});
    d.line.setAttribute('d','M'+n.x+' '+(n.y+n.h/2)+' L'+
      (p.x-view.x)/view.scale+' '+(p.y-view.y)/view.scale);
    const card=nodes.get(lineTarget(d,p))?.card;
    if (card===d.highlight) return;
    d.highlight?.classList.remove('line-target');
    d.highlight=card;
    card?.classList.add('line-target');
  }

  function drawLines() {
    // A sync may invalidate the selected wire. Never redirect Delete to a card.
    if (selectedWire && selectedWire.session===session) session.selected=null;
    clearWire();
    layer.replaceChildren(marker);
    const edges = new Set();
    for (const n of nodes.values()) {
      if (n.parent) {
        const p=n.parent, a=p.x+n.side*p.w/2, b=n.x-n.side*n.w/2, mid=(a+b)/2;
        svg('path',{class:'branch',d:'M'+a+' '+p.y+' C'+mid+' '+p.y+' '+mid+' '+n.y+' '+b+' '+n.y});
      }
      for (const id of [...n.targets,...(n.extra || [])]) {
        const other = nodes.get(id);
        if (!other || other === n) continue;
        const key = JSON.stringify([id,n.id].sort());
        if (edges.has(key)) continue;
        edges.add(key);
        const dx=other.x-n.x, dy=other.y-n.y, length=Math.hypot(dx,dy);
        const cx=(n.x+other.x)/2-52*dy/length, cy=(n.y+other.y)/2+52*dx/length;
        function endPoint(a) {
          const x=cx-a.x, y=cy-a.y;
          const k=Math.min(a.w/2/Math.abs(x),a.h/2/Math.abs(y));
          return (a.x+x*k)+' '+(a.y+y*k);
        }
        const path=svg('path',{class:'wire',d:'M'+endPoint(n)+' Q'+cx+' '+cy+' '+endPoint(other),
          'marker-end':'url(#lineArrow)'});
        const hit=svg('path',{class:'wire-hit',d:path.getAttribute('d')});
        hit.wire={a:n.id,b:id,path};
        if (other.targets.includes(n.id) || other.extra?.includes(n.id)) path.setAttribute('marker-start','url(#lineArrow)');
      }
    }
  }
  function scheduleCards() {
    if (frame || !view) return;
    frame=requestAnimationFrame(()=>{
      frame=null;
      if (!view) return;
      if (busy()) { deferred=true; return; }
      const index=Tasks.indexRows().children;
      let editedRoot;
      for (const id of Object.keys(textTimers)) {
        if (editor(id)) continue;
        const t=elOf(id), it=editableItem(id);
        if (!it || !t || t.dataset.painted) continue;
        const edit={...it,title:editorTitle(t)};
        if (id===root) editedRoot=edit;
        const group=index.get(it.parent) || [];
        if (isDraft(id)) { index.set(it.parent,[...group,edit]); }
        else index.set(it.parent,group.map(r=>r.id===id ? edit : r));
      }
      draw(root,index,editedRoot);
    });
  }
  function draw(id, index = Tasks.indexRows().children, editedRoot) {
    cancelAnimationFrame(frame); frame = null;
    if (!viewport) {
      viewport = document.querySelector('#canvas'); world = document.querySelector('#canvasWorld'); bind();
    }
    const entering = mapId !== id || viewport.hidden;
    if (drag) { deferred=false; abortGesture(); }
    mapId = id; viewport.hidden = false; document.body.classList.add('canvas-mode');
    if (entering && !SideEditor.active()) outlineFrame.scrollTop = 0;
    layoutViewport();
    const saved = getViews()[id];

    if (entering) {
      first=null;
      if (!sessions.has(id)) sessions.set(id,{sides:new Map()});
      session=sessions.get(id);
      view=Number.isFinite(saved?.scale) ? {x:saved.x,y:saved.y,scale:saved.scale} : null;
    }
    if (edit && nodes?.has(edit.id)) anchor = {...nodes.get(edit.id)};
    const centre=buildTree(id,index,editedRoot);
    const fragment=document.createDocumentFragment();
    for (const n of nodes.values()) {
      if (editor(n.id)) {
        n.card = edit.card;
        if (!n.card.isConnected) world.append(n.card);
        continue;
      }
      const c=n.card=document.createElement('div');
      c.className='canvas-card'+(n===centre?' centre':'');
      c.dataset.id=n.id;
      fillCard(c,n.it);
      if (n!==centre && n.count && n.lineRows?.length!==n.childIds.length) {
        const b=document.createElement('button');
        b.className='fold';
        b.setAttribute('aria-expanded',String(n.open));
        b.setAttribute('aria-label',n.open?'閉じる':n.count+'件を開く');
        b.textContent=n.open?'−':n.count;
        c.append(b);
      }
      fragment.append(c);
    }
    if (edit) {
      for (const c of [...world.children]) if (c !== edit.card) c.remove();
      world.append(fragment);
    } else world.replaceChildren(fragment);
    for (const n of nodes.values()) { n.w=n.card.offsetWidth; n.h=n.card.offsetHeight; }
    arrange(centre,entering);
    if (edit) resizeEdit();
  }
  function arrange(centre,entering) {
    // Split afresh on opening a page whose rows changed since the last split.
    const order=centre.children.map(n=>n.id).join();
    if (entering && order!==session.order) session.sides.clear();
    if (!session.sides.size) session.order=order;
    layoutMindMap(centre,session.sides);
    let w=0,h=0;
    for (const n of nodes.values()) {
      n.card.style.left=n.x-n.w/2+'px';
      n.card.style.top=n.y-n.h/2+'px';
      n.card.classList.toggle('left',n.side<0);
      w=Math.max(w,Math.abs(n.x)+n.w/2+24);
      h=Math.max(h,Math.abs(n.y)+n.h/2+16);
    }
    if (!view) {
      const x=viewport.clientWidth/2,top=safeTop(), y=Math.max(1,(safeBottom()-top)/2);
      view={x,y:y+top,scale:Math.max(.6,Math.min(1,x/w,y/h))};
    }
    if (anchor && nodes.has(anchor.id)) {
      const n=nodes.get(anchor.id);
      view.x+=(anchor.x-n.x)*view.scale;
      view.y+=(anchor.y-n.y)*view.scale;
      remember();
    }
    anchor=null;
    // Saving and syncing redraw the map: keep a chosen line that is still there.
    const chosen=selectedWire?.session===session && selectedWire, selected=session.selected;
    drawLines();
    const hit=chosen && [...layer.querySelectorAll('.wire-hit')].find(({wire:w})=>
      w.a===chosen.a && w.b===chosen.b || w.a===chosen.b && w.b===chosen.a);
    if (hit) session.selected=selected;
    select(session.selected);
    apply();
    if (hit) chooseWire({wire:hit.wire,start:chosen.start});
  }
  function select(id) {
    session.selected=id;
    world.querySelector('.reading')?.classList.remove('reading');
    nodes.get(id)?.card.classList.add('reading');
    positionButton();
  }
  function positionButton() {
    const n=nodes.get(session.selected);
    handle.hidden=!!edit || !n || isDraft(n.id) || (!liveRow(n.id) && !dateFromId(n.id));
    if (!handle.hidden) {
      handle.style.left=view.x+n.x*view.scale+'px';
      handle.style.top=view.y+(n.y+n.h/2)*view.scale+'px';
    }
    button.hidden=!!edit || !n || n.id===mapId;
    if (button.hidden) return;
    const x=view.x+n.x*view.scale, y=view.y+n.y*view.scale;
    const sheet=$('#cardSheet');
    const top=safeTop(), bottom=Math.min(safeBottom(),sheet.hidden ? Infinity : sheet.getBoundingClientRect().top);
    const half=n.h*view.scale/2;
    if (x+n.w*view.scale/2<0 || x-n.w*view.scale/2>viewport.clientWidth || y+half<top || y-half>bottom) {
      button.hidden=true;
      return;
    }
    // With a mouse, sit on the row's own top edge: it must not cover the next row to click.
    const small=CardSheet.wide.matches;
    button.classList.toggle('small',small);
    if (small) {
      button.style.left=clamp(x-58,4,viewport.clientWidth-120)+'px';
      button.style.top=clamp(y-half-18>=top ? y-half-18 : y+half+23,top,bottom-24)+'px';
      return;
    }
    button.style.left=clamp(x-80,4,viewport.clientWidth-164)+'px';
    const below=y+half+23;
    button.style.top=clamp(below+48<=bottom ? below : y-half-49,top,bottom-48)+'px';
  }
  function centreOn(id,up=false) {
    if (!id || id===mapId || !liveRow(id)) return;
    finishNavigationEdit();
    SideEditor.rememberPanel();
    CardSheet.remember();
    remember();
    if (up) {
      if (!sessions.has(id)) sessions.set(id,{sides:new Map()});
      sessions.get(id).selected=mapId;
    }
    choose(id,'canvas');
    location.hash=encodeURIComponent(id);
  }
  function deleteSelected(n) {
    if (!n?.parent || !liveRow(n.id) || dateOf(items.get(n.id)) || creating) return;
    finishNavigationEdit(); // text still waiting in the sidebar
    const siblings = n.parent.children, at = siblings.indexOf(n);
    const next = (siblings[at+1] || siblings[at-1] || n.parent).id;
    act(() => {
      trashTree(n.id);
      pending.mapSelection = {map:root, select:n.id, inverse:next};
    });
    const step = undoStack.at(-1), count = step.size - 1;
    first = null;
    select(next);
    SideEditor.follow(next);
    render();
    toast((count ? '中の' + count + '件も一緒に、' : '') + 'ゴミ箱へ移しました', '元に戻す', () => {
      if (undoStack.at(-1) === step) undo();
      else if (undoStack.includes(step)) {
        undoStack.splice(undoStack.indexOf(step), 1);
        restore(step);
        render();
      }
    });
  }
  function keydown(e) {
    const deleting = ['Backspace','Delete'].includes(e.key) || ['Backspace','Delete'].includes(e.code);
    // The date field can leave an open editor without focus. Never strand the keyboard.
    if (edit && !edit.composing && e.target === document.body && !e.metaKey && !e.ctrlKey) {
      if (e.key !== 'Escape') focusItem(edit.id,null);
      else { e.preventDefault(); finish(); render(); }
      return;
    }
    if (!view || edit || !CardSheet.wide.matches || e.defaultPrevented || e.isComposing ||
        (e.keyCode===229 && e.code!=='Space' && !deleting) ||
        e.target.closest('input,textarea,select,[contenteditable],#memo,#sideEditor') ||
        Search.isOpen() || StatusMenu.active() || pickerOpen || cmd || e.altKey || e.ctrlKey) return;
    const current=nodes.get(session.selected);
    if (deleting) {
      if (e.metaKey || e.shiftKey || Tasks.picking() ||
          !$('#mapTasks').hidden || $('#tagMenu').classList.contains('on') || busy()) return;
      e.preventDefault();
      if (!e.repeat) deleteSelected(current);
      return;
    }
    const space = e.code==='Space' || e.key===' ' || e.key==='　';
    if (!e.metaKey && (space || e.key==='Tab' || e.key==='Enter')) {
      e.preventDefault();
      if (!e.repeat && !e.shiftKey) startEdit(current?.id || root,!space,e.key==='Tab');
      return;
    }
    const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if (!direction) return;
    e.preventDefault();
    if (e.metaKey) {
      if (e.key==='ArrowDown') centreOn(current?.id);
      if (e.key==='ArrowUp') centreOn(items.get(root)?.parent,true);
      return;
    }
    const start=current || nodes.get(root);
    let best=Infinity, next;
    for (const n of nodes.values()) {
      const dx=n.x-start.x,dy=n.y-start.y;
      const [x,y]=direction, forward=x*dx+y*dy;
      const distance=Math.hypot(dx,dy)+Math.abs(y*dx-x*dy);
      if (forward>0 && distance<best) { best=distance; next=n; }
    }
    if (next) {
      follow(next.id);
      reveal(nodes.get(next.id).card,Infinity);
    }
  }
  function hide() {
    clearWire();
    cleanup(drag);
    first=drag=pinch=safari=null;
    pointers.clear();
    deferred=false;
    if (viewport) {
      viewport.hidden=true;
      world.replaceChildren();
      layer.replaceChildren(marker);
      shown.clear();
    }
    document.body.classList.remove('canvas-mode');
    mapId=''; view=null;
  }
  function controls(id, show) {
    const sw = document.querySelector('#viewSwitch');
    sw.hidden = !id || !document.querySelector('#login').hidden;
    if (sw.hidden) return;
    const next = show ? 'outline' : 'canvas';
    sw.title = show ? 'アウトラインに切り替え' : 'マインドマップに切り替え';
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
      choose(id,next);
      getViews()[id] = {...getViews()[id],mode:next};
      lsSet('in.map47',getViews());
      render();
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
  let suppressClick=false;
  // The layout stays fixed throughout the gesture. Hit-test in world coordinates.
  function destination(d,p) {
    const x=(p.x-view.x)/view.scale, y=(p.y-view.y)/view.scale;
    const centre=nodes.get(mapId);
    for (const n of nodes.values()) {
      if (Math.abs(x-n.x)>n.w/2 || Math.abs(y-n.y)>n.h/2) continue;
      if (d.branch.has(n)) return;
      if (!n.parent || Math.abs(y-n.y)<=n.h/4)
        return {parent:n,side:n.side || (x<0?-1:1)};
      return slot(n,y>n.y);
    }
    function slot(n,after) {
      const list=d.groups.get(n), i=list.indexOf(n)+(after?1:0);
      const prev=list[i-1], next=list[i];
      const line=next ? next.y-next.height/2-14 : prev.y+prev.height/2+14;
      return {parent:n.parent,side:n.side,prev,next,line,x:n.x-n.side*n.w/2,w:n.w};
    }
    for (const list of d.columns) {
      const first=list[0], last=list.at(-1);
      if (d.branch.has(first.parent)) continue;
      const edge=first.x-first.side*first.w/2;
      if ((x-edge)*first.side<0 || (x-edge)*first.side>list.width) continue;
      if (y<first.y-first.height/2-42 || y>last.y+last.height/2+42) continue;
      for (const n of list) if (y<n.y) return slot(n,false);
      return slot(last,true);
    }
    const side=x<0?-1:1, edge=centre.w/2+92;
    if (!centre.children.some(n=>n.side===side) && Math.abs(y)<42 &&
        Math.abs(x)>=edge && Math.abs(x)<=edge+d.node.w)
      return {parent:centre,side,line:0,x:side*edge,w:d.node.w};
  }

  function preview(d) {
    if (d.drawing) return previewLine(d);
    const p=d.point, g=d.ghost;
    const t=inside(p) && destination(d,p);
    g.style.left=(p.x-view.x)/view.scale-d.offsetX+'px';
    g.style.top=(p.y-view.y)/view.scale-d.offsetY+'px';
    const last=d.targetSlot;
    if (last?.parent===t?.parent && last?.line===t?.line && last?.side===t?.side) return;
    d.targetSlot=t;
    d.highlight?.classList.remove('drop-child');
    d.guide.replaceChildren();
    if (!t) return;
    if (t.line==null) {
      d.highlight=t.parent.card;
      d.highlight.classList.add('drop-child');
      return;
    }
    const a=t.parent, start=a.x+t.side*a.w/2, mid=(start+t.x)/2;
    svg('path',{class:'wire',d:'M'+start+' '+a.y+' C'+mid+' '+a.y+' '+mid+' '+t.line+' '+t.x+' '+t.line},d.guide);
    svg('line',{x1:t.x,x2:t.x+t.side*t.w,y1:t.line,y2:t.line,stroke:'var(--acc)',
      'stroke-width':3,'vector-effect':'non-scaling-stroke'},d.guide);
  }
  function inside(p) {
    return p.x>=0 && p.x<viewport.clientWidth && p.y>=safeTop() && p.y<safeBottom();
  }
  function scrollDrag(d) {
    d.frame=null;
    const p=d.point;
    if (!inside(p)) return;
    const speed=(a,b)=>clamp((44-a)/5,0,9)-clamp((44-b)/5,0,9);
    const dx=speed(p.x,viewport.clientWidth-p.x), dy=speed(p.y-safeTop(),safeBottom()-p.y);
    if (!dx && !dy) return;
    view.x+=dx; view.y+=dy; apply(); preview(d);
    d.frame=requestAnimationFrame(()=>scrollDrag(d));
  }
  function lift(d) {
    if (drag!==d || d.ghost || !d.node.card.isConnected) return;
    finishNavigationEdit();
    if (drag!==d || !d.node.card.isConnected) return;
    // Text finished just now may have become a new row: compare drops with these rows.
    const index=Tasks.indexRows().children;
    for (const n of nodes.values()) n.childIds=(index.get(n.id) || []).map(r=>r.id);
    first=null;
    d.branch=new Set([d.node]);
    d.columns=[]; d.groups=new Map();
    for (const n of nodes.values()) {
      if (d.branch.has(n.parent)) d.branch.add(n);
      for (const side of [1,-1]) {
        const list=n.children.filter(c=>c.side===side);
        if (!list.length) continue;
        list.width=Math.max(...list.map(c=>c.w));
        d.columns.push(list);
        for (const c of list) d.groups.set(c,list);
      }
    }
    d.offsetX=(d.start.x-view.x)/view.scale-d.node.x+d.node.w/2;
    d.offsetY=(d.start.y-view.y)/view.scale-d.node.y+d.node.h/2;
    d.ghost=d.node.card.cloneNode(true);
    d.ghost.classList.remove('reading');
    d.ghost.classList.add('ghost');
    d.ghost.removeAttribute('data-id');
    viewport.classList.add('moving-card');
    world.append(d.ghost);
    d.guide=svg('g',{});
    for (const n of d.branch) n.card.classList.add('moving');
    d.point=d.start;
    preview(d);
  }
  function cleanup(d) {
    clearTimeout(d?.timer);
    if (d?.drawing) {
      cancelAnimationFrame(d.frame);
      d.line?.remove();
      d.highlight?.classList.remove('line-target');
      viewport.classList.remove('drawing');
      return;
    }
    if (!d?.ghost) return;
    cancelAnimationFrame(d.frame);
    d.highlight?.classList.remove('drop-child');
    viewport.classList.remove('moving-card');
    d.guide.remove(); d.ghost.remove();
    for (const n of d.branch) n.card.classList.remove('moving');
  }
  function abortGesture() {
    cleanup(drag);
    first=drag=pinch=null;
    pointers.clear();
    releaseRender();
  }

  // Check the captured tree against live rows, including both sides of the gap.
  function drop(d,t) {
    const fail=()=>toast('動かせませんでした');
    const row=liveRow(d.item), parent=t.parent.id;
    if (!row || dateOf(row) || row.parent!==d.node.parent.id || !canParent(row.id,parent)) return fail();
    for (const n of [t.parent,t.prev,t.next]) {
      if (n && (!liveRow(n.id) || liveRow(n.id).parent!==n.parentId)) return fail();
    }
    const rows=kids(parent);
    if (rows.length!==t.parent.childIds.length || rows.some((r,i)=>r.id!==t.parent.childIds[i])) return fail();
    // The visible gap already contains this card. Hidden siblings must stay put.
    if (t.prev===d.node || t.next===d.node) return;
    const dest=rows.filter(r=>r!==row);
    const at=t.next ? dest.findIndex(r=>r.id===t.next.id) :
      t.prev ? dest.findIndex(r=>r.id===t.prev.id)+1 : dest.length;
    dest.splice(at,0,row);
    const changed=dest.some((r,i)=>r!==rows[i]);
    const sideChange=t.line!=null && parent===mapId && row.parent===parent && d.node.side!==t.side;
    if (!changed && !sideChange) return;
    act(()=>{
      touch(row);
      pending.move={id:row.id,map:mapId,side:session.sides.get(row.id),from:parent};
      if (changed) {
        const old=row.parent;
        row.parent=parent;
        renumber(dest);
        // renumber only saves rows whose numeric order changed.
        if (old!==parent && pending.get(row.id).order===row.order) save(row);
      }
      if (parent===mapId) session.sides.set(row.id,t.side);
    });
    const step=undoStack.at(-1);
    select(row.id); SideEditor.follow(row.id);
    render();
    // Inside a closed card the row is out of sight: keep the keyboard on that card.
    if (!nodes.has(row.id)) follow(parent);
    const card=nodes.get(row.id)?.card;
    if (card) reveal(card,Infinity);
    toast('動かしました','元に戻す',()=>{ if (undoStack.at(-1)===step) undo(); });
  }
  function restoreMove(snap,back) {
    const {map,id,side,from}=snap.move, s=sessions.get(map);
    const row=liveRow(id), before=snap.get(id);
    if (!row || row.parent!==from || !canParent(id,before.parent)) {
      toast('動かせませんでした');
      return;
    }
    back.move={map,id,side:s?.sides.get(id),from:before.parent};
    for (const [key,r] of snap) {
      const cur=items.get(key);
      // A neighbour deleted or moved elsewhere since then keeps its own place.
      if (key!==id && liveRow(key)?.parent!==r.parent) continue;
      back.set(key,{...cur});
      if (cur.parent!==r.parent || cur.order!==r.order) save({...cur,parent:r.parent,order:r.order});
    }
    if (s) {
      if (side) s.sides.set(id,side); else s.sides.delete(id);
      s.selected=id;
      if (view && mapId===map) SideEditor.follow(id);
    }
  }
  function canParent(id,parent) {
    const seen=new Set([id]);
    for (let r=items.get(parent); r; r=items.get(r.parent)) {
      if (!alive(r) || seen.has(r.id)) return false;
      seen.add(r.id);
    }
    return items.has(parent);
  }

  function down(e) {
    if (erase.contains(e.target)) return;
    if (e.target.closest('.writing') || e.button!==0 || button.contains(e.target)) return;
    if (SideEditor.active()) SideEditor.finish();
    e.preventDefault();
    const p=point(e);
    viewport.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,p);
    if (pointers.size>1) {
      cleanup(drag);
      first=drag=null;
      pinch=midpoint();
      return;
    }
    const card=e.target.closest('.canvas-card');
    const link=e.target.closest('.canvas-link');
    const box=card?.querySelector('.canvas-box')?.getBoundingClientRect();
    const check=box && !e.target.closest('.canvas-title,.canvas-due,.canvas-mark span+span') &&
      Math.abs(e.clientX-box.left-box.width/2)<=15 && Math.abs(e.clientY-box.top-box.height/2)<=15;
    drag={id:e.pointerId,start:p,x:view.x,y:view.y,item:card?.dataset.id,
      fold:!!e.target.closest('.fold'),target:link?.dataset.target,check};
    if (handle.contains(e.target)) {
      drag.item=session.selected;
      drag.drawing=true;
      return;
    }
    drag.wire=e.target.wire;
    const n=nodes.get(drag.item);
    if (n?.parent && !drag.fold && !check && !link && !e.target.closest('button,a') &&
        !viewport.classList.contains('tiny') && !dateOf(n.it) && liveRow(n.id) && !isDraft(n.id)) {
      drag.node=n;
      drag.touch=e.pointerType!=='mouse';
      if (drag.touch) drag.timer=setTimeout(lift,400,drag);
    }
  }
  function move(e) {
    if (!pointers.has(e.pointerId)) return;
    e.preventDefault(); const p = point(e); pointers.set(e.pointerId,p);
    if (pinch && pointers.size >= 2) {
      const n = midpoint(); changeScale(view.scale * n.d / pinch.d, pinch,n); pinch = n; return;
    }
    if (!drag || drag.id !== e.pointerId || pinch) return;
    const dx = p.x-drag.start.x, dy = p.y-drag.start.y;
    if (!drag.moved && Math.hypot(dx,dy) < (drag.ghost ? 1 : 8)) return;
    clearTimeout(drag.timer);
    if (drag.node && !drag.touch && !drag.moved) lift(drag);
    if (drag?.drawing) viewport.classList.add('drawing');
    if (drag?.drawing || drag?.ghost) {
      drag.moved=true;
      drag.point=p;
      preview(drag);
      if (!drag.frame) drag.frame=requestAnimationFrame(scrollDrag.bind(null,drag));
      return;
    }
    if (!drag) return;
    first=null;
    drag.moved=true;
    view.x=drag.x+dx;
    view.y=drag.y+dy;
    apply();
  }
  function end(e,cancelled) {
    if (!pointers.delete(e.pointerId)) return;
    suppressClick=true;
    const d=drag;
    if (!pointers.size) pinch=drag=null;
    const target=d?.drawing && !cancelled && d.moved && lineTarget(d,point(e));
    cleanup(d);
    if (d?.drawing) {
      // The dot covers part of its card: a plain press there still counts as the card.
      if (!cancelled && !d.moved) tap(d,e);
      else first=null;
      if (target) changeLine(d.item,target,false);
      remember();
    } else if (d?.ghost) {
      const p=point(e);
      const target=!cancelled && d.moved && inside(p) && destination(d,p);
      if (target) drop(d,target);
      remember();
    } else if (!cancelled && d && !d.moved && d.id===e.pointerId) tap(d,e);
    else remember();
    releaseRender();
  }
  function tap(d,e) {
    if (d.wire) return chooseWire(d);
    Tasks.closeMap();
    const again=first && e.timeStamp-first.time<400 &&
      Math.hypot(first.x-d.start.x,first.y-d.start.y)<24;
    // The first press may have slid a half-hidden card into view, away from the pointer.
    if (again && first.slid) d={...d,item:first.item,fold:null,check:null,target:null};
    const n=nodes.get(d.item);
    if (d.item && (!n || !liveRow(d.item) && !dateFromId(d.item))) return;
    const twice=again && first.item===d.item;
    first=null;
    if (d.fold && n) {
      anchor=n;
      folds[n.id]=!n.open;
      lsSet('in.mapFolds',folds);
      scheduleCards(); // includes text that is still waiting to be saved
      return;
    }
    if (n && !viewport.classList.contains('tiny')) {
      if (d.check && state(n.it)!=='none') {
        finishNavigationEdit();
        Tasks.change(n.id,toggleBox,null,()=>render());
        return;
      }
      if (d.target && liveRow(d.target) && links(liveRow(n.id)?.title || '').some(l=>l.id===d.target)) {
        centreOn(d.target);
        return;
      }
    }
    if (!twice) first={item:d.item,time:e.timeStamp,...d.start};
    if (!n) {
      follow(null);
      if (twice) {
        CardSheet.close();
        if (CardSheet.wide.matches) startEdit(root,true,true); else beginCard();
      }
      return;
    }
    follow(n.id);
    if (CardSheet.wide.matches && nodes.has(n.id)) {
      const {x,y}=view;
      reveal(nodes.get(n.id).card, Infinity);
      if (first) first.slid=view.x!==x || view.y!==y;
    }
    if (!CardSheet.wide.matches) CardSheet.open(root,n.card);
    else if (twice) startEdit(n.id);
  }
  function bind() {
    layer = svg('svg', {id:'canvasLines','aria-hidden':'true'}, viewport);
    world.before(layer);
    marker = svg('marker', {id:'lineArrow',viewBox:'0 0 8 8',refX:8,refY:4,
      orient:'auto-start-reverse',markerWidth:8,markerHeight:8,markerUnits:'userSpaceOnUse'});
    svg('path',{d:'M0 0 L8 4 L0 8 Z',fill:'var(--acc)'},marker);
    // A sheet or a new page can appear under the finger before the compatibility click.
    window.addEventListener('pointerdown',()=>{ suppressClick=false; },true);
    document.addEventListener('click',e=>{
      if (!suppressClick || !e.detail) return;
      suppressClick=false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },true);
    button=document.createElement('button');
    button.id='mapFocus';
    button.textContent='これを中心にする';
    button.onclick=()=>centreOn(session.selected);
    handle=document.createElement('div');
    handle.id='lineHandle';
    handle.title='線を引く';
    erase=document.createElement('button');
    erase.id='eraseLine';
    erase.hidden=true;
    erase.textContent='線を消す';
    erase.onclick=()=>{
      if (!selectedWire) return;
      const {a,b}=selectedWire;
      clearWire();
      changeLine(a,b,true);
    };
    viewport.append(button,handle,erase);
    window.addEventListener('pointerdown',e=>{
      if (!erase.contains(e.target)) clearWire();
      if (drag?.drawing && e.pointerId!==drag.id &&
          (!viewport.contains(e.target) || button.contains(e.target))) abortGesture();
    },true);
    document.addEventListener('keydown',keydown);
    new ResizeObserver(()=>{ if (view) positionButton(); }).observe(viewport);
    window.addEventListener('keydown',e=>{
      if (selectedWire && ['Escape','Delete','Backspace'].includes(e.key)) {
        if (e.key==='Escape') clearWire();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (!drag?.node && !drag?.drawing) return;
      if (e.key==='Escape') { e.preventDefault(); e.stopImmediatePropagation(); abortGesture(); }
      else if (drag.ghost || drag.drawing) { e.preventDefault(); e.stopImmediatePropagation(); }
    },true);
    for (const event of ['pagehide','blur','hashchange']) window.addEventListener(event,abortGesture);
    document.addEventListener('visibilitychange',()=>{ if (document.hidden) abortGesture(); });
    viewport.addEventListener('pointerdown',down);
    viewport.addEventListener('pointermove',move);
    viewport.addEventListener('pointerup',e=>end(e,false));
    viewport.addEventListener('pointercancel',e=>end(e,true));
    viewport.addEventListener('lostpointercapture',e=>end(e,true));
    viewport.addEventListener('wheel',e=>{
      first=null;
      e.preventDefault(); if (busy()) return;
      if (e.ctrlKey || e.metaKey) { const p=point(e); changeScale(view.scale*Math.exp(-e.deltaY*.002),p,p); }
      else { const unit=e.deltaMode===1?16:e.deltaMode===2?viewport.clientHeight:1; view.x-=e.deltaX*unit; view.y-=e.deltaY*unit; apply(); }
      remember();
    },{passive:false});
    viewport.addEventListener('gesturestart',e=>{ e.preventDefault(); first = null; if (pointers.size) return; safari={scale:view.scale,point:point(e)}; },{passive:false});
    viewport.addEventListener('gesturechange',e=>{ e.preventDefault(); if (!safari) return; const p=point(e); changeScale(safari.scale*e.scale,safari.point,p); safari.point=p; remember(); },{passive:false});
    viewport.addEventListener('gestureend',e=>{ e.preventDefault(); safari=null; remember(); releaseRender(); },{passive:false});
    new ResizeObserver(revealAfterResize).observe(viewport);
    window.addEventListener('resize',layoutViewport); window.visualViewport?.addEventListener('resize',layoutViewport);
  }
  function reveal(card, bottom) {
    const r = card.getBoundingClientRect(), v = viewport.getBoundingClientRect();
    const sheetTop = $('#cardSheet').getBoundingClientRect().top || Infinity;
    // For oversized cards keep the beginning readable.
    const shift = (start, end, low, high) => Math.max(low - start, Math.min(0, high - end));
    view.x += shift(r.left, r.right, v.left + 8, v.right - 8);
    view.y += shift(r.top, r.bottom, safeTop() + 8, Math.min(v.bottom, safeBottom(), sheetTop, bottom) - 8);
    apply(); remember();
  }
  return {restoreLine,restoreMove,refreshEdit,editor,finish,input,editKey,selected,editing:()=>edit, scheduleCards,mode,controls,draw,hide,busy,requestRender,releaseRender,choose,reveal,centreOn,select};
})();
