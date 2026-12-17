/*
 * Загрузка контента сайта из content/*.json (эти файлы редактируются в админке /admin).
 * Собирает из них window.SITE, английские версии (I18N.en), тексты (I18N.ui),
 * отзывы (REVIEWS) и документы (LEGAL), затем запускает сайт (startApp).
 */
(function () {
  'use strict';
  var FILES = ['site', 'texts', 'categories', 'products', 'masterclasses', 'dyes', 'reviews', 'seller'];

  function get(name) {
    /* no-cache: браузер всегда сверяется с сервером, поэтому правки из админки видны сразу после публикации */
    return fetch('content/' + name + '.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(name + '.json: ' + r.status);
      return r.json();
    });
  }
  var str = function (v) { return v == null ? '' : String(v); };
  var list = function (v) { return Array.isArray(v) ? v : []; };
  var pick = function (en, ru) { return str(en).trim() ? en : ru; };

  function build(c) {
    var site = c.site, I = window.I18N;
    var products = list(c.products.items).filter(function (p) { return !p.hidden; });
    var mks = list(c.masterclasses.items);

    window.SITE = {
      settings: site.settings || {},
      brand: {
        latin: site.brand.latin,
        studio: site.brand.studio,
        socials: list(site.brand.socials).map(function (x) { return { name: x.name, handle: x.handle, url: x.url }; })
      },
      images: site.images || {},
      facts: list(site.facts),
      categories: list(c.categories.items).map(function (x) {
        return { id: str(x.id), title: x.title, size: x.size, material: x.material, cover: x.cover, noSize: !!x.noSize };
      }),
      products: products.map(function (p) {
        var imgs = list(p.images).filter(Boolean);
        return {
          id: str(p.id), category: str(p.category), name: p.name, kind: p.kind, price: Number(p.price) || 0,
          size: str(p.size).trim() || null, text: p.text, dyes: list(p.dyes), images: imgs, hover: p.hover || imgs[1] || imgs[0],
          edge: p.edge !== false, unique: p.unique !== false
        };
      }),
      productCommon: { material: c.products.common.material, care: c.products.common.care },
      masterclasses: mks.map(function (m) {
        return {
          id: str(m.id), type: m.type, name: m.name, price: Number(m.price) || 0, level: m.level, format: m.format,
          cover: m.cover, gallery: list(m.gallery).filter(Boolean), lead: m.lead, facts: list(m.facts), audience: m.audience,
          topics: list(m.topics).map(function (t) { return [t.title, t.text]; }), outro: m.outro
        };
      }),
      dyes: list(c.dyes.items).map(function (d) { return { name: d.name, part: d.part, gives: d.gives, color: d.color }; })
    };

    /* Английские версии — там, где они заполнены; иначе показывается русский текст */
    var en = { brand: { studio: pick(site.brand.studio_en, site.brand.studio), socials: {} }, categories: {}, products: {}, masterclasses: {}, dyes: [] };
    list(site.brand.socials).forEach(function (x) { if (str(x.name_en).trim()) en.brand.socials[x.name] = x.name_en; });
    list(c.categories.items).forEach(function (x) {
      var o = {};
      if (str(x.title_en).trim()) o.title = x.title_en;
      if (str(x.size_en).trim()) o.size = x.size_en;
      if (str(x.material_en).trim()) o.material = x.material_en;
      if (str(x.short_en).trim()) o.short = x.short_en;
      en.categories[str(x.id)] = o;
    });
    products.forEach(function (p) {
      var o = {};
      if (str(p.name_en).trim()) o.name = p.name_en;
      if (str(p.kind_en).trim()) o.kind = p.kind_en;
      if (str(p.text_en).trim()) o.text = p.text_en;
      if (list(p.dyes_en).length) o.dyes = p.dyes_en;
      en.products[str(p.id)] = o;
    });
    mks.forEach(function (m) {
      var o = {};
      ['name', 'type', 'format', 'level', 'lead', 'audience', 'outro'].forEach(function (k) { if (str(m[k + '_en']).trim()) o[k] = m[k + '_en']; });
      if (list(m.facts_en).length) o.facts = m.facts_en;
      if (list(m.topics_en).length) o.topics = m.topics_en.map(function (t) { return [t.title, t.text]; });
      en.masterclasses[str(m.id)] = o;
    });
    en.productCommon = { material: pick(c.products.common.material_en, c.products.common.material), care: pick(c.products.common.care_en, c.products.common.care) };
    en.dyes = list(c.dyes.items).map(function (d) { return { name: pick(d.name_en, d.name), part: pick(d.part_en, d.part), gives: pick(d.gives_en, d.gives) }; });
    I.en = en;

    /* Тексты сайта поверх словаря интерфейса */
    ['ru', 'en'].forEach(function (l) {
      var src = (c.texts || {})[l] || {}, ui = I.ui[l];
      Object.keys(src).forEach(function (k) {
        if (k === 'care' || k === 'manifesto_1' || k === 'manifesto_2') return;
        if (str(src[k]).trim()) ui[k] = src[k];
      });
      if (str(src.manifesto_1).trim()) ui.manifesto = [src.manifesto_1, str(src.manifesto_2)];
      if (list(src.care).length) ui.care = src.care.map(function (x) { return [x.label, x.title, x.text]; });
    });

    window.REVIEWS = list(c.reviews.items).map(function (r) {
      return { type: r.type === 'course' ? 'course' : 'item', name: str(r.name).trim() || null, topic: r.topic, topic_en: r.topic_en, text: r.text };
    });
    window.LEGAL = window.buildLegal(c.seller || {});
    window.EVENTS = list((c.events || {}).items);
  }

  /* Внутри админки сайт берёт черновик у неё, а не с сервера */
  var parentAdmin = null;
  try { if (window.parent !== window && window.parent.__iuDraft && /[?&]edit=1/.test(location.search)) parentAdmin = window.parent; } catch (e) { parentAdmin = null; }
  if (parentAdmin) {
    window.IU_EDIT = true;
    build(parentAdmin.__iuDraft());
    window.startApp();
    window.__iuRebuild = function (c) { build(c); window.__iuRender(); };
    return;
  }

  Promise.all(FILES.map(get).concat([get('events').catch(function () { return { items: [] }; })])).then(function (res) {
    var c = {}; FILES.forEach(function (f, i) { c[f] = res[i]; }); c.events = res[FILES.length];
    build(c);
    window.startApp();
  }).catch(function (e) {
    console.error(e);
    var app = document.getElementById('app');
    app.innerHTML = '<div class="wrap"><div class="empty" style="padding-block:160px"><h2>Не удалось загрузить сайт</h2>' +
      '<p>Обновите страницу. Если ошибка повторяется — проверьте последние изменения в админке.</p></div></div>';
    var pre = document.getElementById('preloader'); if (pre) pre.hidden = true;
  });
})();
