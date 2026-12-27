'use strict';
const StatusMenu = (() => {
  const names = {later:'次の一手', now:'進行中', review:'再検討', done:'完了', cancel:'中止', none:'状態を外す'};
  const short = day => day ? Number(day.slice(5,7)) + '/' + Number(day.slice(8)) : '';
  function label(it) {
    const key = state(it), date = key === 'review' && Tasks.localDay(it.review);
    return key === 'none' ? '' : names[key] + (date ? ' ' + short(date) : '');
  }
  function dates(day) {
    const [y,m,d] = day.split('-').map(Number);
    const last = new Date(y,m+1,0).getDate();
    return [new Date(y,m-1,d+1), new Date(y,m-1,d+7), new Date(y,m,Math.min(d,last))]
      .map(date => Tasks.localDay(date));
  }

  let menu = null;
  const fields = ['check','status','due','review','doneAt','startedAt','finishedAt'];
  const same = (a,b) => fields.every(k => a[k] === b[k]);
  function validate() {
    if (!menu) return false;
    const it = editableItem(menu.id);
    if (alive(it) && !Tasks.inTrash(it) && same(it,menu.expected)) return true;
    const id = menu.id;
    close(true);
    if (alive(it)) Tasks.refresh(id);
    return false;
  }
  function notify({id,step,expected}) {
    const before = step.get(id), day = Tasks.localDay(expected.review);
    let message = label(expected) + 'にしました';
    if (state(expected) === 'none') message = 'メモに戻しました' + (before?.due ? '（期日も消しました）' : '');
    if (state(expected) === 'review' && day > today() && (!expected.due || expected.due > today())) {
      message = short(expected.due && expected.due < day ? expected.due : day) + 'まで隠します';
    }
    toast(message, '元に戻す', () => {
      const it = items.get(id);
      if (!alive(it) || !same(it,expected) || !undoStack.some(s => s.statusAction === step.statusAction)) return;
      if (textTimers[id]) act(() => flushText(id));
      // A sync can update the title without adding anything to local history.
      const unchanged = Object.keys(expected).every(k => k === 'updatedAt' || it[k] === expected[k]);
      if (unchanged && undoStack.at(-1)?.statusAction === step.statusAction) {
        redoStack.push(restore(undoStack.pop()));
        if (!before) return render();
      } else if (before) {
        act(() => {
          touch(it);
          for (const key of fields) if (before[key] !== expected[key]) it[key] = before[key];
          save(it);
        });
      }
      Tasks.refresh(id);
    });
  }
  function close(stale = false) {
    if (!menu) return;
    const session = menu;
    menu = null;
    session.shade.remove();
    if (!stale && session.editor?.isConnected && document.activeElement !== session.editor) {
      focusItem(session.editor.dataset.id, session.offset);
    }
    if (session.step && !stale) notify(session);
    Tasks.draw();
  }
  function change(edit) {
    const it = editableItem(menu.id);
    if (!menu.step) {
      if (textTimers[it.id]) act(() => flushText(it.id));
      act(() => { touch(it); edit(it); save(it); });
      menu.step = undoStack.at(-1);
      menu.step.statusAction = Symbol();
    } else {
      // The first snapshot already covers both the state and its review date.
      edit(it);
      save(it);
    }
    menu.expected = {...it};
    Tasks.refresh(it.id);
  }
  function position() {
    if (!menu) return;
    const {panel,anchor} = menu, v = window.visualViewport;
    const x = v?.offsetLeft || 0, y = v?.offsetTop || 0;
    const w = v?.width || innerWidth, h = v?.height || innerHeight;
    const r = anchor?.getBoundingClientRect() || {left:x+w/2-98,top:y+h/2,bottom:y+h/2};
    panel.style.maxHeight = (h-12)+'px';
    panel.style.maxWidth = (w-12)+'px';
    const height = panel.offsetHeight;
    const top = r.bottom + 5 + height <= y+h-6 ? r.bottom+5 : r.top-height-5;
    panel.style.left = Math.max(x+6,Math.min(r.left,x+w-panel.offsetWidth-6))+'px';
    panel.style.top = Math.max(y+6,Math.min(top,y+h-height-6))+'px';
  }
  function option(text, selected, action, day) {
    const row = document.createElement('button');
    row.textContent = (selected ? '✓ ' : '　') + text;
    if (day) {
      const small = document.createElement('small');
      small.textContent = short(day);
      row.append(small);
    }
    row.setAttribute('aria-pressed', String(selected));
    onOutlineClick(row, action);
    menu.panel.append(row);
    return row;
  }
  function reviewDates() {
    const session = menu, current = Tasks.localDay(menu.expected.review);
    menu.panel.replaceChildren();
    const days = dates(today());
    function choose(day) {
      if (session !== menu || !validate()) return;
      if (day !== current) change(it => { it.review = day; });
      close();
    }
    days.forEach((day,i) => option(['明日','1週間後','1か月後'][i], current === day, () => choose(day), day));
    const custom = current && !days.includes(current);
    option('日付を選ぶ', custom, () => {
      if (session !== menu || !validate()) return;
      menu.panel.classList.add('reviewCalendar');
      menu.panel.scrollTop = 0;
      Tasks.monthCalendar(menu.panel, current, choose, () => close(), '日付なし', position);
    }, custom && current);
    option('日付なし', !current, () => choose(''));
    menu.panel.scrollTop = 0;
    position();
  }
  function select(key) {
    if (!validate()) return;
    if (state(menu.expected) !== key) {
      change({later:setLater,now:setNow,review:setReview,done:setDone,cancel:setCancel,none:setNone}[key]);
    }
    if (key === 'review') reviewDates();
    else close();
  }
  function begin(id, anchor, key) {
    close();
    const it = editableItem(id);
    if (!alive(it) || Tasks.inTrash(it)) return;
    const shade = document.createElement('div'), panel = document.createElement('div');
    shade.id = 'statusShade';
    panel.id = 'statusMenu';
    const editor = document.activeElement.matches('.row .t') ? document.activeElement : null;
    menu = {id, expected:{...it}, shade, panel, anchor:anchor || elOf(id), editor, offset:editor && caret(editor)};
    shade.onpointerdown = e => { if (e.target === shade) e.preventDefault(); };
    shade.onmousedown = e => { if (e.target === shade) e.preventDefault(); };
    shade.onclick = e => { if (e.target === shade) close(); };
    shade.append(panel);
    document.body.append(shade);
    if (key) return select(key);
    for (const [key,text] of Object.entries(names)) {
      const row = option(text, state(it) === key, () => select(key));
      if (key === 'none') row.className = 'remove';
    }
    position();
  }
  window.addEventListener('keydown', e => {
    if (!menu || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  }, true);
  window.addEventListener('hashchange', () => close());
  for (const type of ['wheel', 'touchmove']) {
    window.addEventListener(type, e => {
      if (menu && !menu.panel.contains(e.target)) close();
    }, {capture:true, passive:true});
  }
  // Keyboard and toolbar resizing can scroll the editor without a gesture.
  window.addEventListener('scroll', e => {
    if (menu && e.target !== window && !menu.panel.contains(e.target)) position();
  }, true);
  window.visualViewport?.addEventListener('resize', position);
  window.visualViewport?.addEventListener('scroll', position);
  window.addEventListener('resize', position);
  function open(id, anchor, review = false) {
    begin(id, anchor, review ? 'review' : '');
  }
  function apply(id, key, anchor) {
    if (key !== 'review' && state(items.get(id)) === key) return;
    begin(id, anchor, key);
  }
  return {names, label, apply, open, close, validate, active:() => !!menu};
})();
