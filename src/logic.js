'use strict';
// Место закрыто macOS? Каждое проверяем отдельно, а не по общему признаку.
const shut = (env, k) => env.probes ? env.probes[k] === 1 : !env.fda;
// Мост к программе. В тестах подменяется window.__bridge.
const call = (op, args = {}) => window.__bridge ? window.__bridge(op, args)
  : window.webkit.messageHandlers.er.postMessage({ op, args }).then(s => JSON.parse(s)[0]);

const fmt = b => {
  const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let i = 0;
  while (b >= 999.5 && i < 4) { b /= 1000; i++; }
  return b.toLocaleString('ru-RU', { maximumFractionDigits: i > 2 && b < 100 ? 1 : 0 }) + '\u00a0' + u[i];
};
async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const x = list[i++]; await fn(x); }
  }));
}
const low = s => String(s || '').toLowerCase();
const flat = s => low(s).replace(/[\s_-]+/g, '');
const isApple = n => /^(group\.)?com\.apple(\.|$)/i.test(n);
const AGE = 3 * 86400;

// ---------- очистка ----------
const SYSTEM_CACHES = ['cloudkit', 'familycircle', 'gamekit', 'geoservices', 'passkit', 'metadata', 'askpermissiond'];
const WEB_CACHES = ['Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'CachedData'];

function isRunning(name, running) {
  const n = low(name);
  return running.some(r => {
    const id = low(r.id), title = low(r.name);
    return (id && (n === id || n.startsWith(id + '.'))) || (title && (n === title || n === title.split(' ')[0]));
  });
}

async function scan(env, onStep = () => {}) {
  const H = env.home, L = H + '/Library';
  const ls = async d => (await call('list', { path: d })) || [];
  const item = (name, paths) => ({ name, paths, bytes: 0, on: true, tag: '' });
  const kids = async d => (await ls(d)).map(e => item(e.name, [d + '/' + e.name]));

  const caches = async () => {
    const out = (await ls(L + '/Caches'))
      .filter(e => !isApple(e.name) && !SYSTEM_CACHES.includes(low(e.name)) && !(env.self && low(e.name).startsWith(low(env.self))))
      .map(e => item(e.name, [L + '/Caches/' + e.name]));
    // Figma, VS Code, Slack и другие программы на Chromium держат кэш в Application Support
    for (const e of await ls(L + '/Application Support')) {
      if (e.type !== 1 || isApple(e.name)) continue;
      const base = L + '/Application Support/' + e.name;
      const names = (await ls(base)).filter(x => x.type === 1).map(x => x.name);
      if (!names.includes('Code Cache') && !names.includes('GPUCache')) continue;
      out.push(item(e.name, names.filter(n => WEB_CACHES.includes(n)).map(n => base + '/' + n)));
    }
    if (env.fda) for (const e of await ls(L + '/Containers')) {
      if (isApple(e.name)) continue;
      const base = L + '/Containers/' + e.name + '/Data/Library/Caches';
      const paths = (await ls(base)).map(x => base + '/' + x.name);
      if (paths.length) out.push(item(e.name, paths));
    }
    return out;
  };
  const temp = async () => {
    const out = [];
    for (const d of [...new Set([env.tmp, env.systmp || '/private/tmp'])])
      for (const e of await ls(d)) if (!isApple(e.name) && e.uid === env.uid) out.push(item(e.name, [d + '/' + e.name]));
    return out;
  };
  const adobe = async () => {
    const out = [];
    for (const n of ['Media Cache Files', 'Media Cache', 'Peak Files']) {
      const base = L + '/Application Support/Adobe/Common/' + n, paths = (await ls(base)).map(e => base + '/' + e.name);
      if (paths.length) out.push(item(n, paths));
    }
    return out;
  };
  const dev = async () => {
    const out = [];
    for (const [n, base] of [['Xcode DerivedData', L + '/Developer/Xcode/DerivedData'], ['Gradle', H + '/.gradle/caches'], ['npm', H + '/.npm/_cacache'], ['Xcode: поддержка старых iOS', L + '/Developer/Xcode/iOS DeviceSupport']]) {
      const paths = (await ls(base)).map(e => base + '/' + e.name);
      if (paths.length) out.push(item(n, paths));
    }
    return out;
  };
  const flatKids = base => async () => kids(base);
  const models = async () => {
    const out = (await kids(H + '/.cache/huggingface/hub')).filter(i => /^(models|datasets)--/.test(i.name));
    out.forEach(i => i.name = i.name.replace(/^(models|datasets)--/, '').replace(/--/g, '/'));
    for (const [n, b] of [['Ollama: все модели', H + '/.ollama/models'], ['LM Studio: все модели', H + '/.lmstudio/models']]) {
      const paths = (await ls(b)).map(e => b + '/' + e.name);
      if (paths.length) out.push(item(n, paths));
    }
    return out;
  };
  const trashes = async () => {
    const out = await kids(H + '/.Trash'), V = (env.sysroot || '') + '/Volumes';
    for (const v of await ls(V)) if (v.type === 1) {
      const b = `${V}/${v.name}/.Trashes/${env.uid}`;
      for (const e of await ls(b)) out.push(item(v.name + ': ' + e.name, [b + '/' + e.name]));
    }
    return out;
  };
  const cats = [
    { id: 'caches', title: 'Кэш программ', note: 'Программы создадут его заново. Открытые программы не отмечены.', on: true, get: caches },
    { id: 'temp', title: 'Временные файлы', note: 'Только те, что не менялись больше трёх дней.', on: true, get: temp },
    { id: 'logs', title: 'Логи и отчёты о сбоях', note: 'Служебные записи программ.', on: true, get: async () => (await kids(L + '/Logs')).filter(i => !isApple(i.name)) },
    { id: 'adobe', title: 'Медиакэш Adobe', note: 'Premiere и After Effects пересоздадут его при открытии проекта, это займёт время.', on: false, get: adobe },
    { id: 'dev', title: 'Кэш разработчика', note: 'Следующая сборка пройдёт дольше и потребует интернет.', on: false, get: dev },
    { id: 'trash', title: 'Корзина', note: !shut(env, 'trash') ? 'Восстановить эти файлы будет нельзя.' : 'Нужен полный доступ к диску.', on: false, locked: shut(env, 'trash'),
      get: async () => !shut(env, 'trash') ? trashes() : [] },
    { id: 'mail', title: 'Вложения Почты', note: !shut(env, 'mail') ? 'Копии открытых вложений. Сами письма останутся.' : 'Нужен полный доступ к диску.', on: false, locked: shut(env, 'mail'),
      get: async () => !shut(env, 'mail') ? kids(L + '/Containers/com.apple.mail/Data/Library/Mail Downloads') : [] },
    { id: 'models', title: 'Модели ИИ', note: 'Hugging Face, Ollama, LM Studio. Удалённую модель придётся скачивать заново.', on: false, get: models },
    { id: 'phone', title: 'Резервные копии iPhone и iPad', note: 'Удаляйте, только если есть свежая копия в iCloud или на другом диске.', on: false, locked: shut(env, 'phone'),
      get: async () => !shut(env, 'phone') ? flatKids(L + '/Application Support/MobileSync/Backup')() : [] },
  ];
  const now = Date.now() / 1000;
  for (const c of cats) {
    onStep(c.title);
    let items = await c.get();
    await pool(items, 6, async i => {
      const m = await call('measure', { paths: i.paths });
      i.bytes = m.bytes;
      if (c.id === 'temp' && (m.sockets || m.errors || now - m.newest < AGE)) i.bytes = 0;
    });
    items = items.filter(i => i.bytes > 0).sort((a, b) => b.bytes - a.bytes);
    for (const i of items) {
      i.on = c.on;
      const busy = c.id === 'caches' ? isRunning(i.name, env.running)
        : c.id === 'adobe' && env.running.some(r => /^com\.adobe\./i.test(r.id) && /premiere|after ?effects|media ?encoder/i.test(r.id + r.name));
      if (busy) { i.on = false; i.tag = 'открыта'; }
    }
    c.items = items;
  }
  return cats;
}

// ---------- удаление программ ----------
const GENERIC = ['adobe', 'apple', 'google', 'microsoft', 'common', 'helper', 'app', 'electron', 'application', 'update', 'updater', 'launcher', 'installer', 'uninstaller', 'dock', 'addressbook', 'mobilesync', 'clouddocs', 'fileprovider', 'knowledge', 'crashreporter', 'homebrew'];
const goodId = id => /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/i.test(id) && !isApple(id);
const hasId = (entry, id) => {
  const n = low(entry).replace(/^[a-z0-9]{10}\.(?=.+\.)/, '').replace(/^group\./, ''), raw = low(entry), i = low(id);
  return [n, raw].some(x => x === i || x.startsWith(i + '.'));
};
const appNames = a => [...new Set((a.names || []).concat(a.name).map(low))].filter(n => n.length >= 3 && !GENERIC.includes(n));

function belongs(entry, app, apps, byName) {
  const others = apps.filter(o => o.path !== app.path);
  if (goodId(app.id) && hasId(entry, app.id))
    // com.foo.app.beta принадлежит Beta, если она установлена
    return !others.some(o => goodId(o.id) && o.id.length > app.id.length && hasId(entry, o.id));
  if (!byName) return false;
  const n = low(entry);
  return appNames(app).includes(n) && !others.some(o => appNames(o).includes(n));
}

async function leftovers(app, apps, env) {
  const sys = env.sysroot || '', found = [];
  const twin = apps.some(o => o.path !== app.path && o.id && low(o.id) === low(app.id));
  if (twin) return { twin, items: [] };
  const named = ['Application Support', 'Caches', 'Logs'];
  const places = [
    ...['Application Support', 'Caches', 'Preferences', 'Preferences/ByHost', 'Containers', 'Group Containers', 'Saved Application State',
      'HTTPStorages', 'WebKit', 'Logs', 'LaunchAgents', 'Application Scripts', 'Cookies'].map(d => [env.home, d]),
    ...['Application Support', 'Caches', 'Preferences', 'Logs', 'LaunchAgents', 'LaunchDaemons', 'PrivilegedHelperTools'].map(d => [sys, d]),
  ];
  const words = low(app.name).split(' '), maker = low((app.id || '').split('.')[1]);
  const others = apps.filter(o => o.path !== app.path);
  for (const [root, d] of places) {
    const base = root + '/Library/' + d;
    for (const e of (await call('list', { path: base })) || []) {
      if (isApple(e.name)) continue;
      const path = base + '/' + e.name;
      if (belongs(e.name, app, apps, named.includes(d))) { found.push({ path, admin: root === sys }); continue; }
      // Папка издателя: Google/Chrome, BraveSoftware/Brave-Browser
      if (!['Application Support', 'Caches'].includes(d) || e.type !== 1) continue;
      const v = low(e.name);
      if (!((words.length > 1 && v === words[0]) || (maker.length > 2 && v.startsWith(maker)))) continue;
      const rest = v === words[0] ? flat(words.slice(1).join(' ')) : '';
      const mine = n => flat(n) === flat(app.name) || (rest.length > 2 && !GENERIC.includes(rest) && flat(n) === rest) || (goodId(app.id) && low(n) === low(app.id));
      for (const s of (await call('list', { path })) || [])
        if (mine(s.name) && !others.some(o => flat(o.name) === flat(s.name))) found.push({ path: path + '/' + s.name, admin: root === sys });
    }
  }
  await pool(found, 6, async f => { f.bytes = (await call('measure', { paths: [f.path] })).bytes; f.on = true; });
  return { twin, items: found.sort((a, b) => b.bytes - a.bytes) };
}

// Остатки давно удалённых программ: имена вида com.издатель.программа, которых нет среди установленных.
async function orphans(apps, env) {
  const vendor = id => low(id).split('.').slice(0, 2).join('.');
  const have = new Set([...apps, ...env.running].filter(a => a.id).map(a => vendor(a.id)));
  have.add(vendor(env.self || 'space.erdesign'));
  const groups = {};
  for (const d of ['Application Support', 'Caches', 'Preferences', 'Containers', 'Group Containers', 'Saved Application State', 'HTTPStorages', 'WebKit', 'Application Scripts', 'LaunchAgents']) {
    const base = env.home + '/Library/' + d;
    for (const e of (await call('list', { path: base })) || []) {
      const n = e.name.replace(/\.(plist|savedState|binarycookies)$/i, '').replace(/^[A-Z0-9]{10}\.(?=.+\.)/, '').replace(/^group\./i, '');
      if (!/^[a-z]{2,6}\.[a-z0-9-]+\.[a-z0-9._-]+$/i.test(n) || isApple(n) || have.has(vendor(n))) continue;
      const id = n.split('.').slice(0, 3).join('.');
      (groups[low(id)] = groups[low(id)] || { id, paths: [], on: false }).paths.push(base + '/' + e.name);
    }
  }
  const list = Object.values(groups), known = new Set((await call('known', { ids: list.map(g => g.id) })).map(low));
  const out = list.filter(g => !known.has(low(g.id)));
  await pool(out, 6, async g => { g.bytes = (await call('measure', { paths: g.paths })).bytes; });
  return out.filter(g => g.bytes).sort((a, b) => b.bytes - a.bytes);
}

// ---------- обновления ----------
function cmpVer(a, b) {
  const p = v => String(v).split(/[.\-+ ]/).map(x => parseInt(x, 10) || 0), x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  return 0;
}
function newest(app, feed, os) {
  if (!feed.text) return null;
  if (feed.kind === 'mas') {
    let r; try { r = JSON.parse(feed.text).results[0]; } catch (e) { return null; }
    return r && r.version && cmpVer(r.version, app.version) > 0 && !(r.minimumOsVersion && cmpVer(r.minimumOsVersion, os) > 0) ? r.version : null;
  }
  const NS = 'http://www.andymatuschak.org/xml-namespaces/sparkle', doc = new DOMParser().parseFromString(feed.text, 'text/xml');
  let best = null;
  for (const it of doc.getElementsByTagName('item')) {
    const enc = it.getElementsByTagName('enclosure')[0];
    const get = k => { const e = it.getElementsByTagNameNS(NS, k)[0]; return (e && e.textContent.trim()) || (enc && enc.getAttributeNS(NS, k)) || ''; };
    if (get('channel')) continue;                       // бета-каналы не предлагаем
    if (get('minimumSystemVersion') && cmpVer(get('minimumSystemVersion'), os) > 0) continue;
    const build = get('version'), show = get('shortVersionString') || build;
    if (build && (!best || cmpVer(build, best.build) > 0)) best = { build, show };
  }
  return best && app.build && cmpVer(best.build, app.build) > 0 ? best.show : null;
}

// ---------- защита ----------
const ADWARE = /genieo|vsearch|conduit|searchmine|installmac|downlite|spigot|trovi|chumsearch|weknow|mughthesec|advancedmaccleaner|mac-?auto-?fixer|shopperhelper|pirrit|crossrider|bundlore|adload|searchmarquis|maccaptain/i;
function signState(t) {
  if (/not signed at all/i.test(t)) return 'none';
  if (/Signature=adhoc/i.test(t)) return 'adhoc';
  if (/Authority=(Software Signing|Apple Mac OS Application Signing)/i.test(t)) return 'apple';
  const m = /TeamIdentifier=([A-Z0-9]{10})\b/.exec(t);
  return m ? 'dev' : 'unknown';
}
// level: 2 — подозрительно, 1 — стоит проверить, 0 — обычная запись
function verdict(a) {
  const all = a.prog + ' ' + a.args;
  if (ADWARE.test(a.label + ' ' + all)) return { level: 2, why: 'Имя совпадает с известной рекламной программой' };
  if (/(^|\s)(\/private)?\/(tmp|var\/tmp)\/|\/Users\/Shared\//.test(all)) return { level: 2, why: 'Запускается из временной или общей папки' };
  if (/base64|\/dev\/tcp|curl\s.*\|\s*(ba|z)?sh|osascript\s+-e/i.test(all)) return { level: 2, why: 'Выполняет скрытый скрипт или качает код' };
  if (a.readable === false) return { level: 1, why: 'Файл повреждён или закрыт для чтения' };
  if (!a.exists) return { level: 1, why: 'Программа уже удалена, запись осталась' };
  if (/\/\.[^/]/.test(a.prog)) return { level: 1, why: 'Программа лежит в скрытой папке' };
  const s = signState(a.sign || '');
  if (s === 'none' || s === 'adhoc') return { level: 1, why: 'Нет подписи разработчика' };
  return { level: 0, why: '' };
}
const BROWSERS = [['Google Chrome', 'com.google.Chrome', 'Google/Chrome'], ['Яндекс Браузер', 'ru.yandex.desktop.yandex-browser', 'Yandex/YandexBrowser'], ['Brave', 'com.brave.Browser', 'BraveSoftware/Brave-Browser'],
  ['Microsoft Edge', 'com.microsoft.edgemac', 'Microsoft Edge'], ['Arc', 'company.thebrowser.Browser', 'Arc/User Data'], ['Vivaldi', 'com.vivaldi.Vivaldi', 'Vivaldi'], ['Opera', 'com.operasoftware.Opera', 'com.operasoftware.Opera']];
async function browserData(env) {
  const ls = async d => (await call('list', { path: d })) || [], AS = env.home + '/Library/Application Support/', out = [];
  const add = async (name, id, history, cookies) => {
    const open_ = env.running.some(r => low(r.id) === low(id));
    for (const [kind, paths] of [['История', history], ['Cookies', cookies]]) if (paths.length)
      out.push({ name: name + ': ' + kind.toLowerCase(), note: kind === 'Cookies' ? 'Придётся заново войти на сайты' : '', paths, busy: open_, on: false, bytes: (await call('measure', { paths })).bytes });
  };
  for (const [name, id, dir] of BROWSERS) {
    const hist = [], cook = [];
    for (const p of await ls(AS + dir)) if (p.type === 1 && (p.name === 'Default' || /^Profile /.test(p.name))) {
      const b = AS + dir + '/' + p.name, files = (await ls(b)).map(x => x.name), net = (await ls(b + '/Network')).map(x => x.name);
      for (const f of ['History', 'History-journal', 'Visited Links', 'Top Sites', 'Top Sites-journal']) if (files.includes(f)) hist.push(b + '/' + f);
      for (const f of ['Cookies', 'Cookies-journal']) { if (files.includes(f)) cook.push(b + '/' + f); if (net.includes(f)) cook.push(b + '/Network/' + f); }
    }
    await add(name, id, hist, cook);
  }
  const fox = [], form = [];
  for (const p of await ls(AS + 'Firefox/Profiles')) for (const f of await ls(AS + 'Firefox/Profiles/' + p.name)) {
    if (/^cookies\.sqlite(-wal|-shm)?$/.test(f.name)) fox.push(AS + 'Firefox/Profiles/' + p.name + '/' + f.name);
    if (f.name === 'formhistory.sqlite') form.push(AS + 'Firefox/Profiles/' + p.name + '/' + f.name);
  }
  await add('Firefox', 'org.mozilla.firefox', form, fox);
  await add('Safari', 'com.apple.Safari', (await ls(env.home + '/Library/Safari')).filter(f => /^History\.db(-wal|-shm)?$/.test(f.name)).map(f => env.home + '/Library/Safari/' + f.name), []);
  return out;
}

// ---------- похожие фото ----------
const bits = n => { n = n - ((n >>> 1) & 0x55555555); n = (n & 0x33333333) + ((n >>> 2) & 0x33333333); return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
function similar(imgs, limit = 5) {
  const list = imgs.filter(i => { const n = bits(i.a) + bits(i.b); return n > 5 && n < 59; });   // однотонные картинки сравнивать бессмысленно
  const groups = [], used = new Set();
  list.sort((x, y) => y.bytes - x.bytes);
  for (let i = 0; i < list.length; i++) {
    if (used.has(i)) continue;
    const g = [list[i]];
    for (let j = i + 1; j < list.length; j++) {
      if (used.has(j) || Math.abs(list[i].ratio - list[j].ratio) > 0.04) continue;
      if (bits(list[i].a ^ list[j].a) + bits(list[i].b ^ list[j].b) <= limit) { g.push(list[j]); used.add(j); }
    }
    if (g.length > 1) groups.push(g);
  }
  return groups;
}

