// Read-only page. All access to app.js starts after init().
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
    if (root !== page || !entry) return;
    top = outlineFrame.scrollTop;
    try { sessionStorage.setItem(entry, String(top)); } catch {}
  }
  function navigate(id) {
    remember();
    trail = [...trail, root];
    const state = {indranoteTrail:trail, cardVisit:id};
    if (id === page) state.cardEntry = 'in.cards.' + newId();
    history.pushState(state, '', '#' + encodeURIComponent(id));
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
  function openCard(id) {
    const it = items.get(id);
    if (!alive(it) || Tasks.inTrash(it)) return;
    if (hasKids(id)) navigate(id);
    else Tasks.visit(id, navigate);
  }

  function title(it) {
    if (!it.title.trim()) return '（無題）';
    let text = '';
    for (const {kind, raw, id} of titleParts(it.title)) {
      if (id) {
        const ref = items.get(id);
        text += alive(ref) ? ref.title || '（無題）' : '（削除済み）';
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
      const it = stack.pop(), kids = children.get(it.id) || [];
      for (const child of kids) stack.push(child);
      if (dateOf(it) || (!it.title.trim() && !kids.length)) continue;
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
    const kids = children.get(it.id) || [], parent = items.get(it.parent);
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
    } else top = previousTop;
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
    if (origin?.id === root && origin.canvas) {
      CanvasStage.choose(root, 'canvas');
      if (origin.panel != null) queueMicrotask(() => {
        if (root !== origin.id || !CardSheet.wide.matches || SideEditor.active()) return;
        SideEditor.open(root, origin.panel);
        outlineFrame.scrollTop = origin.top;
      });
    }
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
      if (root !== page) return;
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
  return {page, init, draw, restoreView};
})();
