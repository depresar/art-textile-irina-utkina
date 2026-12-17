/*
 * Облачная функция сайта irinautkina.ru: заказы → Telegram + доставка СДЭК.
 * Платформа: Yandex Cloud Functions, среда Node.js 18+ (точка входа: index.handler).
 *
 * Переменные окружения (задаются в консоли Yandex Cloud, НЕ в коде сайта):
 *   TELEGRAM_TOKEN   — токен бота от @BotFather
 *   TELEGRAM_CHAT_ID — куда слать (id чата или группы; несколько — через запятую)
 *   ALLOWED_ORIGINS  — с каких сайтов принимать, через запятую:
 *                      https://irinautkina.ru,https://www.irinautkina.ru,https://depresar.github.io
 *   SITE_URL         — адрес сайта, откуда берутся цены и вес товаров: https://irinautkina.ru
 *   CDEK_ACCOUNT     — СДЭК: Account / Идентификатор (личный кабинет → Интеграция)
 *   CDEK_SECURE      — СДЭК: Secure password / Пароль
 *   CDEK_TEST        — 1, чтобы работать с тестовым контуром СДЭК (api.edu.cdek.ru); иначе — пусто
 *
 * Запросы с сайта:
 *   POST  { type: 'order' | 'review', ... }   — заказ или отзыв → Telegram
 *   GET   ?action=cities&q=Пенза               — подсказка городов СДЭК
 *   GET   ?action=points&city=CODE             — пункты выдачи и постаматы в городе
 *   POST  ?action=calc  { city_code, items }   — стоимость доставки (склад-склад, самый дешёвый тариф)
 */

const MAX = { name: 80, contact: 120, city: 120, msg: 1500, text: 2000, items: 30 };

/* незаданная переменная окружения приходит как 'none' (пустые значения Яндекс не принимает) */
const env = (k) => { const v = process.env[k]; return v && v !== 'none' ? v : ''; };

function clip(v, n) { return String(v == null ? '' : v).trim().slice(0, n); }
function esc(s) { return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function rub(n) { return Number(n || 0).toLocaleString('ru-RU') + ' ₽'; }

function corsHeaders(origin) {
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.length === 0 || allowed.includes(origin);
  return {
    ok,
    headers: {
      'Access-Control-Allow-Origin': ok ? (origin || '*') : 'null',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Content-Type': 'application/json; charset=utf-8'
    }
  };
}
function reply(statusCode, headers, obj) { return { statusCode, headers, body: JSON.stringify(obj) }; }

/* =========================================================
   Данные сайта: цены, вес, настройки доставки (кэш 5 минут)
   ========================================================= */
let siteCache = { at: 0, data: null };
async function siteData() {
  if (siteCache.data && Date.now() - siteCache.at < 5 * 60 * 1000) return siteCache.data;
  const base = (process.env.SITE_URL || 'https://irinautkina.ru').replace(/\/$/, '');
  const [products, masterclasses, site] = await Promise.all(['products', 'masterclasses', 'site'].map((f) =>
    netFetch(base + '/content/' + f + '.json?t=' + Date.now()).then((r) => { if (!r.ok) throw new Error('site ' + f + ' ' + r.status); return r.json(); })));
  siteCache = { at: Date.now(), data: { products, masterclasses, site } };
  return siteCache.data;
}
const SHIP_DEFAULTS = {
  origin: 'Нижний Ломов',             // выбранный в админке город отправки
  origins: [
    { name: 'Нижний Ломов', postal: '442150', address: 'ул. Розы Люксембург, 13 (офис СДЭК)' },
    { name: 'Москва', postal: '', address: '' }
  ],
  courier: true,                      // предлагать доставку курьером до двери
  tariffs_pvz: [136, 234],            // склад-склад — до пункта выдачи
  tariffs_courier: [137, 233],        // склад-дверь — курьером до адреса
  box: { length: 20, width: 19, height: 13 }, // коробка S, см
  tare_g: 100,                       // вес коробки и упаковки, г
  per_box: 3,                        // сколько изделий кладём в одну коробку
  weights: { default: 100, top: 150, stole: 150 } // вес изделия по разделу, г (если у товара не указан свой)
};
function shipping(d) {
  const s = (d.site.settings && d.site.settings.shipping) || {};
  const m = Object.assign({}, SHIP_DEFAULTS, s, { box: Object.assign({}, SHIP_DEFAULTS.box, s.box), weights: Object.assign({}, SHIP_DEFAULTS.weights, s.weights) });
  if (!Array.isArray(m.origins) || !m.origins.length) m.origins = SHIP_DEFAULTS.origins;
  return m;
}
function originOf(s) {
  return (s.origins || []).find((o) => o && o.name === s.origin) || s.origins[0] || { name: s.from_city || 'Нижний Ломов', postal: s.from_postal || '442150' };
}
function tariffsFor(s, mode) { return mode === 'courier' ? (s.tariffs_courier || [137, 233]) : (s.tariffs_pvz || s.tariffs || [136, 234]); }

/* Позиции корзины по данным сайта: ключи вида 'p:3' (товар) и 'm:konspekt' (мастер-класс) */
function resolveItems(d, keys) {
  const out = [];
  (Array.isArray(keys) ? keys : []).slice(0, MAX.items).forEach((k) => {
    const [kind, id] = String(k).split(':');
    if (kind === 'p') {
      const p = d.products.items.find((x) => String(x.id) === id && !x.hidden);
      if (p) out.push({ key: k, physical: true, title: p.name, price: Number(p.price) || 0, category: p.category, weight: Number(p.weight) || 0 });
    } else if (kind === 'm') {
      const m = d.masterclasses.items.find((x) => String(x.id) === id);
      if (m) out.push({ key: k, physical: false, title: m.name, price: Number(m.price) || 0 });
    }
  });
  return out;
}
function packages(d, items) {
  const s = shipping(d), phys = items.filter((i) => i.physical);
  if (!phys.length) return [];
  const w = (i) => i.weight || s.weights[i.category] || s.weights.default;
  const boxes = Math.ceil(phys.length / s.per_box), out = [];
  for (let b = 0; b < boxes; b++) {
    const part = phys.slice(b * s.per_box, (b + 1) * s.per_box);
    out.push({ weight: Math.round(part.reduce((sum, i) => sum + w(i), 0) + s.tare_g), length: s.box.length, width: s.box.width, height: s.box.height });
  }
  return out;
}

/* =========================================================
   СДЭК API v2
   ========================================================= */
/* Сетевой запрос с повтором при обрыве соединения (бывает в облачной функции при повторном использовании соединения) */
async function netFetch(url, opts, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await fetch(url, opts); }
    catch (e) { if (i >= tries - 1) throw e; await new Promise((r) => setTimeout(r, 300 * (i + 1))); }
  }
}
const CDEK_BASE = () => (process.env.CDEK_TEST === '1' ? 'https://api.edu.cdek.ru' : 'https://api.cdek.ru');
let cdekToken = { value: '', until: 0 };
async function cdekAuth() {
  if (cdekToken.value && Date.now() < cdekToken.until) return cdekToken.value;
  if (!env('CDEK_ACCOUNT') || !env('CDEK_SECURE')) throw Object.assign(new Error('cdek not configured'), { code: 'cdek_not_configured' });
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: env('CDEK_ACCOUNT'), client_secret: env('CDEK_SECURE') });
  const r = await netFetch(CDEK_BASE() + '/v2/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw Object.assign(new Error('cdek auth ' + r.status), { code: 'cdek_auth' });
  cdekToken = { value: j.access_token, until: Date.now() + (Number(j.expires_in || 3600) - 60) * 1000 };
  return cdekToken.value;
}
async function cdek(path, opts = {}) {
  const t = await cdekAuth();
  const r = await netFetch(CDEK_BASE() + path, {
    method: opts.method || 'GET', body: opts.body ? JSON.stringify(opts.body) : undefined,
    headers: { Authorization: 'Bearer ' + t, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) }
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('cdek', path, r.status, JSON.stringify(j).slice(0, 500)); throw Object.assign(new Error('cdek ' + r.status + ' ' + JSON.stringify((j.errors || j.requests || j)).slice(0, 160)), { code: 'cdek' }); }
  return j;
}
async function cdekCities(q) {
  const list = await cdek('/v2/location/suggest/cities?country_code=RU&name=' + encodeURIComponent(q));
  return (Array.isArray(list) ? list : []).slice(0, 10).map((c) => ({ code: c.code, name: c.full_name || c.city }));
}
async function cdekPoints(cityCode) {
  const list = await cdek('/v2/deliverypoints?country_code=RU&type=ALL&city_code=' + encodeURIComponent(cityCode));
  return (Array.isArray(list) ? list : []).filter((p) => p.is_handout !== false).slice(0, 300).map((p) => ({
    code: p.code, type: p.type === 'POSTAMAT' ? 'postamat' : 'pvz',
    address: (p.location && (p.location.address || p.location.address_full)) || p.name,
    name: p.name, work_time: p.work_time || ''
  })).sort((a, b) => a.address.localeCompare(b.address, 'ru'));
}
const fromCache = {};
async function fromLocation(d) {
  const o = originOf(shipping(d)), key = o.name || 'default';
  if (fromCache[key]) return fromCache[key];
  let loc = null;
  try { const c = await cdekCities(o.name); if (c.length) loc = { code: c[0].code }; } catch (e) { console.error('fromLocation', e.message); }
  if (!loc && o.postal) loc = { postal_code: o.postal, country_code: 'RU' };
  if (!loc) throw Object.assign(new Error('origin unresolved'), { code: 'origin' });
  fromCache[key] = loc;
  return loc;
}
async function cdekCalc(d, cityCode, items, mode) {
  const pk = packages(d, items);
  if (!pk.length) return null;
  const s = shipping(d), codes = tariffsFor(s, mode);
  const res = await cdek('/v2/calculator/tarifflist', { method: 'POST', body: { from_location: await fromLocation(d), to_location: { code: Number(cityCode) }, packages: pk } });
  const opts = (res.tariff_codes || []).filter((x) => codes.includes(x.tariff_code));
  if (!opts.length) return { error: 'no_tariff' };
  const best = opts.reduce((a, b) => (b.delivery_sum < a.delivery_sum ? b : a));
  return { mode: mode === 'courier' ? 'courier' : 'pvz', price: Math.ceil(best.delivery_sum), days_min: best.period_min, days_max: best.period_max, tariff: best.tariff_code, tariff_name: best.tariff_name, packages: pk.length };
}

/* =========================================================
   Сообщение в Telegram
   ========================================================= */
function formatMessage(d) {
  const lines = [];
  if (d.type === 'review') {
    lines.push('💬 <b>Новый отзыв с сайта</b> (на модерацию)', '');
    lines.push('<b>Имя:</b> ' + esc(clip(d.name, MAX.name)));
    lines.push('<b>О чём:</b> ' + (d.about === 'course' ? 'обучение' : 'изделие'), '');
    lines.push(esc(clip(d.text, MAX.text)));
  } else {
    lines.push('🛍 <b>Новый заказ с сайта</b>', '');
    const items = Array.isArray(d.items) ? d.items.slice(0, MAX.items) : [];
    items.forEach((it, i) => lines.push((i + 1) + '. ' + esc(clip(it.title, 120)) + (it.sub ? ' — ' + esc(clip(it.sub, 120)) : '') + ' · ' + rub(it.price)));
    const goods = items.reduce((s, i) => s + (Number(i.price) || 0), 0);
    if (d.delivery) {
      lines.push('<b>Товары:</b> ' + rub(goods));
      lines.push('<b>Доставка СДЭК:</b> ' + (d.delivery.price != null ? rub(d.delivery.price) : 'рассчитать вручную') +
        (d.delivery.tariff_name ? ' (' + esc(d.delivery.tariff_name) + (d.delivery.days_min ? ', ' + d.delivery.days_min + '–' + d.delivery.days_max + ' дн.' : '') + ')' : ''));
      lines.push('<b>Итого:</b> ' + rub(goods + (Number(d.delivery.price) || 0)));
    } else {
      lines.push('<b>Итого:</b> ' + rub(d.total != null ? d.total : goods));
    }
    lines.push('');
    lines.push('<b>Имя:</b> ' + esc(clip(d.name, MAX.name)));
    lines.push('<b>Контакт:</b> ' + esc(clip(d.contact, MAX.contact)));
    if (d.delivery) {
      lines.push('<b>Город:</b> ' + esc(clip(d.delivery.city, MAX.city)));
      if (d.delivery.type === 'courier') lines.push('<b>Курьером до адреса:</b> ' + esc(clip(d.delivery.address, 300)));
      else lines.push('<b>Пункт СДЭК:</b> ' + esc(clip(d.delivery.point_code, 40)) + ' — ' + esc(clip(d.delivery.point_address, 200)));
      if (d.delivery.packages > 1) lines.push('<b>Коробок:</b> ' + d.delivery.packages);
    } else if (clip(d.city, MAX.city)) lines.push('<b>Город:</b> ' + esc(clip(d.city, MAX.city)));
    if (clip(d.msg, MAX.msg)) lines.push('<b>Комментарий:</b> ' + esc(clip(d.msg, MAX.msg)));
  }
  lines.push('', '<i>Язык сайта: ' + (d.lang === 'en' ? 'EN' : 'RU') + ' · согласие на обработку ПД: да</i>');
  return lines.join('\n');
}

function validate(d) {
  if (!d || typeof d !== 'object') return 'bad_json';
  if (d.website) return 'spam'; /* скрытое поле-ловушка для ботов */
  if (d.consent !== true) return 'no_consent';
  if (!clip(d.name, MAX.name)) return 'no_name';
  if (d.type === 'review') { if (clip(d.text, MAX.text).length < 10) return 'no_text'; }
  else if (d.type === 'order') {
    if (!clip(d.contact, MAX.contact)) return 'no_contact';
    if (!Array.isArray(d.items) || d.items.length === 0) return 'no_items';
  } else return 'bad_type';
  return null;
}

/* Заказ: цены и доставка пересчитываются по данным сайта, а не берутся из браузера */
async function prepareOrder(data) {
  if (!Array.isArray(data.keys) || !data.keys.length) return data; // старый формат — как есть
  const d = await siteData();
  const items = resolveItems(d, data.keys);
  if (!items.length) throw Object.assign(new Error('items'), { code: 'no_items' });
  const subs = {}; (data.items || []).forEach((i, n) => { subs[data.keys[n]] = i && i.sub; });
  const out = Object.assign({}, data, { items: items.map((i) => ({ title: i.title, sub: subs[i.key] || '', price: i.price })) });
  if (items.some((i) => i.physical)) {
    const dl = data.delivery || {}, mode = dl.type === 'courier' ? 'courier' : 'pvz';
    if (!dl.city_code) throw Object.assign(new Error('delivery'), { code: 'no_delivery' });
    if (mode === 'pvz' && !dl.point_code) throw Object.assign(new Error('delivery'), { code: 'no_delivery' });
    if (mode === 'courier' && !clip(dl.address, 300)) throw Object.assign(new Error('delivery'), { code: 'no_address' });
    let calc = null;
    try { calc = await cdekCalc(d, dl.city_code, items, mode); } catch (e) { console.error('calc at order', e.message); }
    out.delivery = { type: mode, city: dl.city,
      point_code: mode === 'pvz' ? dl.point_code : '', point_address: mode === 'pvz' ? dl.point_address : '',
      address: mode === 'courier' ? clip(dl.address, 300) : '',
      price: calc && calc.price != null ? calc.price : null, days_min: calc && calc.days_min, days_max: calc && calc.days_max,
      tariff_name: calc && calc.tariff_name, packages: calc && calc.packages };
  } else delete out.delivery;
  return out;
}

async function sendTelegram(text) {
  const token = env('TELEGRAM_TOKEN');
  const chats = env('TELEGRAM_CHAT_ID').split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || chats.length === 0) throw Object.assign(new Error('tg not configured'), { code: 'not_configured' });
  for (const chat of chats) {
    const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true })
    });
    const j = await r.json();
    if (!j.ok) { console.error('telegram error', j.description); throw Object.assign(new Error('telegram'), { code: 'telegram' }); }
  }
}

/* =========================================================
   Точка входа
   ========================================================= */
module.exports.handler = async function (event) {
  const hdrs = event.headers || {};
  const origin = hdrs.Origin || hdrs.origin || '';
  const cors = corsHeaders(origin);
  const q = event.queryStringParameters || {};

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors.headers, body: '' };
  if (!cors.ok) return reply(403, cors.headers, { ok: false, error: 'origin' });

  let data = {};
  if (event.httpMethod === 'POST') {
    try {
      const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
      if (raw.length > 20000) return reply(413, cors.headers, { ok: false, error: 'too_large' });
      data = raw ? JSON.parse(raw) : {};
    } catch (e) { return reply(400, cors.headers, { ok: false, error: 'bad_json' }); }
  } else if (event.httpMethod !== 'GET') return reply(405, cors.headers, { ok: false, error: 'method' });

  try {
    /* --- СДЭК --- */
    if (q.action === 'cities') {
      const s = clip(q.q, 60); if (s.length < 2) return reply(200, cors.headers, { ok: true, cities: [] });
      return reply(200, cors.headers, { ok: true, cities: await cdekCities(s) });
    }
    if (q.action === 'points') {
      if (!/^\d+$/.test(String(q.city || ''))) return reply(400, cors.headers, { ok: false, error: 'city' });
      return reply(200, cors.headers, { ok: true, points: await cdekPoints(q.city) });
    }
    if (q.action === 'calc') {
      if (!/^\d+$/.test(String(data.city_code || ''))) return reply(400, cors.headers, { ok: false, error: 'city' });
      const d = await siteData();
      const calc = await cdekCalc(d, data.city_code, resolveItems(d, data.keys), data.mode);
      if (!calc) return reply(200, cors.headers, { ok: true, delivery: null });
      if (calc.error) return reply(200, cors.headers, { ok: false, error: calc.error });
      return reply(200, cors.headers, { ok: true, delivery: calc });
    }

    /* --- Заказ / отзыв --- */
    if (event.httpMethod !== 'POST') return reply(405, cors.headers, { ok: false, error: 'method' });
    const problem = validate(data);
    if (problem === 'spam') return reply(200, cors.headers, { ok: true }); /* ботам — «ок», и молча выбрасываем */
    if (problem) return reply(400, cors.headers, { ok: false, error: problem });
    const ready = data.type === 'order' ? await prepareOrder(data) : data;
    await sendTelegram(formatMessage(ready));
    return reply(200, cors.headers, { ok: true, delivery: ready.delivery || null });
  } catch (e) {
    console.error('handler', e.code || '', e.message);
    const code = e.code || 'server';
    return reply(code === 'no_items' || code === 'no_delivery' || code === 'no_address' ? 400 : 502, cors.headers, { ok: false, error: code, detail: String(e.message || '').slice(0, 200) });
  }
};

/* для локальной проверки */
module.exports._formatMessage = formatMessage;
module.exports._validate = validate;
module.exports._packages = packages;
module.exports._resolveItems = resolveItems;
