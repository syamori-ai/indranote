// Read-only projections of Items. No synthetic rows are inserted into the outline.
'use strict';
const Tasks = (() => {
  const page = 'tasks';
  const labels = ['期限切れ', '今日', '期限間近', 'それより先', '期日なし'];
  const pad = n => String(n).padStart(2, '0');
  function localDay(value) {
    if (validDay(value)) return value;
    const d = new Date(value);
    return value && Number.isFinite(+d) ? d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate()) : '';
  }
  function inTrash(it) {
    const seen = new Set();
    while (it) {
      if (it.deletedAt || seen.has(it.id)) return true;
      seen.add(it.id);
      it = items.get(it.parent);
    }
    return false;
  }
  // Preview text before the outline's delayed save without writing to Items.
  function currentTitle(it) {
    const t = it && textTimers[it.id] && elOf(it.id);
    return t ? editorTitle(t) : it?.title || '';
  }
  const expanded = new Set();
  // Share one index with the outline during a render. No cache across edits.
  function indexRows() {
    const children = new Map(), roots = [], order = new Map();
    for (const it of items.values()) {
      if (it.deletedAt || isDraft(it.id)) continue;
      order.set(it.id, order.size);
      if (!items.has(it.parent)) roots.push(it);
      const parent = it.parent || '';
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(it);
    }
    for (const group of children.values()) {
      group.sort((a,b) => num(a.order) - num(b.order) || a.createdAt.localeCompare(b.createdAt));
    }
    return {children, roots, order};
  }
  function collect(day, full, summary, {children, roots, order}) {
    const groups = labels.map(() => []), details = [];
    let count = 0;
    // Walk in outline order, carrying the nearest task through non-task rows.
    function walk(it, owner) {
      const kids = children.get(it.id);
      const s = state(it), event = s === 'none', finished = s === 'done' || s === 'cancel';
      const due = validDay(it.due) ? it.due : '';
      const review = s === 'review' ? localDay(it.review) : '';
      const task = !event && !dateOf(it) && (kids || currentTitle(it).trim());
      let next = owner;
      if (task) {
        next = {it, s, finished, children:[], total:0, done:0};
        if (owner) {
          owner.children.push(next);
          if (s !== 'cancel') owner.total++;
          if (s === 'done') owner.done++;
          if (full || summary) details.push([owner.it.id,it.id,s,due,currentTitle(it),expanded.has(it.id)]);
        }
      }
      if (kids) for (const child of kids) walk(child, next);
      if (event) {
        if (it.status || it.check || !due || due < day || dateOf(it) || (!kids && !currentTitle(it).trim())) return;
      } else if (!task) return;
      if (finished && localDay(it.doneAt) !== day) return;
      if (review > day && (!due || due > day)) return;
      if (owner && !due && !event) {
        if (finished && (!owner.finished || localDay(owner.it.doneAt) === day)) return;
        if (!owner.finished && (s === 'later' || (s === 'review' && !review))) return;
      }
      // Subtract calendar dates, independent of daylight saving transitions.
      const days = due ? (Date.parse(due) - Date.parse(day)) / 864e5 : Infinity;
      const group = days < 0 ? 0 : days === 0 || (review && review <= day) ? 1 :
        days <= 7 ? 2 : due ? 3 : 4;
      if (!event && !finished) count++;
      if (!full && group > 2) return;
      const when = !due ? '期日' : days < 0 ? -days + '日超過' : !days ? '今日' :
        days <= 7 ? 'あと' + days + '日' : Number(due.slice(5,7)) + '/' + Number(due.slice(8));
      groups[group].push(event ? {it, s, event, when} : {...next, when});
    }
    for (const it of roots) walk(it, null);
    // Preserve insertion order for equal dates.
    for (const group of groups) group.sort((a,b) => order.get(a.it.id) - order.get(b.it.id));
    for (const group of groups.slice(0,4)) group.sort((a,b) => (a.it.due || '9999-12-31').localeCompare(b.it.due || '9999-12-31'));
    groups[4].sort((a,b) => (b.s === 'now') - (a.s === 'now') || b.it.createdAt.localeCompare(a.it.createdAt));
    return {groups, count, details};
  }

  function element(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  }
  function button(cls, text, label, action) {
    const b = element('button', cls, text);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    onOutlineClick(b, action);
    return b;
  }
  const open = () => { location.hash = page; };
  function line(record, name, parent, depth = 0) {
    const {it, s, event, finished, when, total, done} = record;
    const row = element('div', 'taskLine' + (finished ? ' finished' : ''));
    row.dataset.task = it.id;
    if (event) {
      const icon = element('span', 'taskIcon', '📅');
      icon.setAttribute('role', 'img');
      icon.setAttribute('aria-label', '予定');
      row.append(icon);
    } else {
      row.classList.add('swipeable');
      const box = button('taskIcon', '', name + (finished ? ' を未完了に戻す' : ' を完了にする'), () => change(it.id, toggleBox, depth ? row : null));
      box.append(element('span', '', finished ? s === 'cancel' ? '×' : '✓' : ''));
      row.append(box);
    }
    const title = button('taskName', '', name + ' の場所を開く', () => visit(it.id));
    if (depth) {
      row.classList.add('taskChild');
      row.style.paddingLeft = Math.min(depth, 5) * 14 + 'px';
      title.append(element('span', '', name));
      const hint = [s === 'now' || s === 'review' ? it.status : '', it.due].filter(Boolean).join(' ');
      if (hint) title.append(element('small', '', hint));
      row.append(title);
    } else if (!event && s !== 'done') {
      const mark = button('taskMark', StatusMenu.label(it), name + ' の状態 ' + StatusMenu.label(it), () => StatusMenu.open(it.id, mark));
      mark.classList.toggle('review', it.status === '再検討');
      row.append(mark);
    }
    if (!depth) title.append(element('span', '', name), element('small', '', parent));
    if (!depth) row.append(title, button('taskDate', when, name + ' の期日を変更 ' + when, () => calendar(it.id)));
    if (!total) return row;
    const open = expanded.has(it.id), progress = done + '/' + total;
    const toggle = button('taskProgress', progress, name + ' 子のタスク ' + progress, () => {
      if (open) expanded.delete(it.id); else expanded.add(it.id);
      draw();
    });
    toggle.setAttribute('aria-expanded', open);
    row.append(toggle);
    if (!open) return row;
    const block = element('div', 'taskGroup');
    block.append(row);
    for (const child of record.children) block.append(line(child, Pins.plain(currentTitle(child.it)), '', depth + 1));
    return block;
  }

  let gesture = null;
  const taskHost = document.getElementById('tasks');
  function destination(dx, width) {
    const long = Math.abs(dx) >= Math.max(64, width / 2);
    return dx > 0 ? (long ? 'done' : 'now') : (long ? 'cancel' : 'review');
  }
  function endGesture(e) {
    if (!gesture) return;
    const {row, id, before, pageId, start, width, horizontal} = gesture;
    gesture = null;
    delete row.dataset.flick;
    delete row.dataset.label;
    row.style.removeProperty('--shift');
    row.style.removeProperty('--cue-y');
    if (horizontal && e?.type === 'touchend') {
      if (e.cancelable) e.preventDefault();
      const point = e.changedTouches[0], it = items.get(id);
      const dx = point.clientX - start.clientX;
      // A pull can replace or delete the item while its old row is still visible.
      if (!e.touches.length && point.identifier === start.identifier && Math.abs(dx) >= 64 &&
          pageId === root && hashRoot() === root && row.isConnected && alive(it) && !inTrash(it) &&
          Object.keys(before).every(k => before[k] === it[k])) {
        StatusMenu.apply(id, destination(dx, width), row);
      }
    }
    changed();
  }
  document.addEventListener('touchstart', e => {
    if (gesture) return endGesture();
    const row = e.target.closest?.('#tasks .taskLine.swipeable');
    if (!row || e.touches.length !== 1 || picking || StatusMenu.active()) return;
    const {clientX, clientY, identifier} = e.touches[0], id = row.dataset.task;
    const start = {clientX, clientY, identifier};
    if (clientX <= 24 || clientX >= innerWidth - 24) return;
    gesture = {row, id, start, pageId:root, before:{...items.get(id)}, width:row.getBoundingClientRect().width};
  }, {capture:true, passive:true});
  taskHost.addEventListener('touchmove', e => {
    if (!gesture) return;
    const {start, row, width} = gesture, point = e.touches[0];
    if (e.touches.length !== 1 || point.identifier !== start.identifier || !e.cancelable) return endGesture();
    const dx = point.clientX - start.clientX, dy = point.clientY - start.clientY;
    if (!gesture.horizontal) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      if (Math.abs(dx) <= 1.5 * Math.abs(dy)) return endGesture();
      gesture.horizontal = true;
      // Keep the label near the finger even when a long title extends offscreen.
      const bounds = row.getBoundingClientRect();
      row.style.setProperty('--cue-y', (start.clientY - bounds.top) + 'px');
    }
    e.preventDefault();
    const key = destination(dx, width);
    if (row.dataset.flick !== key) {
      row.dataset.flick = key;
      row.dataset.label = StatusMenu.names[key];
    }
    row.style.setProperty('--shift', dx + 'px');
  }, {passive:false});
  taskHost.addEventListener('touchend', endGesture, {capture:true, passive:false});
  document.addEventListener('visibilitychange', endGesture);
  for (const type of ['touchcancel','blur','pagehide','hashchange','resize']) {
    window.addEventListener(type, endGesture);
  }

  const badge = document.getElementById('mapCount');
  const popup = document.getElementById('mapTasks');
  let mapRoot, openMap = false;
  function closeMap() {
    if (!openMap) return;
    openMap = false;
    popup.hidden = true;
    badge.setAttribute('aria-expanded','false');
  }
  function positionMap() {
    if (badge.hidden) return;
    const centre = $('#canvas .centre');
    if (!centre) return;
    const card = centre.getBoundingClientRect(), area = $('#canvas').getBoundingClientRect();
    const top = safeTop(), bottom = Math.min(area.bottom, safeBottom()) - 6;
    badge.style.visibility = card.right < area.left || card.right > area.right || card.top < top || card.top > bottom ? 'hidden' : '';
    badge.style.left = Math.min(area.right - 42, card.right - 13) + 'px';
    badge.style.top = Math.max(top, Math.min(bottom-42, card.top-27)) + 'px';
    if (popup.hidden) return;
    const width = Math.min(360,area.width-12);
    popup.style.width = width + 'px';
    popup.style.left = Math.max(area.left+6, Math.min(area.right-width-6,card.left+(card.width-width)/2)) + 'px';
    const below = bottom-card.bottom-6, above = card.top-top-34;
    const flip = below < 170 && above > below;
    popup.style.maxHeight = Math.min(bottom-top-4, innerHeight/2, Math.max(120, flip ? above : below)) + 'px';
    const y = flip ? card.top-32-popup.offsetHeight : card.bottom+6;
    popup.style.top = Math.max(top+4, Math.min(bottom-popup.offsetHeight,y)) + 'px';
  }
  badge.onpointerdown = e => e.preventDefault();
  badge.onclick = () => {
    if (openMap) return closeMap();
    finishNavigationEdit();
    if (!$('#cardSheet').hidden) CardSheet.close();
    openMap = true;
    badge.setAttribute('aria-expanded','true');
    draw();
    popup.scrollTop = 0;
  };
  document.addEventListener('pointerdown', e => {
    if (!openMap || picking || StatusMenu.active() ||
        e.target.closest('#mapCount,#mapTasks,#rightSide,#divider,#toast,#statusMenu,#taskCalendar,#taskShade')) return;
    // The map distinguishes taps from pans and pinch gestures on pointerup.
    if (!e.target.closest('#canvas') || e.target.closest('#mapFocus')) closeMap();
  },true);
  document.addEventListener('keydown', e => {
    if (openMap && e.key === 'Escape' && !picking && !StatusMenu.active() && !e.isComposing) {
      e.preventDefault();
      closeMap();
    }
  },true);
  new ResizeObserver(positionMap).observe(document.getElementById('canvas'));
  function watchDay() {
    const midnight = new Date();
    midnight.setHours(24,0,0,50);
    setTimeout(() => { changed(); watchDay(); }, midnight-Date.now());
  }
  watchDay();

  let scheduled = false, picking = '', target = '';
  function changed() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; draw(); });
  }
  function draw(index = indexRows()) {
    if (gesture && gesture.pageId !== root) endGesture();
    if (gesture || picking || StatusMenu.active()) return;
    const full = root === page, day = today(), host = $('#tasks');
    const summary = (dateFromId(root) || dateOf(items.get(root))) === day;
    const side = $('#sideTasks');
    if (full) side.setAttribute('aria-current', 'page'); else side.removeAttribute('aria-current');
    const {groups, count, details} = collect(day, full, summary, index);
    $('#taskCount').textContent = count;
    const map = summary && !$('#canvas').hidden && $('#login').hidden;
    const counts = map ? groups.slice(0,3).map(group => group.filter(r=>!r.finished).length) : [];
    const total = counts.reduce((sum,n)=>sum+n,0);
    if (!total || root !== mapRoot) closeMap();
    mapRoot = root;
    badge.hidden = !total;
    if (total) {
      badge.dataset.count = total > 99 ? '99+' : total;
      badge.classList.toggle('late', counts[0]>0);
      badge.setAttribute('aria-label','今日のタスク ' + total + '件');
    }
    paintList(host, full, summary && !map, groups, map ? [] : details);
    if (openMap) {
      popup.hidden = false;
      paintList(popup,false,true,groups,details);
    }
    positionMap();
  }
  function paintList(host, full, summary, groups, details) {
    const visible = [];
    if ($('#login').hidden && (full || summary)) {
      groups.slice(0, full ? 5 : 3).forEach((group, i) => {
        if (!group.length) return;
        let end = group.length;
        if (!full && i === 2) {
          let n = 0;
          for (let j = 0; j < group.length; j++) {
            if (!group[j].finished && ++n === 5) { end = j + 1; break; }
          }
        }
        const rows = group.slice(0,end).map(r => [r, Pins.plain(currentTitle(r.it)), r.it.parent ? Pins.plain(currentTitle(items.get(r.it.parent))) : 'ホーム']);
        visible.push({i, rows, more:group.length - end});
      });
    }
    // Keep live buttons under the finger when sync or unrelated edits change nothing.
    const key = JSON.stringify([full, details, visible.map(({i,rows,more}) => [i,more,rows.map(([r,n,p]) => [r.it.id,r.s,r.it.review,r.when,n,p,expanded.has(r.it.id)])])]);
    if (key === host.signature) return;
    host.signature = key;
    const frag = document.createDocumentFragment();
    if (!full && visible.length) frag.append(button('taskHead', 'タスク', 'タスクをすべて表示', open));
    if (full && !visible.length) frag.append(element('p', '', 'タスクはありません'));
    for (const {i, rows, more} of visible) {
      const section = element('section', i ? '' : 'overdue');
      section.append(element('h2', '', labels[i]));
      for (const args of rows) section.append(line(...args));
      if (more) section.append(button('taskMore', 'ほか' + more + '件', 'ほか' + more + '件を表示', open));
      frag.append(section);
    }
    const editor = document.activeElement;
    const top = editor.matches('#list .t') ? editor.getBoundingClientRect().top : null;
    if (host === popup) {
      const scroll = host.scrollTop;
      // Keep unchanged controls attached during sync, including the focused button.
      reconcile(host,frag);
      host.scrollTop = scroll;
      return;
    }
    host.replaceChildren(frag);
    host.hidden = !host.childElementCount;
    if (top !== null) outlineFrame.scrollTop += editor.getBoundingClientRect().top - top;
  }

  function reconcile(host, fragment) {
    const key = el => el.dataset.task || (el.matches('.taskGroup') ? el.firstChild.dataset.task :
      el.matches('section') ? el.firstChild.textContent : el.tagName + el.className);
    const old = new Map([...host.children].map(el => [key(el),el]));
    let at = host.firstChild;
    for (const fresh of [...fragment.children]) {
      const prev = old.get(key(fresh));
      let node = fresh;
      if (prev && fresh.matches('section')) {
        reconcile(prev,fresh);
        node = prev;
      } else if (prev?.isEqualNode(fresh)) node = prev;
      if (node !== at) host.insertBefore(node,at);
      at = node.nextSibling;
    }
    while (at) {
      const next = at.nextSibling;
      at.remove();
      at = next;
    }
  }

  const childUndo = new WeakMap();
  let lastCheck = 0;
  function change(id, edit, row, repaint = refresh) {
    // A separate, dated copy may disappear above this group after a check.
    const scrollHost = row?.closest('#mapTasks') || outlineFrame;
    const group = row?.closest('section > .taskGroup');
    const anchor = group?.firstChild.dataset.task;
    const top = row?.getBoundingClientRect().top;
    const it = items.get(id);
    if (!alive(it)) return;
    const before = {...it};
    act(() => { touch(it); edit(it); save(it); });
    const step = undoStack.at(-1);
    const fields = Object.keys(before).filter(k => k !== 'updatedAt' && before[k] !== it[k]);
    repaint(id);
    if (anchor) {
      const first = scrollHost.querySelector('section > .taskGroup > [data-task="' + CSS.escape(anchor) + '"]');
      const child = first?.parentElement.querySelector('[data-task="' + CSS.escape(id) + '"]');
      if (child) scrollHost.scrollTop += child.getBoundingClientRect().top - top;
    }
    const message = edit !== toggleBox ? it.due ? '期日を変更しました' : '期日を消しました' :
      state(it) === 'done' ? '完了にしました' : '未完了に戻しました';
    const chained = anchor && Date.now() - lastCheck < 5000;
    const revert = () => {
      const current = items.get(id);
      if (!alive(current) || !undoStack.includes(step)) return;
      // A later text edit may already be above this action in the undo stack.
      if (undoStack.at(-1) === step) {
        redoStack.push(restore(undoStack.pop()));
      } else {
        act(() => {
          touch(current);
          for (const key of fields) current[key] = before[key];
          save(current);
        });
      }
      repaint(id);
      const previous = chained && childUndo.get(undoStack.at(-1));
      if (previous) {
        lastCheck = Date.now();
        toast(previous.message, '元に戻す', previous.revert);
      }
    };
    if (anchor) {
      lastCheck = Date.now();
      childUndo.set(step, {message, revert});
    }
    toast(message, '元に戻す', revert);
  }
  function refresh(id) {
    if (openMap) CanvasStage.scheduleCards();
    const row = elOf(id)?.closest('.row');
    if (row) displayMarkers(items.get(id), row, ...['box','mk','due','el'].map(c => row.querySelector('.' + c)));
    draw();
  }

  function visit(id, navigate) {
    const it = items.get(id);
    if (!alive(it)) return;
    document.activeElement.blur();
    focusId = null;
    showTb(false);
    const day = navigate && dateOf(it);
    target = day ? '' : id;
    const parent = day ? id : it.parent || '';
    if (navigate) return navigate(parent);
    if (parent === root && openMap) enterOutline(parent);
    else if (parent === root) reveal();
    else {
      if (parent) CanvasStage.choose(parent, 'outline');
      location.hash = encodeURIComponent(parent);
    }
  }
  function reveal() {
    if (!target) return;
    const row = elOf(target)?.closest('.row');
    target = '';
    if (!row) return;
    TitleFold.open(row.querySelector('.t'));
    row.scrollIntoView({block:'center'});
    row.animate([{backgroundColor:'var(--flash)'}, {backgroundColor:'var(--flash)', offset:0.65}, {backgroundColor:'transparent'}], 2000);
  }

  // Calendar buttons keep the outline selection, even during text composition.
  function closeCalendar() {
    picking = '';
    $('#taskShade').hidden = $('#taskCalendar').hidden = true;
    draw();
  }
  function calendar(id) {
    const it = items.get(id);
    if (!alive(it)) return;
    picking = id;
    const panel = $('#taskCalendar');
    $('#taskShade').hidden = panel.hidden = false;
    function choose(value) {
      picking = '';
      $('#taskShade').hidden = panel.hidden = true;
      if (items.get(id)?.due !== value) change(id, item => setDue(item, value));
      draw();
    }
    monthCalendar(panel, it.due, choose, closeCalendar, '期日を消す');
  }

  function monthCalendar(panel, selected, choose, dismiss, clearLabel, reposition) {
    const month = new Date((selected || today()).slice(0,7) + '-01T00:00:00');
    function paintMonth() {
      const y = month.getFullYear(), m = month.getMonth();
      const prefix = y + '-' + pad(m+1) + '-';
      const nav = element('div', 'monthNav');
      function move(symbol, label, by) {
        return button('', symbol, label, () => {
          const next = new Date(y,m+by,1);
          if (next.getFullYear() < 1900 || next.getFullYear() > 2199) return;
          month.setTime(+next);
          paintMonth();
        });
      }
      nav.append(move('«','前年',-12), move('‹','前月',-1), element('b','',y+'年'+(m+1)+'月'), move('›','翌月',1), move('»','翌年',12));
      const grid = element('div', 'monthGrid');
      for (const w of '日月火水木金土') grid.append(element('small','',w));
      for (let d = 1; d <= new Date(y,m+1,0).getDate(); d++) {
        const value = prefix + pad(d);
        const b = button('', String(d), value, () => choose(value));
        if (d === 1) b.style.gridColumnStart = month.getDay()+1;
        if (value === selected) b.setAttribute('aria-pressed','true');
        if (value === today()) b.setAttribute('aria-current','date');
        grid.append(b);
      }
      panel.replaceChildren(nav, grid, button('', '今日', clearLabel ? '今日に設定' : '今日を開く', () => choose(today())),
        ...(clearLabel ? [button('', clearLabel, clearLabel, () => choose(''))] : []), button('', '閉じる', '閉じる', dismiss));
      reposition?.();
    }
    paintMonth();
  }
  document.addEventListener('keydown', e => {
    if (picking && e.key === 'Escape' && !e.isComposing) closeCalendar();
  });
  document.getElementById('taskShade').onpointerdown = e => e.preventDefault();
  document.getElementById('taskShade').onclick = closeCalendar;
  return {closeMap, positionMap, change, indexRows, monthCalendar, localDay, refresh, page, visit, inTrash, open, draw, changed, reveal, closeCalendar, swiping: () => !!gesture, picking: () => !!picking};
})();
