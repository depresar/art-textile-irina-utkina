/*
 * Приёмщик заявок с сайта irinautkina.ru → Telegram.
 * Платформа: Yandex Cloud Functions, среда Node.js 18+ (точка входа: index.handler).
 *
 * Переменные окружения функции (задаются в консоли Yandex Cloud, НЕ в коде сайта):
 *   TELEGRAM_TOKEN   — токен бота от @BotFather
 *   TELEGRAM_CHAT_ID — куда слать (id чата Ирины или группы; несколько — через запятую)
 *   ALLOWED_ORIGINS  — с каких сайтов принимать (через запятую),
 *                      напр. https://irinautkina.ru,https://www.irinautkina.ru,https://depresar.github.io
 */

const MAX = { name: 80, contact: 120, city: 120, msg: 1500, text: 2000, items: 30 };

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
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Content-Type': 'application/json; charset=utf-8'
    }
  };
}

function reply(statusCode, headers, obj) {
  return { statusCode, headers, body: JSON.stringify(obj) };
}

/* Текст сообщения в Telegram (HTML-разметка) */
function formatMessage(d) {
  const lines = [];
  if (d.type === 'review') {
    lines.push('💬 <b>Новый отзыв с сайта</b> (на модерацию)');
    lines.push('');
    lines.push('<b>Имя:</b> ' + esc(clip(d.name, MAX.name)));
    lines.push('<b>О чём:</b> ' + (d.about === 'course' ? 'обучение' : 'изделие'));
    lines.push('');
    lines.push(esc(clip(d.text, MAX.text)));
  } else {
    lines.push('🛍 <b>Новый заказ с сайта</b>');
    lines.push('');
    const items = Array.isArray(d.items) ? d.items.slice(0, MAX.items) : [];
    items.forEach((it, i) => {
      lines.push((i + 1) + '. ' + esc(clip(it.title, 120)) + (it.sub ? ' — ' + esc(clip(it.sub, 120)) : '') + ' · ' + rub(it.price));
    });
    lines.push('<b>Итого:</b> ' + rub(d.total));
    lines.push('');
    lines.push('<b>Имя:</b> ' + esc(clip(d.name, MAX.name)));
    lines.push('<b>Контакт:</b> ' + esc(clip(d.contact, MAX.contact)));
    if (clip(d.city, MAX.city)) lines.push('<b>Город:</b> ' + esc(clip(d.city, MAX.city)));
    if (clip(d.msg, MAX.msg)) lines.push('<b>Комментарий:</b> ' + esc(clip(d.msg, MAX.msg)));
  }
  lines.push('');
  lines.push('<i>Язык сайта: ' + (d.lang === 'en' ? 'EN' : 'RU') + ' · согласие на обработку ПД: да</i>');
  return lines.join('\n');
}

function validate(d) {
  if (!d || typeof d !== 'object') return 'bad_json';
  if (d.website) return 'spam';                     /* скрытое поле-ловушка для ботов */
  if (d.consent !== true) return 'no_consent';
  if (!clip(d.name, MAX.name)) return 'no_name';
  if (d.type === 'review') {
    if (clip(d.text, MAX.text).length < 10) return 'no_text';
  } else if (d.type === 'order') {
    if (!clip(d.contact, MAX.contact)) return 'no_contact';
    if (!Array.isArray(d.items) || d.items.length === 0) return 'no_items';
  } else {
    return 'bad_type';
  }
  return null;
}

module.exports.handler = async function (event) {
  const hdrs = event.headers || {};
  const origin = hdrs.Origin || hdrs.origin || '';
  const cors = corsHeaders(origin);

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors.headers, body: '' };
  if (event.httpMethod !== 'POST') return reply(405, cors.headers, { ok: false, error: 'method' });
  if (!cors.ok) return reply(403, cors.headers, { ok: false, error: 'origin' });

  let data;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    if (raw.length > 20000) return reply(413, cors.headers, { ok: false, error: 'too_large' });
    data = JSON.parse(raw);
  } catch (e) {
    return reply(400, cors.headers, { ok: false, error: 'bad_json' });
  }

  const problem = validate(data);
  if (problem === 'spam') return reply(200, cors.headers, { ok: true }); /* ботам отвечаем «ок» и молча выбрасываем */
  if (problem) return reply(400, cors.headers, { ok: false, error: problem });

  const token = process.env.TELEGRAM_TOKEN;
  const chats = (process.env.TELEGRAM_CHAT_ID || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || chats.length === 0) return reply(500, cors.headers, { ok: false, error: 'not_configured' });

  const text = formatMessage(data);
  try {
    for (const chat of chats) {
      const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true })
      });
      const j = await r.json();
      if (!j.ok) { console.error('telegram error', j.description); return reply(502, cors.headers, { ok: false, error: 'telegram' }); }
    }
  } catch (e) {
    console.error('send failed', e && e.message);
    return reply(502, cors.headers, { ok: false, error: 'telegram' });
  }
  return reply(200, cors.headers, { ok: true });
};

/* для локальной проверки */
module.exports._formatMessage = formatMessage;
module.exports._validate = validate;
