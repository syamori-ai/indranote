// Card list and editor. All access to app.js starts after init().
'use strict';
const Cards = (() => {
  const page = 'cards', batch = 60;
  const host = document.getElementById(page);
  const grid = document.getElementById('cardGrid');
  const tools = document.getElementById('cardTools');
  const button = document.getElementById('cardsButton');
  let prefs, rows = [], children, pendingOrder = false;
  let entry, top = 0, versions = new Map();

  // Pull replaces updated rows, local edits advance updatedAt.
  function changed() {
    if (versions.size !== items.size) return true;
    for (const it of items.values()) {
      const last = versions.get(it.id);
      if (last?.item !== it || last.time !== it.updatedAt) return true;
    }
    return false;
  }

  function remember() {
    if (current || root !== page || !entry) return;
    top = outlineFrame.scrollTop;
    try { sessionStorage.setItem(entry, String(top)); } catch {}
  }
  function navigate(id) {
    remember();
    trail = [...trail, root];
    const state = {indranoteTrail:trail, cardVisit:id};
    if (id === page) state.cardEntry = 'in.cards.' + newId();
    pushPage(state, id);
    root = id;
    if (id && id !== page) CanvasStage.choose(id, 'outline');
    render();
  }
  function show() {
    if (root === page) { back.click(); return; }
    const origin = {id:root, top:outlineFrame.scrollTop, panel:SideEditor.active() ? SideEditor.target() : null,
      canvas:document.body.classList.contains('canvas-mode')};
    history.replaceState({...history.state, cardOrigin:origin}, '');
    SideEditor.rememberPanel();
    document.activeElement.blur();
    focusId = homeEditId = null;
    showTb(false);
    navigate(page);
  }
  function restoreView(next) {
    if (next === page) SideEditor.rememberPanel();
    const {cardOrigin, cardVisit} = history.state || {};
    if (next && next !== page) {
      if (cardOrigin?.id === next) CanvasStage.choose(next, cardOrigin.canvas ? 'canvas' : 'outline');
      else if (cardVisit === next) CanvasStage.choose(next, 'outline');
    }
  }
  // Keep the list mounted, but lend its one real editing frame to the dialog.
  let current = null, background, outside, leaving, deferred = false, base = 0;
  const stack = [];
  const target = () => current;
  const valid = id => alive(items.get(id)) && !Tasks.inTrash(items.get(id));
  function openCard(id, restore) {
    if (!valid(id) || current || leaving) return;
    remember();
    // Forward can leave the list on an entry that once held a card.
    base = history.state?.cardDepth || 0;
    background = document.createElement('div');
    background.id = 'cardBackground';
    background.className = 'scroll-frame';
    outlineFrame.before(background);
    background.append(host);
    outlineFrame.prepend($('#cardHead'));
    $('#cardWindow').append(outlineFrame, $('#tb'));
    $('#cardHead').hidden = $('#cardOverlay').hidden = false;
    document.body.classList.add('card-open');
    for (const el of [background, $('header'), $('#side')]) el.inert = true;
    background.scrollTop = top;
    setFull(false);
    setPreview(lsGet('in.cardPreview', true));
    if (restore) {
      base = restore.base;
      stack.push(...restore.stack);
      current = id;
      render();
      outlineFrame.scrollTop = restore.top;
    } else visit(id);
  }
  // Search borrows the same outline. Keep the dialog stack on its Back entry.
  function suspendForSearch() {
    if (!current) return;
    const returnCard = {id:current, base, stack, top:outlineFrame.scrollTop};
    history.replaceState({...history.state, returnCard}, '');
    restoreList();
  }
  function flush() {
    if (focusId && document.activeElement === elOf(focusId)) flushText(focusId);
    for (const id of Object.keys(textTimers)) act(() => flushText(id));
  }
  function finish() {
    flush();
    if (pickerOpen) closePicker(false);
    if (cmd) closeCmd();
    if (Tasks.picking()) Tasks.closeCalendar();
    if (StatusMenu.active()) StatusMenu.close();
    document.activeElement.blur();
    focusId = homeEditId = draft = null;
    draftFirst = false;
    deferred = false;
    showTb(false);
  }
  function visit(id) {
    if (!valid(id) || current === id || leaving) return;
    finish();
    if (current) stack.push({id:current, top:outlineFrame.scrollTop});
    current = id;
    clearForward();
    history.pushState({...history.state, returnCard:null, cardDepth:base + stack.length + 1}, '');
    render();
    outlineFrame.scrollTop = 0;
    $('#cardClose').focus({preventScroll:true});
  }
  function heading() {
    const path = $('#cardPath');
    path.replaceChildren();
    for (const ancestor of panelPathFor('', current).slice(0, -1)) {
      if (!ancestor.id) continue;
      if (path.childNodes.length) path.append(' › ');
      const b = document.createElement('button');
      b.textContent = plainTitle(ancestor.title) || '（無題）';
      b.onclick = () => visit(ancestor.id);
      path.append(b);
    }
    path.hidden = !path.childNodes.length;
    path.scrollLeft = path.scrollWidth;
    const it = items.get(current);
    const title = node(it, true);
    // Calendar roots reached through the path have a fixed date title.
    if (dateOf(it)) title.querySelector('.t').contentEditable = 'false';
    $('#cardHeading').replaceChildren(title);
    $('#cardBack').hidden = !stack.length;
  }
  function addLine(first = false) {
    flush();
    draftFirst = first;
    if (!draft) {
      draft = blank(newId());
      draft.parent = current;
    }
    focusId = draft.id;
    focusOff = 0;
    render();
    queueReveal();
  }
  function close(enter = false) {
    if (!current || leaving) return;
    finish();
    leaving = {enter};
    history.go(-stack.length - 1);
  }
  function restoreList() {
    const id = current, enter = leaving?.enter;
    finish();
    current = leaving = null;
    stack.length = 0;
    $('#cardOverlay').hidden = $('#cardHead').hidden = true;
    $('#cardHeading').replaceChildren();
    $('#cardOverlay').after($('#cardHead'));
    background.before(outlineFrame);
    $('#list').before(host);
    background.remove();
    $('#picker').before($('#tb'));
    document.body.classList.remove('card-open');
    $('header').inert = $('#side').inert = false;
    render();
    background = null;
    if (enter && valid(id)) {
      if (hasKids(id)) navigate(id);
      else Tasks.visit(id, navigate);
    }
  }
  function afterSync() {
    if (!current) return false;
    if (!valid(current)) {
      close();
      toast('この行は削除されました');
    } else if (document.activeElement.matches('.t') || cmd || pickerOpen || selectingDue()) {
      deferred = true;
    } else {
      focusId = null;
      deferred = false;
      render();
    }
    return true;
  }
  function setFull(on) {
    $('#cardWindow').classList.toggle('full', on);
    $('#cardFull').ariaPressed = String(on);
  }
  function setPreview(on) {
    const b = $('#cardMode');
    $('#cardWindow').classList.toggle('preview', on);
    b.innerHTML = on ? '✎<span>エディット</span>' : '☰<span>プレビュー</span>';
    b.setAttribute('aria-label', (on ? 'エディット' : 'プレビュー') + 'に切り替え');
  }
  function initWindow() {
    const overlay = $('#cardOverlay'), box = $('#cardWindow');
    $('#cardClose').onclick = () => close();
    $('#cardEnter').onclick = () => close(true);
    $('#cardBack').onclick = () => { flush(); history.back(); };
    $('#cardFull').onclick = () => {
      setFull(!box.classList.contains('full'));
      queueReveal();
    };
    $('#cardMode').onclick = () => {
      const edit = document.activeElement.closest('.t');
      const anchor = edit || [...$('#list').querySelectorAll('.row')].find(r =>
        r.getBoundingClientRect().bottom > outlineFrame.getBoundingClientRect().top);
      const y = anchor?.getBoundingClientRect().top;
      const preview = !box.classList.contains('preview');
      setPreview(preview);
      lsSet('in.cardPreview', preview);
      if (anchor) outlineFrame.scrollTop += anchor.getBoundingClientRect().top - y;
      if (edit) queueReveal();
    };
    overlay.onpointerdown = e => {
      outside = e.target === overlay ? e.pointerId : null;
      if (outside != null || e.target.closest('#cardNav')) e.preventDefault();
    };
    overlay.onpointerup = e => {
      if (outside === e.pointerId && document.elementFromPoint(e.clientX, e.clientY) === overlay) close();
      outside = null;
    };
    overlay.onpointercancel = () => { outside = null; };
    $('#list').addEventListener('click', e => {
      if (current && e.target === $('#list') && getSelection().isCollapsed) addLine();
    });
    box.addEventListener('focusout', () => setTimeout(() => {
      if (deferred && current && !leaving) afterSync();
    }, 150));
    window.addEventListener('keydown', e => {
      // Escape also cancels a Japanese conversion.
      if (!current || Search.isOpen() || e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      if (key === 'escape' && !pickerOpen && !cmd && !Tasks.picking() && !StatusMenu.active()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      } else if ((e.metaKey || e.ctrlKey) && (key === 'k' || key === 'z' && !pickerOpen)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (key === 'z') doAction(e.shiftKey ? 'redo' : 'undo');
      }
    }, true);
    for (const event of ['pagehide','visibilitychange']) window.addEventListener(event, () => {
      if (current) flush();
    });
    window.addEventListener('popstate', e => {
      const depth = (e.state?.cardDepth || 0) - base;
      if (!current) {
        const saved = e.state?.returnCard;
        if (saved) setTimeout(() => {
          if (root === page && history.state?.returnCard?.id === saved.id) openCard(saved.id, saved);
        }, 0);
        return;
      }
      if (depth <= 0 || leaving) return restoreList();
      if (depth > stack.length) return;
      finish();
      const previous = stack[depth - 1];
      stack.length = depth - 1;
      current = previous.id;
      if (!valid(current)) return close();
      render();
      outlineFrame.scrollTop = previous.top;
    });
    // A reload should return to the list without leaving extra Back steps.
    if (root === page && history.state?.cardDepth) history.go(-history.state.cardDepth);
    initDrag(box);
  }

  // A dot tap navigates. A drag reorders siblings as one undoable operation.
  function initDrag(box) {
    let drag;
    box.addEventListener('pointerdown', e => {
      if (!e.target.matches('#list .dot') || e.button || !e.isPrimary || box.classList.contains('preview')) return;
      const row = e.target.closest('.row');
      if (isDraft(row.dataset.id)) return;
      e.target.setPointerCapture(e.pointerId);
      drag = {row, pointer:e.pointerId, y:e.clientY};
    });
    box.addEventListener('pointermove', e => {
      if (drag?.pointer !== e.pointerId || (!drag.moved && Math.abs(e.clientY - drag.y) < 6)) return;
      drag.moved = true;
      drag.to?.classList.remove('drop-before','drop-after');
      const row = document.elementFromPoint(e.clientX, e.clientY)?.closest('#list .row');
      drag.to = null;
      if (!row || row === drag.row || isDraft(row.dataset.id) ||
          row.parentElement.parentElement !== drag.row.parentElement.parentElement) return;
      drag.to = row;
      drag.after = !!(drag.row.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
      row.classList.add(drag.after ? 'drop-after' : 'drop-before');
    });
    box.addEventListener('lostpointercapture', () => {
      drag?.to?.classList.remove('drop-before','drop-after');
      drag = null;
    });
    box.addEventListener('pointerup', e => {
      if (drag?.pointer !== e.pointerId || !drag.moved) return;
      const {row, to} = drag;
      row.querySelector('.dot').onclick = null;
      flush();
      const it = items.get(row.dataset.id);
      const dest = items.get(to?.dataset.id);
      if (alive(it) && alive(dest) && it.parent === dest.parent) {
        const group = siblingsOf(it), index = group.indexOf(dest);
        group.splice(group.indexOf(it), 1);
        group.splice(index, 0, it);
        act(() => renumber(group));
      }
      drag = null;
      render();
    });
  }
  function title(it) {
    if (!it.title.trim()) return '（無題）';
    let text = '';
    for (const {kind, raw, id} of parseTitle(it.title).parts) {
      if (id) {
        const ref = items.get(id);
        text += alive(ref) ? plainTitle(ref.title) || '（無題）' : '（削除済み）';
      } else text += kind === 'web' ? webLabel(raw) : raw;
    }
    return text;
  }
  function collect(index) {
    children = index.children;
    const result = [];
    // Starting from live roots skips entire deleted subtrees.
    const stack = [...index.roots];
    while (stack.length) {
      const it = stack.pop(), all = children.get(it.id) || [];
      for (const child of all) stack.push(child);
      const kids = all.filter(child => !divider(child.title));
      if (divider(it.title) || dateOf(it) || (!it.title.trim() && !kids.length)) continue;
      if (!prefs.showChildren) {
        const parent = items.get(it.parent);
        if (parent && !dateOf(parent) &&
            !kids.some(child => child.title.trim() || children.has(child.id))) continue;
      }
      const s = state(it), finished = s === 'done' || s === 'cancel';
      if (finished && !prefs.finished) continue;
      if (prefs.filter !== 'all' && prefs.filter !== (s === 'none' ? 'memo' : 'task')) continue;
      let time = it[prefs.sort] || '';
      if (prefs.sort === 'updatedAt') {
        for (const child of kids) if (child.updatedAt > time) time = child.updatedAt;
      }
      result.push({it, s, finished, time});
    }
    return result.sort((a,b) => b.time.localeCompare(a.time) || index.order.get(a.it.id) - index.order.get(b.it.id));
  }
  function paintCard(node, {it, s, finished}) {
    const kids = (children.get(it.id) || []).filter(child => !divider(child.title)), parent = items.get(it.parent);
    const mark = s === 'none' ? '' : (s === 'done' ? '☑ ' : s === 'cancel' ? '☒ ' : '☐ ') + StatusMenu.label(it);
    const meta = [mark, it.due && '期日 ' + Tasks.localDay(it.due).slice(5).replace('-', '/'),
      isWebUrl(it.contextUrl?.trim() || '') && '↗'].filter(Boolean).join('  ');
    const lines = [['cardMeta', meta], ['cardName' + (finished ? ' finished' : '') + (kids.length ? '' : ' leaf'), title(it)]];
    for (const child of kids.slice(0,3)) lines.push(['', title(child)]);
    if (kids.length > 3) lines.push(['', 'ほか' + (kids.length - 3) + '行']);
    lines.push(['cardParent', parent ? title(parent) : 'ホーム']);
    const signature = JSON.stringify([it.color, lines]);
    if (node.signature === signature) return;
    node.signature = signature;
    showColor(node, it);
    node.replaceChildren(...lines.map(([className, textContent]) =>
      Object.assign(document.createElement('span'), {className, textContent})));
  }
  function createCard(row) {
    const node = document.createElement('button');
    const id = row.it.id;
    node.dataset.card = id;
    onOutlineClick(node, () => openCard(id));
    paintCard(node, row);
    return node;
  }
  function append(end) {
    const fragment = document.createDocumentFragment();
    for (let i = grid.childElementCount; i < Math.min(rows.length, end); i++) {
      fragment.append(createCard(rows[i]));
    }
    if (fragment.childElementCount) grid.append(fragment);
  }
  function refresh(index, keep) {
    versions = new Map();
    for (const item of items.values()) versions.set(item.id, {item, time:item.updatedAt});
    const next = collect(index);
    const count = next.length + '枚';
    if ($('#cardCount').textContent !== count) $('#cardCount').textContent = count;
    // Keep survivors in their slots while reading. Apply the newest order at the top.
    const byId = new Map(next.map(row => [row.it.id, row]));
    if (keep) {
      const slots = rows.map(({it}) => {
        const row = byId.get(it.id);
        byId.delete(it.id);
        return row;
      });
      // Fill deleted slots without shifting the visible grid.
      const added = [...byId.values()];
      for (let i = 0; i < slots.length; i++) {
        while (slots.length && !slots.at(-1)) slots.pop();
        if (i < slots.length && !slots[i]) slots[i] = added.pop() || slots.pop();
      }
      rows = slots.concat(added);
    } else rows = next;
    pendingOrder = keep && rows.some((row,i) => row !== next[i]);
    if (!rows.length) {
      if (!grid.querySelector('p')) grid.replaceChildren(Object.assign(document.createElement('p'), {textContent:'カードはありません'}));
      return;
    }
    if (!grid.childElementCount) return append(batch);
    const existing = new Map(Array.from(grid.children, node => [node.dataset.card, node]));
    const end = Math.min(rows.length, Math.max(batch, existing.size));
    for (let i = 0; i < end; i++) {
      const id = rows[i].it.id, node = existing.get(id);
      if (!node) {
        grid.insertBefore(createCard(rows[i]), grid.children[i] || null);
      } else {
        existing.delete(id);
        if (grid.children[i] !== node) grid.insertBefore(node, grid.children[i]);
        paintCard(node, rows[i]);
      }
    }
    for (const node of existing.values()) node.remove();
  }
  function draw(index, previous, previousTop) {
    if (current) return;
    host.hidden = root !== page || !$('#login').hidden;
    button.setAttribute('aria-label', host.hidden ? 'カード一覧' : 'カード一覧を閉じる');
    if (host.hidden) {
      button.removeAttribute('aria-current');
      const origin = history.state?.cardOrigin;
      if ((previous === page || previous === undefined) && origin?.id === root) outlineFrame.scrollTop = origin.top;
      return;
    }
    button.setAttribute('aria-current','page');
    if (previous !== page) {
      entry = history.state?.cardEntry || 'in.cards.direct';
      try { top = Number(sessionStorage.getItem(entry)) || 0; } catch { top = 0; }
      if (!top) { grid.replaceChildren(); rows = []; }
    } else if (!background) top = previousTop;
    if (previous !== page || changed()) refresh(index, top > 0);
    while (grid.childElementCount < rows.length && outlineFrame.scrollHeight < top + outlineFrame.clientHeight)
      append(grid.childElementCount + batch);
    outlineFrame.scrollTop = top;
  }
  function controls() {
    for (const b of tools.querySelectorAll('button')) {
      b.ariaPressed = String(b.dataset.sort ? prefs.sort === b.dataset.sort :
        b.dataset.filter ? prefs.filter === b.dataset.filter : prefs[b.dataset.toggle]);
    }
  }
  function init() {
    prefs = {sort:'updatedAt', filter:'all', finished:false, showChildren:false, ...lsGet('in.cards', {})};
    controls();
    // A reload between visits clears the panel's in-memory return stack.
    const origin = history.state?.cardOrigin;
    if (origin?.id === root && origin.canvas && !history.state.viewMode) {
      CanvasStage.choose(root, 'canvas');
      if (origin.panel != null) queueMicrotask(() => {
        if (root !== origin.id || !CardSheet.wide.matches || SideEditor.active()) return;
        SideEditor.open(root, origin.panel);
        outlineFrame.scrollTop = origin.top;
      });
    }
    initWindow();
    button.onclick = show;
    button.onmousedown = e => e.preventDefault();
    tools.onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.sort) prefs.sort = b.dataset.sort;
      else if (b.dataset.filter) prefs.filter = b.dataset.filter;
      else prefs[b.dataset.toggle] = !prefs[b.dataset.toggle];
      lsSet('in.cards', prefs);
      controls();
      outlineFrame.scrollTop = 0;
      grid.replaceChildren();
      refresh(Tasks.indexRows(), false);
      remember();
    };
    outlineFrame.addEventListener('scroll', () => {
      if (current || root !== page) return;
      remember();
      if (!top && pendingOrder) refresh(Tasks.indexRows(), false);
      if (outlineFrame.scrollHeight - top - outlineFrame.clientHeight < 600) append(grid.childElementCount + batch);
    });
    window.addEventListener('pagehide', remember);
    grid.onkeydown = e => {
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
      const delta = {ArrowDown:columns, ArrowUp:-columns, ArrowLeft:-1, ArrowRight:1}[e.key];
      const i = Array.prototype.indexOf.call(grid.children, e.target) + delta;
      if (i >= grid.childElementCount) append(i + batch);
      grid.children[i]?.focus();
    };
  }
  return {suspendForSearch, page, init, draw, restoreView, target, visit, heading, addLine, afterSync};
})();
