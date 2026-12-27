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
  function collect(day, full) {
    const groups = labels.map(() => []);
    let count = 0;
    for (const it of items.values()) {
      const s = state(it), event = s === 'none', finished = s === 'done' || s === 'cancel';
      const due = validDay(it.due) ? it.due : '';
      if (event && (it.status || it.check || !due || due < day)) continue;
      if (finished && localDay(it.doneAt) !== day) continue;
      if (dateOf(it) || isDraft(it.id) || inTrash(it) || (!currentTitle(it).trim() && !hasKids(it.id))) continue;
      const review = s === 'review' ? localDay(it.review) : '';
      if (review > day && (!due || due > day)) continue;
      // Subtract calendar dates, independent of daylight saving transitions.
      const days = due ? (Date.parse(due) - Date.parse(day)) / 864e5 : Infinity;
      const group = days < 0 ? 0 : days === 0 || (review && review <= day) ? 1 :
        days <= 7 ? 2 : due ? 3 : 4;
      if (!event && !finished) count++;
      if (!full && group > 2) continue;
      const when = !due ? '期日' : days < 0 ? -days + '日超過' : !days ? '今日' :
        days <= 7 ? 'あと' + days + '日' : Number(due.slice(5,7)) + '/' + Number(due.slice(8));
      groups[group].push({it, s, event, finished, when});
    }
    for (const group of groups.slice(0,4)) group.sort((a,b) => (a.it.due || '9999-12-31').localeCompare(b.it.due || '9999-12-31'));
    groups[4].sort((a,b) => (b.s === 'now') - (a.s === 'now') || b.it.createdAt.localeCompare(a.it.createdAt));
    return {groups, count};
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
  function line({it, s, event, finished, when}, name, parent) {
    const row = element('div', 'taskLine' + (finished ? ' finished' : ''));
    row.dataset.task = it.id;
    if (event) {
      const icon = element('span', 'taskIcon', '📅');
      icon.setAttribute('role', 'img');
      icon.setAttribute('aria-label', '予定');
      row.append(icon);
    } else {
      const box = button('taskIcon', '', name + (finished ? ' を未完了に戻す' : ' を完了にする'), () => change(it.id, toggleBox));
      box.append(element('span', '', finished ? s === 'cancel' ? '×' : '✓' : ''));
      row.append(box);
    }
    const title = button('taskName', '', name + ' の場所を開く', () => visit(it.id));
    if (!event && s !== 'done') {
      const mark = button('taskMark', StatusMenu.label(it), name + ' の状態 ' + StatusMenu.label(it), () => StatusMenu.open(it.id, mark));
      row.append(mark);
    }
    title.append(element('span', '', name), element('small', '', parent));
    row.append(title, button('taskDate', when, name + ' の期日を変更 ' + when, () => calendar(it.id)));
    return row;
  }

  let scheduled = false, picking = '', signature = '', target = '';
  function changed() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; draw(); });
  }
  function draw() {
    if (picking || StatusMenu.active()) return;
    const full = root === page, day = today(), host = $('#tasks');
    const summary = !document.body.classList.contains('canvas-mode') && (dateFromId(root) || dateOf(items.get(root))) === day;
    const side = $('#sideTasks');
    if (full) side.setAttribute('aria-current', 'page'); else side.removeAttribute('aria-current');
    const {groups, count} = collect(day, full);
    $('#taskCount').textContent = count;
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
    const key = JSON.stringify([full, visible.map(({i,rows,more}) => [i,more,rows.map(([r,n,p]) => [r.it.id,r.s,r.it.review,r.when,n,p])])]);
    if (key === signature) return;
    signature = key;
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
    host.replaceChildren(frag);
    host.hidden = !host.childElementCount;
    if (top !== null) outlineFrame.scrollTop += editor.getBoundingClientRect().top - top;
  }

  function change(id, edit) {
    const it = items.get(id);
    if (!alive(it)) return;
    const before = {...it};
    act(() => { touch(it); edit(it); save(it); });
    const step = undoStack.at(-1);
    const fields = Object.keys(before).filter(k => k !== 'updatedAt' && before[k] !== it[k]);
    refresh(id);
    const message = edit !== toggleBox ? it.due ? '期日を変更しました' : '期日を消しました' :
      state(it) === 'done' ? '完了にしました' : '未完了に戻しました';
    toast(message, '元に戻す', () => {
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
      refresh(id);
    });
  }
  function refresh(id) {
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
    if (parent === root) reveal();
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
    row.scrollIntoView({block:'center'});
    row.animate([{backgroundColor:'#fff0ad'}, {backgroundColor:'#fff0ad', offset:0.65}, {backgroundColor:'transparent'}], 2000);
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
      panel.replaceChildren(nav, grid, button('', '今日', '今日に設定', () => choose(today())),
        button('', clearLabel, clearLabel, () => choose('')), button('', '閉じる', '閉じる', dismiss));
      reposition?.();
    }
    paintMonth();
  }
  document.addEventListener('keydown', e => {
    if (picking && e.key === 'Escape' && !e.isComposing) closeCalendar();
  });
  document.getElementById('taskShade').onpointerdown = e => e.preventDefault();
  document.getElementById('taskShade').onclick = closeCalendar;
  return {monthCalendar, localDay, refresh, page, visit, inTrash, open, draw, changed, reveal, closeCalendar, picking: () => !!picking};
})();
