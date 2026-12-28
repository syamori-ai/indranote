// In-memory title search. Only the current result page needs highlight offsets.
'use strict';
const Search = (() => {
  const layer = document.getElementById('search');
  const input = document.getElementById('searchInput');
  const results = document.getElementById('searchResults');
  const isOpen = () => !layer.hidden;
  let index = [], hits = [], words = [], buttons = [];
  let selected = -1, limit = 50, editor, top, composing = false, frame;
  const fold = text => text.normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶヽヾ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));

  function title(it) {
    return plainTitle(it.title).replace(REF, (_, link, embed) => {
      const other = items.get(link || embed);
      return alive(other) ? plainTitle(other.title) || '（無題）' : '（削除済み）';
    });
  }
  function path(it) {
    const names = [];
    for (let p = items.get(it.parent); p; p = items.get(p.parent)) names.push(title(p) || '（無題）');
    return names.reverse().join(' › ') || 'ホーム';
  }
  function refresh() {
    if (!isOpen()) return;
    index = [];
    for (const it of items.values()) {
      if (divider(it.title) || !it.title.trim() || isDraft(it.id) || Tasks.inTrash(it)) continue;
      const name = title(it), status = state(it);
      index.push({it, name, key:fold(name), status, finished:status === 'done' || status === 'cancel'});
    }
    index.sort((a,b) => (b.it.updatedAt || '').localeCompare(a.it.updatedAt || ''));
    draw(false);
  }
  function element(tag, cls, text = '') {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  }
  function highlight(el, {name, key}) {
    if (!words.length) { el.textContent = name; return; }
    // Group combining marks and halfwidth voiced marks with the preceding letter.
    const starts = [], ends = [];
    const firstMatch = Math.min(...words.map(word => key.indexOf(word)));
    const cutoff = firstMatch + 100 + Math.max(...words.map(word => word.length));
    for (const {0:part, index:i} of name.matchAll(/.[\p{M}ﾞﾟ]*/gsu)) {
      if (starts.length >= cutoff) break;
      for (let j = fold(part).length; j > 0; j--) {
        starts.push(i);
        ends.push(i + part.length);
      }
    }
    const matches = [];
    for (const word of words) {
      for (let i = key.indexOf(word); i >= 0 && i < firstMatch + 100; i = key.indexOf(word, i + word.length)) {
        matches.push([starts[i], ends[i + word.length - 1]]);
      }
    }
    matches.sort((a,b) => a[0] - b[0]);
    const first = matches[0][0];
    let pos = first > 10 ? first - 5 : 0;
    if (pos && /[\uDC00-\uDFFF]/.test(name[pos])) pos--;
    if (name.length <= 24) pos = 0;
    if (pos) el.append('…');
    const end = ends[firstMatch + 99] ?? name.length;
    for (const [a,b] of matches) {
      if (a >= end) break;
      if (b <= pos) continue;
      if (a > pos) el.append(name.slice(pos,a));
      el.append(element('mark', '', name.slice(Math.max(a,pos),b)));
      pos = b;
    }
    el.append(name.slice(pos,end), end < name.length ? '…' : '');
  }
  function result(hit) {
    const {it, status} = hit;
    const button = element('button', 'hit ' + status);
    if (status !== 'none') {
      button.classList.add('has-mk');
      button.append(element('span','box', status === 'done' ? '✓' : status === 'cancel' ? '×' : ''),
        element('span','mk',StatusMenu.label(it)));
    }
    const body = element('span','hitText'), heading = element('span','hitTitle');
    highlight(heading, hit);
    body.append(heading, element('small','', (it.due ? '期日 ' + it.due + ' · ' : '') + path(it)));
    button.append(body);
    onOutlineClick(button, () => visit(it.id));
    return button;
  }
  function draw(reset) {
    cancelAnimationFrame(frame);
    frame = null;
    const scroll = reset ? 0 : results.scrollTop;
    const previous = !reset && hits[selected]?.it.id;
    words = [...new Set(fold(input.value).split(/\s+/).filter(Boolean))];
    const prefix = /\S$/.test(input.value) ? fold(input.value).split(/\s+/).at(-1) : '';
    const rows = Tags.index().rows;
    if (words.length) {
      const active = [], finished = [];
      for (const hit of index) {
        const matches = words.every(word => word.startsWith('#')
          ? rows.get(hit.it.id)?.some(key => word === prefix ? key.startsWith(word) : key === word)
          : hit.key.includes(word));
        if (matches) (hit.finished ? finished : active).push(hit);
      }
      hits = active.concat(finished);
    } else hits = index.filter(hit => !dateOf(hit.it)).slice(0,10);
    const list = document.createDocumentFragment();
    if (!words.length && Tags.index().list.length) {
      list.append(element('h2','','タグ'));
      for (const {label,count} of Tags.index().list) {
        const choice = element('button','tagChoice',label + ' ' + count);
        onOutlineClick(choice, () => tag(label));
        list.append(choice);
      }
    }
    list.append(element('h2','', words.length ? hits.length + '件' : '最近'));
    if (!hits.length) list.append(element('h2','','見つかりません'));
    buttons = [];
    selected = -1;
    for (const hit of hits.slice(0,limit)) {
      if (words.length && hit.finished && !hits[buttons.length - 1]?.finished)
        list.append(element('h2','','済んだもの'));
      const button = result(hit);
      if (hit.it.id === previous) {
        selected = buttons.length;
        button.classList.add('selected');
      }
      buttons.push(button);
      list.append(button);
    }
    if (hits.length > limit) {
      const more = element('button','','さらに表示');
      more.id = 'searchMore';
      onOutlineClick(more, () => { limit += 50; draw(false); });
      list.append(more);
    }
    results.replaceChildren(list);
    results.scrollTop = scroll;
  }

  function tag(label) {
    input.value = label + ' ';
    limit = 50;
    if (isOpen()) {
      input.focus();
      draw(true);
    } else {
      open(true);
      results.scrollTop = 0;
    }
  }
  function open(fromTag = false) {
    if (!$('#login').hidden || (!fromTag && !$('#cardSheet').hidden) || pickerOpen || Tasks.picking()) return;
    const active = document.activeElement;
    top = outlineFrame.scrollTop;
    editor = focusId && active === elOf(focusId) ? {id:focusId, offset:caret(active)} : null;
    if (editor) act(() => flushText(editor.id, active));
    if (cmd) closeCmd();
    focusId = null;
    layer.hidden = false;
    input.focus({preventScroll:true});
    input.select();
    refresh();
  }
  function close(restore = true) {
    cancelAnimationFrame(frame);
    layer.hidden = true;
    composing = false;
    if (restore) {
      if (editor && editableItem(editor.id)) focusItem(editor.id, editor.offset);
      outlineFrame.scrollTop = top;
    }
    editor = null;
  }
  function visit(id) {
    const it = items.get(id);
    if (!alive(it) || Tasks.inTrash(it)) { refresh(); return; }
    close(false);
    Cards.suspendForSearch();
    CardSheet.remember();
    Tasks.visit(id, parent => {
      SideEditor.rememberPanel();
      homeEditId = null;
      // The destination may be the very same hash in a different view.
      const canvas = document.body.classList.contains('canvas-mode');
      if (canvas || parent === root) {
        history.replaceState({...history.state, searchOrigin:{id:root, canvas, top}}, '');
      }
      trail = [...trail, root];
      pushPage({indranoteTrail:trail, searchVisit:true}, parent);
      root = parent;
      if (root) CanvasStage.choose(root,'outline');
      render();
    });
  }
  function restoreView() {
    const origin = history.state?.searchOrigin;
    if (origin?.id === hashRoot() && origin.canvas) CanvasStage.choose(origin.id,'canvas');
    else if (history.state?.searchVisit && hashRoot()) CanvasStage.choose(hashRoot(),'outline');
  }
  function keydown(e) {
    const shortcut = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
    if (!shortcut && !isOpen()) return;
    if (isOpen()) e.stopPropagation();
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (isOpen() && e.key === 'Tab') {
      const last = results.querySelector('button:last-of-type') || $('#searchClose');
      if ((e.shiftKey && e.target === input) || (!e.shiftKey && e.target === last)) {
        e.preventDefault();
        (e.shiftKey ? last : input).focus();
      }
      return;
    }
    if (shortcut || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (isOpen()) close(); else open();
      return;
    }
    if (e.target !== input) return;
    if (!['Enter','ArrowUp','ArrowDown'].includes(e.key)) return;
    if (frame) draw(true);
    if (e.key === 'Enter') {
      e.preventDefault();
      const hit = hits[Math.max(0,selected)];
      if (hit) visit(hit.it.id);
    } else if (buttons.length) {
      e.preventDefault();
      buttons[selected]?.classList.remove('selected');
      selected = Math.max(0, Math.min(buttons.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
      buttons[selected].classList.add('selected');
      buttons[selected].scrollIntoView({block:'nearest'});
    }
  }
  function init() {
    $('#searchButton').onmousedown = e => e.preventDefault();
    $('#searchButton').onclick = () => open();
    $('#searchClose').onclick = () => close();
    $('#searchClear').onclick = () => {
      input.value = '';
      input.focus();
      limit = 50;
      draw(true);
    };
    layer.onclick = e => { if (e.target === layer) close(); };
    input.oninput = () => {
      limit = 50;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => draw(true));
    };
    document.addEventListener('compositionstart', () => { composing = true; }, true);
    document.addEventListener('compositionend', () => { composing = false; }, true);
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('popstate', () => {
      if (isOpen()) close(false);
      if (hashRoot() !== root || !(history.state?.searchOrigin || history.state?.searchVisit)) return;
      SideEditor.finish();
      focusId = homeEditId = null;
      trail = history.state.indranoteTrail;
      restoreView();
      render();
      const origin = history.state.searchOrigin;
      if (origin?.id === root && !origin.canvas) outlineFrame.scrollTop = origin.top;
    });
  }
  return {fold, tag, init, isOpen, refresh, restoreView};
})();
