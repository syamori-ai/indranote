// Tags are ranges in the source title. Never reconstruct an editor from the labels.
'use strict';
const Tags = (() => {
  const hash = /[#＃]/;
  const numeric = s => /^\p{Nd}+$/u.test(s.normalize('NFKC'));
  function split(text, parts) {
    if (!hash.test(text)) return parts;
    const result = [];
    for (const part of parts) {
      const {raw, start, bold} = part;
      if (part.kind || !hash.test(raw) || /^(?:\[\[|\(\()/.test(raw)) {
        result.push(part);
        continue;
      }
      let from = 0;
      for (const m of raw.matchAll(/[#＃]([^\s、。#＃]+)/gu)) {
        const at = start + m.index;
        const before = bold && !m.index && text.slice(at-2,at) === '**' ? at - 2 : at;
        if ((before && !/\s/.test(text[before-1])) || numeric(m[1])) continue;
        if (from < m.index) result.push({raw:raw.slice(from,m.index), start:start+from, bold});
        result.push({raw:m[0], start:at, bold, kind:'tag'});
        from = m.index + m[0].length;
      }
      if (!from) result.push(part);
      else if (from < raw.length) result.push({raw:raw.slice(from), start:start+from, bold});
    }
    return result;
  }

  // No tag history is stored. Use the latest updated row for spelling and recency.
  let cache;
  function invalidate() { cache = null; }
  function index() {
    if (cache) return cache;
    const rows = new Map(), names = new Map();
    for (const it of items.values()) {
      if (!hash.test(it.title) || isDraft(it.id) || Tasks.inTrash(it)) continue;
      const keys = new Set();
      for (const part of parseTitle(it.title).parts) {
        if (part.kind !== 'tag') continue;
        const key = Search.fold(part.raw), time = it.updatedAt || '';
        if (keys.has(key)) continue;
        keys.add(key);
        const old = names.get(key);
        if (!old) names.set(key, {key, label:part.raw, time, count:1});
        else {
          old.count++;
          if (time > old.time) Object.assign(old, {time, label:part.raw});
        }
      }
      if (keys.size) rows.set(it.id, [...keys]);
    }
    const list = [...names.values()].sort((a,b) => b.time.localeCompare(a.time));
    return cache = {rows, list};
  }

  const memo = document.getElementById('memoInput');
  const box = document.getElementById('tagMenu');
  let menu, composing;
  function close() {
    menu = null;
    box.classList.remove('on');
    box.replaceChildren();
  }
  const read = t => t === memo ? t.value : t.textContent;
  const position = t => t === memo ? t.selectionStart : caret(t);
  function update(t) {
    if (document.activeElement !== t || t.dataset.painted) return;
    if (menu) close();
    if (cmd) return;
    const text = read(t);
    if (!hash.test(text)) return;
    const end = position(t), prefix = text.slice(0,end);
    const match = /(?:^|\s)(?:\*\*)?([#＃][^\s、。#＃]*)$/u.exec(prefix);
    if (!match || numeric(match[1].slice(1)) || /(?:\[\[(?:(?!\]\]).)*|\(\((?:(?!\)\)).)*)$/.test(prefix)) return;
    if (hash.test(text.charAt(end))) return;
    const key = Search.fold(match[1]);
    const {list, rows} = index();
    // A pause while typing saves the unfinished tag: do not offer it back.
    const own = rows.get(t.dataset.id)?.includes(key);
    const choices = list.filter(tag => tag.key.startsWith(key) && !(own && tag.key === key && tag.count === 1));
    if (!choices.length) return;
    menu = {t, text, start:end-match[1].length, end, choices, selected:-1};
    (t === memo ? memo.parentElement : $('#tb')).append(box);
    box.classList.add('on');
    box.scrollTop = 0;
    append();
  }
  // Mount long lists in batches, keeping every choice reachable with the arrows.
  function append() {
    const start = box.childElementCount;
    for (const tag of menu.choices.slice(start,start+40)) {
      const el = document.createElement('div');
      el.className = 'ci';
      el.textContent = tag.label;
      el.onpointerdown = e => e.preventDefault();
      el.onmousedown = e => e.preventDefault();
      el.onclick = e => { e.stopPropagation(); choose(tag); };
      box.append(el);
    }
  }
  box.onscroll = () => {
    if (menu && box.scrollHeight - box.scrollTop - box.clientHeight < 80) append();
  };
  function replace(t, start, end, value, after) {
    if (t === memo) {
      t.setSelectionRange(start,end);
      if (!document.execCommand('insertText',false,value)) {
        t.setRangeText(value,start,end,'end');
        t.dispatchEvent(new Event('input'));
      }
      t.setSelectionRange(after,after);
    } else {
      const id = t.dataset.id;
      flushText(id,t);
      t.textContent = read(t).slice(0,start) + value + read(t).slice(end);
      focusItem(id,after);
      t.dispatchEvent(new Event('input'));
      act(() => {
        flushText(id,t);
        pending.formatCaret = {id, before:end, after};
      });
    }
  }
  function stale(t) {
    if (t === memo || editableItem(t.dataset.id)?.title === originalText.get(t) ||
        editorTitle(t) !== originalText.get(t)) return false;
    t.blur();
    toast('別の端末で変更されたため、最新の行を表示しました');
    return true;
  }
  function choose(tag) {
    if (!menu || composing) return;
    const {t, text, start, end} = menu;
    close();
    if (document.activeElement !== t || read(t) !== text || position(t) !== end) return;
    // A remote update may have arrived while this unchanged editor retained focus.
    if (stale(t)) return;
    const space = /\s/.test(text.charAt(end));
    replace(t,start,end,tag.label + (space ? '' : ' '),start+tag.label.length+1);
    close();
  }
  function insert(t) {
    if (!t || composing || t !== document.activeElement || stale(t)) return;
    if (cmd) closeCmd();
    const at = position(t);
    const value = at && !/\s/.test(read(t)[at-1]) ? ' #' : '#';
    replace(t,at,at,value,at+value.length);
  }
  function bind(t) {
    t.addEventListener('input', () => update(t));
    t.addEventListener('compositionstart', () => { composing = t; });
    t.addEventListener('compositionend', () => {
      if (composing === t) composing = null;
      if (document.activeElement === t) update(t);
    });
    t.addEventListener('blur', () => {
      if (composing === t) composing = null;
      if (menu?.t === t) close();
    });
    t.addEventListener('pointerdown', close);
  }
  window.addEventListener('keydown', e => {
    if (composing === e.target || e.isComposing || e.keyCode === 229) {
      if (e.key === 'Enter' && composing === e.target) e.stopImmediatePropagation();
      return;
    }
    if (!menu || e.target !== menu.t) return;
    const {choices, selected} = menu;
    if (CanvasStage.editor(menu.t.dataset.id) === menu.t && ['Enter','Tab'].includes(e.key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return choose(choices[Math.max(0,selected)]);
    }
    if (e.key === 'Enter' && selected < 0) return close();
    if (!['ArrowDown','ArrowUp','Escape','Enter'].includes(e.key)) {
      if (['ArrowLeft','ArrowRight','Home','End','Tab'].includes(e.key)) close();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') return close();
    if (e.key === 'Enter') return choose(choices[selected]);
    const down = e.key === 'ArrowDown';
    box.children[selected]?.classList.remove('sel');
    menu.selected = selected < 0 ? (down ? 0 : choices.length-1)
      : (selected + (down ? 1 : -1) + choices.length) % choices.length;
    while (box.childElementCount <= menu.selected) append();
    const el = box.children[menu.selected];
    el.classList.add('sel');
    el.scrollIntoView({block:'nearest'});
  }, true);
  bind(memo);
  return {split, index, invalidate, insert, bind, close};
})();
