/* =========================================================
   Админка «Арт текстиль Ирины Уткиной» (свой код, без сторонних систем)
   - «Страница»: сайт открывается во фрейме; тексты правятся кликом, фото заменяются кликом,
     клик по товару / разделу / мастер-классу / отзыву открывает окно с полями.
   - «Товары», «Разделы», «Мастер-классы», «Отзывы»: карточки, перетаскивание, окна редактирования.
   - «Опубликовать»: все изменённые файлы и новые фото уходят в GitHub одним коммитом,
     GitHub Pages обновляет сайт за 1–2 минуты.
   Данные — content/*.json, загруженные фото — assets/img/uploads/.
   ========================================================= */
'use strict';

const REPO = 'depresar/art-textile-irina-utkina';
const BRANCH = 'main';
const API = 'https://api.github.com/repos/' + REPO;
const FILES = ['site', 'texts', 'categories', 'products', 'masterclasses', 'dyes', 'reviews', 'seller', 'events'];
const IMG_MAX = 1600;      // максимальная сторона фото после сжатия
const IMG_QUALITY = 0.84;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const getPath = (o, p) => p.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const setPath = (o, p, val) => {
  const keys = p.split('.'); const last = keys.pop();
  const parent = keys.reduce((v, k, i) => { if (v[k] == null) v[k] = /^\d+$/.test(keys[i + 1] || last) ? [] : {}; return v[k]; }, o);
  parent[last] = val;
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const lines = (v) => String(v || '').split('\n').map((s) => s.trim()).filter(Boolean);

let token = '';
let base = {};   // опубликованная версия
let draft = {};  // то, что правим
const pending = new Map();  // путь → Blob (новые фото, ещё не опубликованные)
const previews = new Map(); // путь → blob: URL (для показа до публикации)

/* ---------- Сообщения ---------- */
let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}

/* =========================================================
   GitHub API
   ========================================================= */
async function gh(path, opts = {}) {
  const r = await fetch(path.startsWith('http') ? path : API + path, {
    method: opts.method || 'GET',
    body: opts.body,
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: opts.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {})
    }
  });
  if (!r.ok) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; }
  return opts.raw ? r.text() : r.json();
}
const readJSON = async (name) => JSON.parse(await gh('/contents/content/' + name + '.json?ref=' + BRANCH + '&t=' + Date.now(), { raw: true }));

const b64text = (s) => {
  const bytes = new TextEncoder().encode(s); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64blob = (blob) => new Promise((res, rej) => {
  const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob);
});

/* Один коммит со всеми файлами: [{ path, text } | { path, blob }] */
async function commitFiles(files, message) {
  const ref = await gh('/git/ref/heads/' + BRANCH);
  const head = await gh('/git/commits/' + ref.object.sha);
  const tree = [];
  for (const f of files) {
    const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify(f.blob ? { content: await b64blob(f.blob), encoding: 'base64' } : { content: b64text(f.text), encoding: 'base64' }) });
    tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const newTree = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: head.tree.sha, tree }) });
  const commit = await gh('/git/commits', { method: 'POST', body: JSON.stringify({ message, tree: newTree.sha, parents: [ref.object.sha] }) });
  await gh('/git/refs/heads/' + BRANCH, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) });
}

/* =========================================================
   Вход и загрузка
   ========================================================= */
async function login(t) {
  token = t;
  const repo = await gh('');
  if (!repo.permissions || !repo.permissions.push) { const e = new Error('no push'); e.status = 403; throw e; }
}
async function boot() {
  let saved = '';
  try { saved = localStorage.getItem('iu-admin-token') || ''; } catch (e) { /* без хранилища */ }
  if (saved) {
    try { await login(saved); return start(); } catch (e) { /* ключ устарел — покажем форму */ }
  }
  $('#login').hidden = false;
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#token').value.trim(), err = $('#login-err');
  err.hidden = true;
  try {
    await login(t);
    try { localStorage.setItem('iu-admin-token', t); } catch (e2) { /* без хранилища */ }
    $('#login').hidden = true; start();
  } catch (ex) {
    err.textContent = ex.status === 401 ? 'Ключ не подходит. Проверьте, что он скопирован целиком.'
      : ex.status === 403 || ex.status === 404 ? 'У этого ключа нет доступа к сайту. Нужен ключ с правом «Contents: Read and write» для репозитория сайта.'
      : 'Не удалось связаться с GitHub. Проверьте интернет и попробуйте ещё раз.';
    err.hidden = false;
  }
});

async function start() {
  $('#login').hidden = true; $('#app').hidden = false;
  setStatus('Загрузка…');
  try {
    const res = await Promise.all(FILES.map((f) => readJSON(f).catch((e) => (f === 'events' && e.status === 404 ? { items: [] } : Promise.reject(e)))));
    FILES.forEach((f, i) => { base[f] = res[i]; });
  } catch (e) {
    setStatus('Не удалось загрузить данные сайта'); toast('Ошибка загрузки: ' + e.message, 8000); return;
  }
  draft = clone(base);
  window.__iuDraft = () => clone(draft);
  loadFrame(); renderAll(); updateDirty();
}

/* ---------- Состояние ---------- */
function isDirty() { return JSON.stringify(base) !== JSON.stringify(draft) || [...pending.keys()].some(used); }
function setStatus(text, cls) { const s = $('#status'); s.textContent = text; s.className = 'status' + (cls ? ' ' + cls : ''); }
function updateDirty() {
  const d = isDirty();
  $('#publish').disabled = !d;
  setStatus(d ? 'Есть неопубликованные изменения' : 'Всё опубликовано', d ? 'is-dirty' : '');
}
function changed(opts = {}) {
  updateDirty();
  if (!opts.noFrame) refreshFrame();
  if (!opts.noLists) renderLists();
}
window.addEventListener('beforeunload', (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- Вкладки и меню ---------- */
$$('.tab').forEach((tb) => tb.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('is-active', x === tb));
  $$('.pane').forEach((p) => (p.hidden = p.dataset.pane !== tb.dataset.tab));
  if (tb.dataset.tab === 'page') refreshFrame();
}));
function openTab(name) { $('.tab[data-tab="' + name + '"]').click(); }
$('#menu-btn').addEventListener('click', () => ($('#menu').hidden = !$('#menu').hidden));
document.addEventListener('click', (e) => { if (!e.target.closest('#menu, #menu-btn')) $('#menu').hidden = true; });
$('#logout').addEventListener('click', () => {
  if (isDirty() && !window.confirm('Есть неопубликованные изменения. Выйти без публикации?')) return;
  try { localStorage.removeItem('iu-admin-token'); } catch (e) { /* без хранилища */ }
  location.reload();
});
$('#discard').addEventListener('click', () => {
  $('#menu').hidden = true;
  if (!isDirty()) return toast('Неопубликованных изменений нет');
  if (!window.confirm('Отменить все неопубликованные изменения?')) return;
  draft = clone(base); pending.clear(); changed(); renderAll(); toast('Изменения отменены');
});

/* =========================================================
   Фото: выбор, сжатие, превью
   ========================================================= */
function pickFiles(multiple) {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = !!multiple;
    inp.onchange = () => res([...inp.files]); inp.click();
  });
}
async function compress(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, IMG_MAX / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let blob = await new Promise((r) => c.toBlob(r, 'image/webp', IMG_QUALITY));
  let ext = 'webp';
  if (!blob || blob.type !== 'image/webp') { blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', IMG_QUALITY)); ext = 'jpg'; }
  return { blob, ext };
}
async function addImage(file) {
  const { blob, ext } = await compress(file);
  const d = new Date(), stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const path = 'assets/img/uploads/' + stamp + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
  pending.set(path, blob); previews.set(path, URL.createObjectURL(blob));
  return path;
}
async function addImages(files) {
  const out = [];
  for (const f of files) { if (!f.type.startsWith('image/')) continue; toast('Обрабатываем фото…', 1500); out.push(await addImage(f)); }
  return out;
}
const src = (p) => (!p ? '' : previews.get(p) || (/^(https?:|\/)/.test(p) ? p : '/' + p));
const used = (path) => JSON.stringify(draft).indexOf(path) !== -1;

/* =========================================================
   Страница: сайт во фрейме, правка кликом
   ========================================================= */
const frame = $('#frame');
let frameReady = false;
function loadFrame() {
  frameReady = false;
  frame.src = '/index.html?edit=1&t=' + Date.now() + '#' + $('#page-select').value;
}
function refreshFrame() {
  if (!frameReady) return;
  try { frame.contentWindow.__iuRebuild(clone(draft)); } catch (e) { loadFrame(); }
}
$('#page-select').addEventListener('change', () => {
  if (frameReady) frame.contentWindow.location.hash = $('#page-select').value; else loadFrame();
});
$$('#device button').forEach((b) => b.addEventListener('click', () => {
  $$('#device button').forEach((x) => x.classList.toggle('is-active', x === b));
  $('#stage').classList.toggle('is-mobile', b.dataset.device === 'mobile');
}));

const FRAME_CSS = `
  [data-c] { outline: 1px dashed transparent; outline-offset: 3px; cursor: text; transition: outline-color .15s, background .15s; border-radius: 2px; }
  [data-c]:hover { outline-color: #A9566F; background: rgba(169,86,111,.07); }
  [data-c]:focus { outline: 2px solid #A9566F; background: rgba(169,86,111,.1); }
  [data-c][data-pop] { cursor: pointer; }
  img[data-img], .card, .cat, .mk-card, article.mk[id^="mk-"]:not(#mk-offline), figure[data-review], .product, .footer, .contact { cursor: pointer; }
  img[data-img]:hover, .card:hover .card__img, .cat:hover .cat__img, .mk-card:hover, figure[data-review]:hover { outline: 2px solid #A9566F; outline-offset: -2px; }
  .iu-tip { position: fixed; z-index: 9999; background: #221F27; color: #fff; font: 500 12px/1.3 Manrope, Arial, sans-serif; padding: 6px 10px; border-radius: 6px; pointer-events: none; }
`;

frame.addEventListener('load', () => {
  const w = frame.contentWindow, d = frame.contentDocument;
  if (!w || !d || !w.__iuRebuild) { setTimeout(() => { if (frame.contentWindow && frame.contentWindow.__iuRebuild) frame.dispatchEvent(new Event('load')); }, 400); return; }
  frameReady = true;
  const st = d.createElement('style'); st.textContent = FRAME_CSS; d.head.appendChild(st);
  w.__iuAfterRender = afterFrameRender;
  afterFrameRender(); setupFrame();
});

function afterFrameRender() {
  const d = frame.contentDocument; if (!d) return;
  $$('[data-c]', d).forEach((el) => {
    if (el.dataset.html || el.closest('a, button, summary, label')) { el.removeAttribute('contenteditable'); el.dataset.pop = '1'; }
    else el.setAttribute('contenteditable', 'plaintext-only');
  });
  // фото, загруженные, но ещё не опубликованные
  $$('img', d).forEach((im) => { const p = im.getAttribute('src'); if (previews.has(p)) im.src = previews.get(p); });
}

function setupFrame() {
  const d = frame.contentDocument;
  let tip = null;
  const showTip = (e, text) => {
    if (!tip) { tip = d.createElement('div'); tip.className = 'iu-tip'; d.body.appendChild(tip); }
    tip.textContent = text; tip.style.left = (e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; tip.hidden = false;
  };
  d.addEventListener('mousemove', (e) => {
    const t = e.target;
    const label = t.closest('[data-c]') ? (t.closest('[data-pop]') ? 'Нажмите, чтобы изменить текст' : 'Кликните и печатайте')
      : t.closest('img[data-img]') ? 'Заменить фото'
      : t.closest('.card, .product') ? 'Редактировать товар'
      : t.closest('.cat') ? 'Редактировать раздел'
      : t.closest('.mk-card, article.mk[id^="mk-"]:not(#mk-offline)') ? 'Редактировать мастер-класс'
      : t.closest('figure[data-review]') ? 'Редактировать отзыв'
      : t.closest('article.event[data-event]') ? 'Редактировать событие'
      : t.closest('.footer, .contact') ? 'Контакты и реквизиты — во вкладке «Настройки»' : '';
    if (label) showTip(e, label); else if (tip) tip.hidden = true;
  });

  d.addEventListener('click', (e) => {
    const t = e.target;
    const editable = t.closest('[contenteditable]');
    if (editable) { e.preventDefault(); return; }
    const pop = t.closest('[data-pop]');
    if (pop) { e.preventDefault(); e.stopPropagation(); return editTextPopup(pop.dataset.c); }
    const im = t.closest('img[data-img]');
    if (im) { e.preventDefault(); e.stopPropagation(); return replaceImage(im.dataset.img); }
    const card = t.closest('a.card');
    if (card) { e.preventDefault(); e.stopPropagation(); return openProduct(card.getAttribute('href').replace('#item-', '')); }
    if (t.closest('.product')) { e.preventDefault(); e.stopPropagation(); return openProduct(String(d.defaultView.location.hash).replace('#item-', '')); }
    const cat = t.closest('a.cat');
    if (cat) { e.preventDefault(); e.stopPropagation(); return openCategory(cat.getAttribute('href').replace('#catalog-', '')); }
    const mk = t.closest('.mk-card a, .mk-card, article.mk[id^="mk-"]:not(#mk-offline)');
    if (mk) {
      e.preventDefault(); e.stopPropagation();
      const a = mk.closest('.mk-card') ? mk.closest('.mk-card').querySelector('a[href^="#mk-"]') : null;
      return openMk(a ? a.getAttribute('href').replace('#mk-', '') : mk.closest('article.mk').id.replace('mk-', ''));
    }
    const evc = t.closest('article.event[data-event]');
    if (evc && !t.closest('a')) { e.preventDefault(); e.stopPropagation(); return openEvent(+evc.dataset.event); }
    const rv = t.closest('figure[data-review]');
    if (rv && !t.closest('[data-review-more]')) { e.preventDefault(); e.stopPropagation(); return openReview(+rv.dataset.review); }
    if (t.closest('.footer, .contact')) { e.preventDefault(); e.stopPropagation(); return openTab('settings'); }
    // Ссылки внутри сайта в редакторе не переходят (страницу выбирают сверху); кнопки сайта работают
    const a = t.closest('a');
    if (a) {
      e.preventDefault(); e.stopPropagation();
      const h = a.getAttribute('href') || '';
      if (/^#(catalog|masterclasses|reviews|portfolio|contacts)?$/.test(h)) { d.defaultView.location.hash = h; syncPageSelect(h); }
    }
    if (t.closest('[data-add], [data-open-cart]')) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  d.addEventListener('input', (e) => {
    const el = e.target.closest && e.target.closest('[data-c]'); if (!el || el.dataset.pop) return;
    let v = el.textContent.replace(/\s+/g, ' ').trim();
    if (/\.value$/.test(el.dataset.c)) v = Number(v.replace(/[^\d]/g, '')) || 0;
    setPath(draft, el.dataset.c, v);
    updateDirty();
  });
  d.addEventListener('keydown', (e) => {
    const el = e.target.closest && e.target.closest('[contenteditable]');
    if (el && e.key === 'Enter') { e.preventDefault(); el.blur(); }
  });
  d.addEventListener('focusout', (e) => {
    if (e.target.closest && e.target.closest('[contenteditable]')) { refreshFrame(); renderLists(); }
  });
}
function syncPageSelect(h) { const v = h.replace('#', ''); if ([...$('#page-select').options].some((o) => o.value === v)) $('#page-select').value = v; }

async function replaceImage(path) {
  const [f] = await pickFiles(false); if (!f) return;
  const p = await addImage(f); setPath(draft, path, p); changed(); toast('Фото заменено. Не забудьте «Опубликовать».');
}

/* =========================================================
   Окно (общий конструктор полей)
   ========================================================= */
let onModalClose = null;
function openModal(title, bodyHtml, footHtml, onClose) {
  $('#m-title').textContent = title; $('#m-body').innerHTML = bodyHtml; $('#m-foot').innerHTML = footHtml || '';
  $('#modal').hidden = false; onModalClose = onClose || null;
}
function closeModal() {
  if ($('#modal').hidden) return;
  $('#modal').hidden = true; const cb = onModalClose; onModalClose = null;
  if (cb) cb(); changed();
}
$('#m-close').addEventListener('click', closeModal);
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

const fld = (label, name, val, type = 'text', extra = '') => type === 'textarea'
  ? `<label class="field"><span>${label}</span><textarea data-k="${name}" ${extra}>${esc(val)}</textarea></label>`
  : `<label class="field"><span>${label}</span><input data-k="${name}" type="${type}" value="${esc(val)}" ${extra}></label>`;
const chk = (label, name, on) => `<label class="check"><input type="checkbox" data-k="${name}" ${on ? 'checked' : ''}> ${label}</label>`;

/* поля окна → объект: data-k="name" (строка), data-k="name:lines" (список строк), "name:num", чекбоксы */
function bindFields(root, obj) {
  $$('[data-k]', root).forEach((el) => {
    const [key, kind] = el.dataset.k.split(':');
    const ev = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(ev, () => {
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if (kind === 'lines') v = lines(v);
      if (kind === 'num') v = el.value === '' ? 0 : Number(el.value);
      if (kind === 'num0') v = el.value === '' ? null : Number(el.value);
      if (kind === 'not') v = !el.checked;
      setPath(obj, key, v);
      updateDirty();
    });
  });
}

/* Галерея фото в окне: перетаскивание, удаление, добавление, отметка «при наведении» */
function photosEditor(root, getList, setList, hoverGet, hoverSet) {
  const box = $('.thumbs', root);
  function render() {
    const list = getList();
    box.innerHTML = list.map((p, i) => `<div class="thumb" draggable="true" data-i="${i}"><img src="${src(p)}" alt="">` +
      (i === 0 ? '<span class="thumb__tag">обложка</span>' : '') +
      (hoverSet ? `<button class="thumb__hover ${hoverGet() === p ? 'is-on' : ''}" data-hover="${i}" title="Показывать при наведении">◐</button>` : '') +
      `<button class="thumb__x" data-del="${i}" title="Удалить">✕</button></div>`).join('') +
      '<button class="thumb thumb--add" data-addph>+ Добавить фото<br><small>или перетащите сюда</small></button>';
  }
  render();
  let dragI = null;
  box.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]'), hv = e.target.closest('[data-hover]');
    if (del) { const l = getList(); const [rm] = l.splice(+del.dataset.del, 1); setList(l); if (hoverGet && hoverGet() === rm) hoverSet(''); render(); updateDirty(); return; }
    if (hv) { const p = getList()[+hv.dataset.hover]; hoverSet(hoverGet() === p ? '' : p); render(); updateDirty(); return; }
    if (e.target.closest('[data-addph]')) { const add = await addImages(await pickFiles(true)); setList(getList().concat(add)); render(); updateDirty(); }
  });
  box.addEventListener('dragstart', (e) => { const th = e.target.closest('.thumb[data-i]'); if (th) dragI = +th.dataset.i; });
  box.addEventListener('dragover', (e) => {
    e.preventDefault();
    $$('.thumb', box).forEach((x) => x.classList.remove('is-over'));
    const th = e.target.closest('.thumb'); if (th) th.classList.add(th.dataset.i ? 'is-over' : 'is-drop');
  });
  box.addEventListener('dragleave', () => $$('.thumb', box).forEach((x) => x.classList.remove('is-over', 'is-drop')));
  box.addEventListener('drop', async (e) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      const add = await addImages([...e.dataTransfer.files]); setList(getList().concat(add)); render(); updateDirty(); return;
    }
    const th = e.target.closest('.thumb[data-i]');
    if (dragI != null && th) { const l = getList(); const [m] = l.splice(dragI, 1); l.splice(+th.dataset.i, 0, m); setList(l); render(); updateDirty(); }
    dragI = null;
  });
}
function coverEditor(root, getP, setP) {
  const img = $('.cover', root);
  img.addEventListener('click', async () => {
    const [f] = await pickFiles(false); if (!f) return;
    const p = await addImage(f); setP(p); img.src = src(p); updateDirty();
  });
}

/* ---------- Текст во всплывающем окне (заголовки с курсивом, кнопки) ---------- */
function editTextPopup(path) {
  const v = getPath(draft, path) || '';
  const isHtml = /<[a-z]/i.test(v) || /hero_h1/.test(path);
  openModal('Текст', fld('Текст', '_v', v, 'textarea', 'rows="3"') +
    (isHtml ? '<p class="hint">Часть текста в &lt;em&gt;…&lt;/em&gt; выделяется курсивом, например: Натуральный шёлк, который &lt;em&gt;расписала природа&lt;/em&gt;</p>' : ''),
    '<span class="spacer"></span><button class="btn btn--dark" id="m-ok">Готово</button>');
  const ta = $('#m-body textarea'); ta.focus();
  ta.addEventListener('input', () => { setPath(draft, path, ta.value); updateDirty(); });
  $('#m-ok').onclick = closeModal;
}

/* =========================================================
   Товары
   ========================================================= */
let pFilter = 'all', pSearch = '';
const cats = () => draft.categories.items;
const shipCfg = () => {
  const sh = draft.site.settings.shipping = draft.site.settings.shipping || { box: {}, weights: {} };
  if (!Array.isArray(sh.origins) || !sh.origins.length) sh.origins = [{ name: 'Нижний Ломов', address: 'ул. Розы Люксембург, 13 (офис СДЭК)', postal: '442150' }, { name: 'Москва', address: '', postal: '' }];
  if (!sh.origin) sh.origin = sh.origins[0].name;
  return sh;
};
function originsEditor(root, arr) {
  const box = $('#origins', root);
  const render = () => {
    box.innerHTML = arr.map((o, i) => `<div class="item"><div class="item__fields"><div class="row">
      <input data-oi="${i}" data-ok="name" value="${esc(o.name || '')}" placeholder="Город">
      <input data-oi="${i}" data-ok="address" value="${esc(o.address || '')}" placeholder="Офис СДЭК (адрес)"></div></div>
      <button class="icon-btn" data-odel="${i}" title="Удалить">✕</button></div>`).join('') + '<button class="add-link" data-oadd>+ Добавить город</button>';
    $$('input', box).forEach((el) => { el.style.cssText = 'width:100%;padding:8px 10px;border:1px solid #DADDE2;border-radius:8px;background:#fff'; });
  };
  render();
  box.addEventListener('input', (e) => { const el = e.target; if (el.dataset.oi == null) return; arr[+el.dataset.oi][el.dataset.ok] = el.value; updateDirty(); });
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-oadd]')) { arr.push({ name: '', address: '', postal: '' }); render(); updateDirty(); }
    const d = e.target.closest('[data-odel]'); if (d && window.confirm('Удалить город?')) { arr.splice(+d.dataset.odel, 1); render(); updateDirty(); }
  });
}
const shipW = (k) => ((shipCfg().weights || {})[k] || (k === 'default' ? 100 : 150)) + ' г';
const catName = (id) => { const c = cats().find((x) => String(x.id) === String(id)); return c ? c.title + (c.noSize ? '' : ' ' + c.size) : '—'; };

function renderProducts() {
  $('#p-filters').innerHTML = [['all', 'Все']].concat(cats().map((c) => [c.id, c.noSize ? c.title : cap(c.title.replace('Шёлковые ', '')) + ' ' + c.size]))
    .map(([id, n]) => `<button data-f="${esc(id)}" class="${String(pFilter) === String(id) ? 'is-active' : ''}">${esc(n)}</button>`).join('');
  const q = pSearch.toLowerCase();
  $('#p-grid').innerHTML = draft.products.items.map((p, i) => ({ p, i }))
    .filter(({ p }) => (pFilter === 'all' || String(p.category) === String(pFilter)) && (!q || (p.name + ' ' + p.text).toLowerCase().includes(q)))
    .map(({ p, i }) => `<div class="pcard" draggable="true" data-i="${i}">
      ${p.hidden ? '<span class="badge badge--hidden">скрыт</span>' : ''}
      <img src="${src((p.images || [])[0])}" alt="" loading="lazy">
      <div class="pcard__body"><span class="pcard__name">${esc(p.name)}</span>
      <span class="pcard__meta">${esc(catName(p.category))}</span><span class="pcard__price">${Number(p.price || 0).toLocaleString('ru-RU')} ₽</span></div></div>`).join('') ||
    '<p class="hint">Товаров не найдено.</p>';
}
$('#p-filters').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { pFilter = b.dataset.f; renderProducts(); } });
$('#p-search').addEventListener('input', (e) => { pSearch = e.target.value; renderProducts(); });
$('#p-grid').addEventListener('click', (e) => { const c = e.target.closest('.pcard'); if (c) openProduct(draft.products.items[+c.dataset.i].id); });
dragSort($('#p-grid'), '.pcard', () => draft.products.items);
$('#p-add').addEventListener('click', () => {
  const ids = draft.products.items.map((p) => Number(p.id) || 0);
  const id = String(Math.max(0, ...ids) + 1);
  draft.products.items.unshift({ id, category: pFilter !== 'all' ? pFilter : (cats()[0] || {}).id || '', name: 'Новый товар', name_en: '', kind: 'Шёлковый платок', kind_en: '', price: 0, size: '', text: '', text_en: '', dyes: [], dyes_en: [], images: [], hover: '', unique: true, edge: true, hidden: true });
  changed(); openProduct(id);
  toast('Товар создан скрытым. Заполните поля и отметьте «Показывать на сайте».', 6000);
});

function openProduct(id) {
  const items = draft.products.items, p = items.find((x) => String(x.id) === String(id));
  if (!p) return toast('Этот товар скрыт или удалён');
  const opts = cats().map((c) => `<option value="${esc(c.id)}" ${String(c.id) === String(p.category) ? 'selected' : ''}>${esc(catName(c.id))}</option>`).join('');
  openModal(p.name || 'Товар', `
    <div class="field"><span>Фото — первое будет обложкой, порядок меняется перетаскиванием; ◐ — фото при наведении</span><div class="thumbs"></div></div>
    ${fld('Название', 'name', p.name)}
    <div class="row"><label class="field"><span>Раздел</span><select data-k="category">${opts}</select></label>${fld('Цена, ₽', 'price:num', p.price, 'number', 'min="0" step="100"')}</div>
    <div class="row">${fld('Тип изделия', 'kind', p.kind)}${fld('Размер (если отличается от раздела)', 'size', p.size || '')}</div>
    ${fld('Вес для доставки, г (пусто — по умолчанию: платок ' + shipW('default') + ', топ ' + shipW('top') + ', палантин ' + shipW('stole') + ')', 'weight:num0', p.weight || '', 'number', 'min="0" step="10"')}
    ${fld('Описание', 'text', p.text, 'textarea', 'rows="4"')}
    ${fld('Красители и растения — каждый с новой строки', 'dyes:lines', (p.dyes || []).join('\n'), 'textarea', 'rows="3"')}
    ${chk('Показывать на сайте', 'hidden:not', !p.hidden)}
    ${chk('Показывать «В единственном экземпляре»', 'unique', p.unique !== false)}
    ${chk('Показывать «Края — московский шов»', 'edge', p.edge !== false)}
    <details class="en"><summary>Английская версия (необязательно)</summary>
      ${fld('Название (EN)', 'name_en', p.name_en || '')}${fld('Тип изделия (EN)', 'kind_en', p.kind_en || '')}
      ${fld('Описание (EN)', 'text_en', p.text_en || '', 'textarea', 'rows="4"')}
      ${fld('Красители (EN) — каждый с новой строки', 'dyes_en:lines', (p.dyes_en || []).join('\n'), 'textarea', 'rows="3"')}
    </details>`,
    '<button class="btn btn--danger" id="m-del">Удалить товар</button><button class="btn btn--ghost" id="m-dup">Дублировать</button><span class="spacer"></span><button class="btn btn--dark" id="m-ok">Готово</button>');
  const body = $('#m-body');
  bindFields(body, p);
  photosEditor(body, () => p.images || [], (l) => (p.images = l), () => p.hover || '', (v) => (p.hover = v));
  $('[data-k="name"]', body).addEventListener('input', (e) => ($('#m-title').textContent = e.target.value || 'Товар'));
  $('#m-ok').onclick = closeModal;
  $('#m-del').onclick = () => { if (!window.confirm('Удалить товар «' + p.name + '»? Если он просто продан — лучше снять галочку «Показывать на сайте».')) return; items.splice(items.indexOf(p), 1); closeModal(); };
  $('#m-dup').onclick = () => {
    const ids = items.map((x) => Number(x.id) || 0); const c = clone(p);
    c.id = String(Math.max(0, ...ids) + 1); c.name = p.name + ' (копия)'; c.hidden = true;
    items.splice(items.indexOf(p) + 1, 0, c); closeModal(); openProduct(c.id); toast('Копия создана скрытой');
  };
}

/* =========================================================
   Разделы
   ========================================================= */
function renderCategories() {
  $('#c-grid').innerHTML = cats().map((c, i) => {
    const n = draft.products.items.filter((p) => String(p.category) === String(c.id) && !p.hidden).length;
    return `<div class="pcard" draggable="true" data-i="${i}"><img src="${src(c.cover)}" alt="" loading="lazy">
      <div class="pcard__body"><span class="pcard__name">${esc(c.title)}</span><span class="pcard__meta">${esc(c.size)} · товаров: ${n}</span></div></div>`;
  }).join('');
}
$('#c-grid').addEventListener('click', (e) => { const c = e.target.closest('.pcard'); if (c) openCategory(cats()[+c.dataset.i].id); });
dragSort($('#c-grid'), '.pcard', () => cats());
$('#c-add').addEventListener('click', () => {
  const id = 'r' + Date.now().toString(36).slice(-5);
  cats().push({ id, title: 'Новый раздел', title_en: '', size: '', size_en: '', material: '100% шёлк', material_en: '', short_en: '', cover: '', noSize: false });
  changed(); openCategory(id);
});
function openCategory(id) {
  const c = cats().find((x) => String(x.id) === String(id)); if (!c) return;
  openModal(c.title || 'Раздел', `
    <div class="field"><span>Обложка — нажмите, чтобы заменить</span><img class="cover" src="${src(c.cover)}" alt=""></div>
    ${fld('Название', 'title', c.title)}
    <div class="row">${fld('Размер / подпись', 'size', c.size)}${fld('Материал', 'material', c.material)}</div>
    ${chk('Не показывать размер в названии (для «Топы», «Нестандартные»)', 'noSize', c.noSize)}
    <details class="en"><summary>Английская версия (необязательно)</summary>
      ${fld('Название (EN)', 'title_en', c.title_en || '')}<div class="row">${fld('Размер (EN)', 'size_en', c.size_en || '')}${fld('Материал (EN)', 'material_en', c.material_en || '')}</div>
      ${fld('Короткое название для меню (EN)', 'short_en', c.short_en || '')}
    </details>`,
    '<button class="btn btn--danger" id="m-del">Удалить раздел</button><span class="spacer"></span><button class="btn btn--dark" id="m-ok">Готово</button>');
  const body = $('#m-body'); bindFields(body, c); coverEditor(body, () => c.cover, (v) => (c.cover = v));
  $('#m-ok').onclick = closeModal;
  $('#m-del').onclick = () => {
    const n = draft.products.items.filter((p) => String(p.category) === String(c.id)).length;
    if (n) return toast('В разделе есть товары (' + n + '). Сначала перенесите их в другой раздел.', 6000);
    if (!window.confirm('Удалить раздел «' + c.title + '»?')) return;
    cats().splice(cats().indexOf(c), 1); closeModal();
  };
}

/* =========================================================
   Мастер-классы
   ========================================================= */
const mks = () => draft.masterclasses.items;
function renderMk() {
  $('#m-grid').innerHTML = mks().map((m, i) => `<div class="pcard" draggable="true" data-i="${i}"><img src="${src(m.cover)}" alt="" loading="lazy">
    <div class="pcard__body"><span class="pcard__name">${esc(m.name)}</span><span class="pcard__meta">${esc(m.type)} · ${esc(m.format)}</span>
    <span class="pcard__price">${Number(m.price || 0).toLocaleString('ru-RU')} ₽</span></div></div>`).join('');
}
$('#m-grid').addEventListener('click', (e) => { const c = e.target.closest('.pcard'); if (c) openMk(mks()[+c.dataset.i].id); });
dragSort($('#m-grid'), '.pcard', () => mks());
$('#m-add').addEventListener('click', () => {
  const id = 'mk' + Date.now().toString(36).slice(-5);
  mks().push({ id, name: 'Новый мастер-класс', name_en: '', type: 'Мастер-класс', type_en: '', price: 0, format: 'PDF + видео', format_en: '', level: '', level_en: '', cover: '', gallery: [], lead: '', lead_en: '', facts: [], facts_en: [], audience: '', audience_en: '', topics: [], topics_en: [], outro: '', outro_en: '' });
  changed(); openMk(id);
});
function topicsEditor(root, sel, list) {
  const box = $(sel, root);
  const render = () => {
    box.innerHTML = list.map((t, i) => `<div class="item"><div class="item__fields">
      <input data-ti="${i}" data-tf="title" value="${esc(t.title)}" placeholder="Заголовок" class="field-input">
      <textarea data-ti="${i}" data-tf="text" rows="2" placeholder="Текст">${esc(t.text)}</textarea></div>
      <button class="icon-btn" data-tdel="${i}" title="Удалить">✕</button></div>`).join('') + '<button class="add-link" data-tadd>+ Добавить пункт</button>';
    $$('input, textarea', box).forEach((el) => { el.style.cssText = 'width:100%;padding:8px 10px;border:1px solid #DADDE2;border-radius:8px;background:#fff'; });
  };
  render();
  box.addEventListener('input', (e) => { const el = e.target; if (el.dataset.ti == null) return; list[+el.dataset.ti][el.dataset.tf] = el.value; updateDirty(); });
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-tadd]')) { list.push({ title: '', text: '' }); render(); updateDirty(); }
    const d = e.target.closest('[data-tdel]'); if (d) { list.splice(+d.dataset.tdel, 1); render(); updateDirty(); }
  });
}
function openMk(id) {
  const m = mks().find((x) => String(x.id) === String(id)); if (!m) return;
  m.topics = m.topics || []; m.topics_en = m.topics_en || []; m.gallery = m.gallery || [];
  openModal(m.name || 'Мастер-класс', `
    <div class="row"><div class="field"><span>Обложка — нажмите, чтобы заменить</span><img class="cover" src="${src(m.cover)}" alt=""></div>
      <div style="display:grid;gap:12px;align-content:start">${fld('Название', 'name', m.name)}${fld('Цена, ₽', 'price:num', m.price, 'number', 'min="0" step="100"')}</div></div>
    <div class="row3">${fld('Тип', 'type', m.type)}${fld('Формат', 'format', m.format)}${fld('Для кого', 'level', m.level)}</div>
    ${fld('Вступление', 'lead', m.lead, 'textarea', 'rows="4"')}
    ${fld('Плашки с фактами — каждая с новой строки', 'facts:lines', (m.facts || []).join('\n'), 'textarea', 'rows="2"')}
    ${fld('Кому подойдёт', 'audience', m.audience, 'textarea', 'rows="3"')}
    <div class="field"><span>Что внутри</span><div class="items" id="tp-ru"></div></div>
    ${fld('Заключение', 'outro', m.outro, 'textarea', 'rows="3"')}
    <div class="field"><span>Примеры работ — перетаскивайте, чтобы поменять порядок</span><div class="thumbs"></div></div>
    <details class="en"><summary>Английская версия (необязательно)</summary>
      ${fld('Название (EN)', 'name_en', m.name_en || '')}<div class="row3">${fld('Тип (EN)', 'type_en', m.type_en || '')}${fld('Формат (EN)', 'format_en', m.format_en || '')}${fld('Для кого (EN)', 'level_en', m.level_en || '')}</div>
      ${fld('Вступление (EN)', 'lead_en', m.lead_en || '', 'textarea', 'rows="4"')}
      ${fld('Плашки (EN)', 'facts_en:lines', (m.facts_en || []).join('\n'), 'textarea', 'rows="2"')}
      ${fld('Кому подойдёт (EN)', 'audience_en', m.audience_en || '', 'textarea', 'rows="3"')}
      <div class="field"><span>Что внутри (EN)</span><div class="items" id="tp-en"></div></div>
      ${fld('Заключение (EN)', 'outro_en', m.outro_en || '', 'textarea', 'rows="3"')}
    </details>`,
    '<button class="btn btn--danger" id="m-del">Удалить</button><span class="spacer"></span><button class="btn btn--dark" id="m-ok">Готово</button>');
  const body = $('#m-body');
  bindFields(body, m); coverEditor(body, () => m.cover, (v) => (m.cover = v));
  photosEditor(body, () => m.gallery, (l) => (m.gallery = l));
  topicsEditor(body, '#tp-ru', m.topics); topicsEditor(body, '#tp-en', m.topics_en);
  $('#m-ok').onclick = closeModal;
  $('#m-del').onclick = () => { if (!window.confirm('Удалить «' + m.name + '»?')) return; mks().splice(mks().indexOf(m), 1); closeModal(); };
}

/* =========================================================
   Отзывы
   ========================================================= */
const revs = () => draft.reviews.items;
function renderReviews() {
  $('#r-list').innerHTML = revs().map((r, i) => `<div class="rcard" draggable="true" data-i="${i}"><p>${esc(r.text)}</p>
    <span>${esc(r.name || (r.type === 'course' ? 'Ученица' : 'Покупательница'))} · ${esc(r.topic)}</span></div>`).join('');
}
$('#r-list').addEventListener('click', (e) => { const c = e.target.closest('.rcard'); if (c) openReview(+c.dataset.i); });
dragSort($('#r-list'), '.rcard', () => revs());
$('#r-add').addEventListener('click', () => { revs().unshift({ type: 'item', name: '', topic: 'Шёлковые платки', topic_en: 'Silk scarves', text: '' }); changed(); openReview(0); });
function openReview(i) {
  const r = revs()[i]; if (!r) return;
  openModal('Отзыв', `
    ${fld('Текст отзыва', 'text', r.text, 'textarea', 'rows="6"')}
    <div class="row">${fld('Имя (пусто — «Покупательница» / «Ученица»)', 'name', r.name || '')}
      <label class="field"><span>О чём отзыв</span><select data-k="type"><option value="item" ${r.type !== 'course' ? 'selected' : ''}>Об изделии</option><option value="course" ${r.type === 'course' ? 'selected' : ''}>Об обучении</option></select></label></div>
    <div class="row">${fld('Подпись (тема)', 'topic', r.topic || '')}${fld('Подпись (EN)', 'topic_en', r.topic_en || '')}</div>`,
    '<button class="btn btn--danger" id="m-del">Удалить отзыв</button><span class="spacer"></span><button class="btn btn--dark" id="m-ok">Готово</button>');
  bindFields($('#m-body'), r);
  $('#m-ok').onclick = closeModal;
  $('#m-del').onclick = () => { if (!window.confirm('Удалить отзыв?')) return; revs().splice(revs().indexOf(r), 1); closeModal(); };
}

/* =========================================================
   Ярмарки и фестивали
   ========================================================= */
const evs = () => (draft.events = draft.events || { items: [] }).items;
const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function evDateRu(e) {
  const a = new Date(e.date_start + 'T12:00:00'), b = new Date((e.date_end || e.date_start) + 'T12:00:00');
  if (isNaN(a)) return 'дата не указана';
  const B = isNaN(b) ? a : b;
  return a.getMonth() === B.getMonth() ? (a.getDate() === B.getDate() ? a.getDate() + ' ' + MONTHS_RU[a.getMonth()] : a.getDate() + '–' + B.getDate() + ' ' + MONTHS_RU[a.getMonth()])
    : a.getDate() + ' ' + MONTHS_RU[a.getMonth()] + ' – ' + B.getDate() + ' ' + MONTHS_RU[B.getMonth()];
}
function isPast(e) { const end = new Date((e.date_end || e.date_start) + 'T23:59:59'); return !isNaN(end) && end < new Date(); }
function renderEvents() {
  $('#e-list').innerHTML = evs().map((e, i) => `<div class="rcard" draggable="true" data-i="${i}"><p>${esc(evDateRu(e))} · ${esc(e.title || 'Без названия')}</p>
    <span>${esc([e.city, e.place].filter(Boolean).join(', '))}${isPast(e) ? ' · прошло, на сайте не показывается' : ''}</span></div>`).join('') || '<p class="hint">Событий пока нет.</p>';
}
$('#e-list').addEventListener('click', (e) => { const c = e.target.closest('.rcard'); if (c) openEvent(+c.dataset.i); });
dragSort($('#e-list'), '.rcard', () => evs());
$('#e-add').addEventListener('click', () => {
  evs().unshift({ title: 'Новое событие', title_en: '', date_start: '', date_end: '', time: '', city: 'Москва', place: '', address: '', metro: '', note: '', note_en: '', url: '', image: '' });
  changed(); openEvent(0);
});
function openEvent(i) {
  const e = evs()[i]; if (!e) return;
  openModal(e.title || 'Событие', `
    <div class="row"><div class="field"><span>Афиша — нажмите, чтобы заменить (необязательно)</span><img class="cover" src="${src(e.image)}" alt=""></div>
      <div style="display:grid;gap:12px;align-content:start">${fld('Название', 'title', e.title)}
      <div class="row">${fld('Начало', 'date_start', e.date_start, 'date')}${fld('Окончание', 'date_end', e.date_end, 'date')}</div>
      ${fld('Время работы', 'time', e.time || '', 'text', 'placeholder="11:00–20:00"')}</div></div>
    <div class="row">${fld('Город', 'city', e.city || '')}${fld('Площадка', 'place', e.place || '')}</div>
    <div class="row">${fld('Адрес', 'address', e.address || '')}${fld('Метро', 'metro', e.metro || '')}</div>
    ${fld('Коротко о событии', 'note', e.note || '', 'textarea', 'rows="2"')}
    ${fld('Ссылка на страницу события (необязательно)', 'url', e.url || '', 'text', 'placeholder="https://"')}
    <details class="en"><summary>Английская версия (необязательно)</summary>
      ${fld('Название (EN)', 'title_en', e.title_en || '')}${fld('Коротко (EN)', 'note_en', e.note_en || '', 'textarea', 'rows="2"')}
    </details>`,
    '<button class="btn btn--danger" id="m-del">Удалить событие</button><span class="spacer"></span><button class="btn btn--dark" id="m-ok">Готово</button>');
  const body = $('#m-body'); bindFields(body, e); coverEditor(body, () => e.image, (v) => (e.image = v));
  $('#m-ok').onclick = closeModal;
  $('#m-del').onclick = () => { if (!window.confirm('Удалить событие «' + e.title + '»?')) return; evs().splice(evs().indexOf(e), 1); closeModal(); };
}

/* =========================================================
   Тексты
   ========================================================= */
const TEXTS = [
  ['Главный экран', [['hero_label', 'Надпись над заголовком'], ['hero_h1', 'Заголовок (курсив — в <em>…</em>)'], ['hero_cta', 'Кнопка']]],
  ['Манифест', [['manifesto_1', 'Основная часть', 'textarea'], ['manifesto_2', 'Выделенное окончание'], ['manifesto_small', 'Текст под ним', 'textarea']]],
  ['Мастерская', [['process_h', 'Заголовок'], ['process_lead', 'Текст рядом с видео', 'textarea']]],
  ['Палитра', [['dyes_h', 'Заголовок'], ['dyes_note', 'Пояснение', 'textarea']]],
  ['О мастере', [['about_p1', 'Первый абзац', 'textarea'], ['about_p2', 'Второй абзац', 'textarea'], ['about_p3', 'Строка под цифрами', 'textarea']]],
  ['Отзывы', [['reviews_h', 'Заголовок на главной'], ['reviews_page_p', 'Текст на странице отзывов', 'textarea']]],
  ['Каталог и товар', [['catalog_note', 'Подзаголовок каталога', 'textarea'], ['custom_note', 'Подзаголовок «Нестандартные размеры»', 'textarea'], ['empty_p', 'Текст пустого раздела', 'textarea'], ['delivery_p', '«Доставка и оплата» в карточке товара', 'textarea'], ['color_p', '«Почему цвет может отличаться»', 'textarea']]],
  ['Другие страницы', [['mk_page_p', 'Мастер-классы — подзаголовок', 'textarea'], ['offline_p', 'Мастер-классы — об очных занятиях', 'textarea'], ['portfolio_p', 'Портфолио — подзаголовок', 'textarea'], ['contacts_p', 'Контакты — подзаголовок', 'textarea'], ['footer_about', 'Подвал — описание', 'textarea']]]
];
let tLang = 'ru';
function renderTexts() {
  const T = draft.texts[tLang] = draft.texts[tLang] || {};
  T.care = T.care || [];
  $('#t-form').innerHTML = TEXTS.map(([g, fields]) => `<div class="group"><h3>${g}</h3>` +
    fields.map(([k, l, type]) => fld(l, k, T[k] || '', type === 'textarea' ? 'textarea' : 'text', type === 'textarea' ? 'rows="3"' : '')).join('') +
    (g === 'Мастерская' ? T.care.map((c, i) => `<div class="row3">${fld('Подпись ' + (i + 1), 'care.' + i + '.label', c.label)}${fld('Заголовок', 'care.' + i + '.title', c.title)}${fld('Текст', 'care.' + i + '.text', c.text, 'textarea', 'rows="2"')}</div>`).join('') : '') +
    '</div>').join('');
  bindFields($('#t-form'), T);
}
$$('#t-lang button').forEach((b) => b.addEventListener('click', () => {
  $$('#t-lang button').forEach((x) => x.classList.toggle('is-active', x === b)); tLang = b.dataset.lang; renderTexts();
}));
$('#t-form').addEventListener('change', () => refreshFrame());

/* =========================================================
   Настройки: соцсети, реквизиты, палитра, цифры, техника
   ========================================================= */
function listEditor(title, arr, cols, blank) {
  return `<div class="group" data-list="${title}"><h3>${title}</h3><div class="items">` + arr.map((it, i) => `<div class="item"><div class="item__fields"><div class="row${cols.length > 2 ? '3' : ''}">` +
    cols.map(([k, l, type]) => type === 'color'
      ? `<label class="field"><span>${l}</span><input type="color" data-li="${i}" data-lk="${k}" value="${esc(it[k] || '#999999')}"></label>`
      : `<label class="field"><span>${l}</span><input data-li="${i}" data-lk="${k}" ${type === 'number' ? 'type="number"' : ''} value="${esc(it[k] == null ? '' : it[k])}"></label>`).join('') +
    `</div></div><button class="icon-btn" data-ldel="${i}" title="Удалить">✕</button></div>`).join('') + `</div><button class="add-link" data-ladd>+ Добавить</button></div>`;
}
const SETTINGS = () => [
  ['Соцсети (первая — основная: на неё ведут кнопки «Написать в Telegram»)', draft.site.brand.socials, [['name', 'Название'], ['handle', 'Ник'], ['url', 'Ссылка'], ['name_en', 'Название (EN)']], { name: '', name_en: '', handle: '', url: 'https://' }],
  ['Цифры в блоке «О мастере»', draft.site.facts, [['value', 'Число', 'number'], ['suffix', 'После числа'], ['label', 'Подпись'], ['label_en', 'Подпись (EN)']], { value: 0, suffix: '', label: '', label_en: '' }],
  ['Палитра — «Из чего рождается цвет»', draft.dyes.items, [['name', 'Название'], ['part', 'Что используется'], ['gives', 'Какие оттенки'], ['color', 'Цвет кружка', 'color'], ['name_en', 'Название (EN)'], ['part_en', 'Что используется (EN)'], ['gives_en', 'Оттенки (EN)']], { name: '', name_en: '', part: '', part_en: '', gives: '', gives_en: '', color: '#A9566F' }]
];
function renderSettings() {
  const s = draft.seller, b = draft.site.brand, st = draft.site.settings, sh = shipCfg();
  $('#s-form').innerHTML = `
    <div class="group" data-obj="seller"><h3>Реквизиты продавца</h3><p class="hint">Подставляются во все документы (политика, согласие, cookie, оферта) и в подвал.</p>
      <div class="row">${fld('ФИО', 'name', s.name)}${fld('ИНН', 'inn', s.inn)}</div>
      <div class="row">${fld('Статус (ИП / самозанятая — пусто, если не нужно)', 'status', s.status)}${fld('ОГРНИП (для ИП)', 'ogrnip', s.ogrnip)}</div>
      <div class="row">${fld('E-mail', 'email', s.email)}${fld('Телефон', 'phone', s.phone)}</div>
      <div class="row">${fld('Telegram', 'telegram', s.telegram)}${fld('Регион', 'region', s.region)}</div>
      <div class="row">${fld('Почтовый адрес', 'address', s.address)}${fld('Дата редакции документов', 'date', s.date)}</div></div>
    <div class="group" data-obj="brand"><h3>Мастерская</h3>
      <div class="row">${fld('Где мастерская', 'studio', b.studio)}${fld('Где мастерская (EN)', 'studio_en', b.studio_en)}</div></div>` +
    SETTINGS().map(([t, arr, cols]) => listEditor(t, arr, cols)).join('') + `
    <div class="group" data-obj="shipping"><h3>Доставка СДЭК</h3>
      <p class="hint">Покупатель в корзине выбирает пункт выдачи или курьера; цена считается автоматически по самому дешёвому тарифу СДЭК. Город отправки задаёт, откуда считается доставка.</p>
      <label class="field"><span>Откуда отправляете сейчас</span><select data-k="origin">${(sh.origins || []).map((o) => `<option value="${esc(o.name)}" ${o.name === sh.origin ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label>
      <div class="field"><span>Города отправки (куда относите посылки)</span><div class="items" id="origins"></div></div>
      ${chk('Предлагать доставку курьером до двери (кроме пункта выдачи)', 'courier', sh.courier !== false)}
      <div class="row3">${fld('Коробка: длина, см', 'box.length:num', (sh.box || {}).length || 20, 'number')}${fld('ширина, см', 'box.width:num', (sh.box || {}).width || 19, 'number')}${fld('высота, см', 'box.height:num', (sh.box || {}).height || 13, 'number')}</div>
      <div class="row">${fld('Вес коробки и упаковки, г', 'tare_g:num', sh.tare_g || 100, 'number')}${fld('Сколько изделий в одной коробке', 'per_box:num', sh.per_box || 3, 'number', 'min="1"')}</div>
      <div class="row3">${fld('Вес платка, г', 'weights.default:num', (sh.weights || {}).default || 100, 'number')}${fld('Вес топа, г', 'weights.top:num', (sh.weights || {}).top || 150, 'number')}${fld('Вес палантина, г', 'weights.stole:num', (sh.weights || {}).stole || 150, 'number')}</div></div>
    <div class="group" data-obj="settings"><h3>Технические настройки</h3>
      <label class="field"><span>Поведение шапки</span><select data-k="headerMode">
        <option value="fade" ${st.headerMode === 'fade' ? 'selected' : ''}>Дымка под шапкой</option>
        <option value="hide" ${st.headerMode === 'hide' ? 'selected' : ''}>Прячется при прокрутке вниз</option>
        <option value="static" ${st.headerMode === 'static' ? 'selected' : ''}>Всегда на месте</option></select></label>
      ${chk('Галочка согласия на обработку данных стоит заранее (по 152-ФЗ лучше не включать)', 'consentPrechecked', st.consentPrechecked)}
      ${fld('Адрес функции приёма заказов в Telegram (не меняйте без необходимости)', 'ordersEndpoint', st.ordersEndpoint)}</div>`;
  bindFields($('[data-obj="seller"]'), draft.seller);
  bindFields($('[data-obj="brand"]'), draft.site.brand);
  bindFields($('[data-obj="settings"]'), draft.site.settings);
  bindFields($('[data-obj="shipping"]'), shipCfg());
  originsEditor($('[data-obj="shipping"]'), shipCfg().origins);
  const defs = SETTINGS();
  $$('#s-form [data-list]').forEach((g, gi) => {
    const [, arr, , blank] = defs[gi];
    g.addEventListener('input', (e) => {
      const el = e.target; if (el.dataset.li == null) return;
      arr[+el.dataset.li][el.dataset.lk] = el.type === 'number' ? Number(el.value) || 0 : el.value; updateDirty();
    });
    g.addEventListener('click', (e) => {
      if (e.target.closest('[data-ladd]')) { arr.push(clone(blank)); renderSettings(); updateDirty(); }
      const d = e.target.closest('[data-ldel]'); if (d && window.confirm('Удалить строку?')) { arr.splice(+d.dataset.ldel, 1); renderSettings(); updateDirty(); }
    });
  });
}
$('#s-form').addEventListener('change', () => refreshFrame());

/* ---------- Перетаскивание карточек ---------- */
function dragSort(box, sel, getArr) {
  let from = null;
  box.addEventListener('dragstart', (e) => { const c = e.target.closest(sel); if (c) { from = +c.dataset.i; c.classList.add('is-drag'); } });
  box.addEventListener('dragend', () => { $$(sel, box).forEach((c) => c.classList.remove('is-drag', 'is-over')); from = null; });
  box.addEventListener('dragover', (e) => { e.preventDefault(); $$(sel, box).forEach((c) => c.classList.remove('is-over')); const c = e.target.closest(sel); if (c) c.classList.add('is-over'); });
  box.addEventListener('drop', (e) => {
    e.preventDefault(); const c = e.target.closest(sel); if (from == null || !c) return;
    const arr = getArr(), to = +c.dataset.i; const [m] = arr.splice(from, 1); arr.splice(to, 0, m); from = null; changed();
  });
}

/* ---------- Отрисовка вкладок ---------- */
function renderLists() { renderProducts(); renderCategories(); renderMk(); renderReviews(); renderEvents(); }
function renderAll() { renderLists(); renderTexts(); renderSettings(); }

/* =========================================================
   Публикация
   ========================================================= */
$('#publish').addEventListener('click', async () => {
  if (document.activeElement && frame.contentDocument && frame.contentDocument.activeElement) frame.contentDocument.activeElement.blur && frame.contentDocument.activeElement.blur();
  const files = [];
  FILES.forEach((f) => { if (JSON.stringify(base[f]) !== JSON.stringify(draft[f])) files.push({ path: 'content/' + f + '.json', text: JSON.stringify(draft[f], null, 2) + '\n' }); });
  for (const [p, blob] of pending) if (used(p)) files.push({ path: p, blob });
  if (!files.length) return updateDirty();
  const btn = $('#publish'); btn.disabled = true; setStatus('Публикуем…');
  try {
    await commitFiles(files, 'Админка: ' + files.map((f) => f.path.replace('content/', '').replace('assets/img/uploads/', 'фото ')).join(', '));
    base = clone(draft); pending.clear();
    setStatus('Опубликовано — на сайте через 1–2 минуты', 'is-ok'); btn.disabled = true;
    toast('Готово! Изменения появятся на сайте через 1–2 минуты.', 6000);
  } catch (e) {
    updateDirty();
    toast(e.status === 409 || e.status === 422 ? 'Сайт только что изменили в другом окне. Обновите страницу админки и повторите правку.'
      : 'Не удалось опубликовать (' + e.message + '). Проверьте интернет и попробуйте ещё раз.', 8000);
  }
});

boot();
