'use strict';
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null && k !== false)); return e; };
const sum = l => l.reduce((s, i) => s + (i.bytes || 0), 0);
const plural = (n, a, b, c) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? b : c);
const base = p => p.slice(p.lastIndexOf('/') + 1), dirOf = p => p.slice(0, p.lastIndexOf('/'));
const short = p => env && p.startsWith(env.home) ? '~' + p.slice(env.home.length) : p;
const day = t => t ? new Date(t * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const btn = (text, onclick, soft, off) => el('button', { className: 'btn' + (soft ? ' soft' : ''), textContent: text, onclick, disabled: !!off });
const link = (text, onclick) => el('button', { className: 'link', textContent: text, onclick });
const check = (on, fn, label, off) => { const c = el('input', { type: 'checkbox', checked: on, disabled: !!off }); c.setAttribute('aria-label', label); c.onchange = () => fn(c.checked); return c; };
const toggle = (on, fn, label) => { const c = check(on, fn, label); c.className = 'switch'; return c; };
const empty = (text, ...more) => el('div', { className: 'empty' }, el('div', { textContent: text }), ...more);
const TABS = [['home', 'Обзор'], ['clean', 'Очистка'], ['safe', 'Защита'], ['speed', 'Скорость'], ['apps', 'Программы'], ['files', 'Файлы'], ['map', 'Домашняя папка']];
let env, tab = '', cats = null, busy = '', open = new Set(), apps = null, cur = null;
const sub = { safe: 'check', speed: 'tasks', apps: 'remove', files: 'big' };

function ask(title, text, yes, no = 'Отмена') {
  return new Promise(done => {
    const back = document.activeElement;
    $('#ask-t').textContent = title; $('#ask-p').textContent = text; $('#ask-yes').textContent = yes; $('#ask-no').textContent = no; $('#ask-no').hidden = !no;
    $('#ask').hidden = false; (no ? $('#ask-no') : $('#ask-yes')).focus();
    const end = v => { $('#ask').hidden = true; document.onkeydown = null; if (back && back.isConnected) back.focus(); done(v); };
    $('#ask-yes').onclick = () => end(true); $('#ask-no').onclick = () => end(false);
    document.onkeydown = e => {
      if (e.key === 'Escape') end(false);
      if (e.key === 'Tab') { e.preventDefault(); if (no) (document.activeElement === $('#ask-no') ? $('#ask-yes') : $('#ask-no')).focus(); }
    };
  });
}
const tell = (title, text) => ask(title, text, 'Готово', '');
async function refresh() {
  env = await call('env');
  const used = env.total ? 100 * (env.total - env.free) / env.total : 0;
  const bar = el('div', { className: 'bar' + (used > 90 ? ' warn' : '') }, el('i')); bar.firstChild.style.width = used + '%';
  $('#disk').replaceChildren(el('div', {}, el('b', { className: 'num', textContent: fmt(env.free) }), ' свободно'), bar, el('div', { className: 'dim', textContent: 'из ' + fmt(env.total) }), el('div', { className: 'dim', textContent: 'Версия ' + (env.version || '') }));
}
// Перерисовка раздела с сохранением прокрутки
let shown = '';
function draw(which) {
  if (which && which !== tab) return;
  const id = tab + '/' + (sub[tab] || ''), old = $('main .scroll'), top = old && shown === id ? old.scrollTop : 0;
  $('main').replaceChildren(VIEWS[tab]());
  shown = id;
  const now = $('main .scroll'); if (now) now.scrollTop = top;
}
function go(t, s) {
  tab = t; if (s) sub[t] = s;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.id === 't-' + t);
  draw(); if (START[t]) START[t]();
}
const subs = list => {
  const n = el('div', { className: 'subs' });
  n.setAttribute('role', 'tablist');
  for (const [id, name] of list) { const b = el('button', { textContent: name, onclick: () => go(tab, id) }); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', sub[tab] === id); n.append(b); }
  return n;
};
const head = (big, dim, ...acts) => el('div', { className: 'head' }, el('div', {}, el('div', { className: 'big num', textContent: big }), el('div', { className: 'dim', textContent: dim })), ...acts);
const view = (...k) => el('div', { className: 'view' }, ...k);
const scroll = (...k) => el('div', { className: 'scroll' }, ...k);
// Ленивая загрузка: состояние { busy, data, error }
const lazy = {};
function load(key, fn, force) {
  const s = lazy[key] = lazy[key] || {};
  if (s.busy || (s.data && !force)) return s.wait || Promise.resolve();
  s.busy = true; s.error = ''; draw();
  return s.wait = fn().then(d => { s.data = d; }, () => { s.error = 'Не получилось. Попробуйте ещё раз.'; }).then(() => { s.busy = false; draw(); });
}
const pending = (key, text, retry) => { const s = lazy[key] || {}; return s.busy || !s.data ? (s.error ? empty(s.error, btn('Повторить', retry)) : empty(text)) : null; };
async function record(b) { if (b > 0) await call('journal', { add: b }); }
async function needApps(force) {
  if (!env) await refresh();
  if (!apps || force) apps = (await call('apps')).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return apps;
}
async function toTrash(items, extra = '', mode = 'file') {
  if (!await ask('Переместить в Корзину: ' + fmt(sum(items)) + '?', plural(items.length, 'файл', 'файла', 'файлов') + '. Пока Корзина не очищена, всё можно вернуть.' + extra, 'В Корзину')) return null;
  const res = await call('trash', { paths: items.map(i => i.path), mode });
  const ok = new Set(res.filter(r => r.ok).map(r => r.path)), bad = res.filter(r => !r.ok);
  if (bad.length) await tell('Не всё удалось переместить', 'Остались на месте:\n' + bad.slice(0, 20).map(r => short(r.path)).join('\n'));
  refresh();
  return ok;
}

// ---------- обзор ----------
let care = null, careBusy = '';
async function runCare() {
  if (careBusy || busy) return;
  const step = t => { careBusy = t; draw('home'); };
  care = null;
  try {
    step('Ищу лишние файлы'); await doScan();
    step('Проверяю защиту'); await load('safe', loadSafe, true);
    step('Ищу обновления программ'); await load('updates', loadUpdates, true);
    step('Ищу дубли в Загрузках'); const d = await call('dups', { roots: [env.home + '/Downloads'], min: 1 });
    care = { dups: d.filter((f, i) => i && d[i - 1].group === f.group) };
  } finally { careBusy = ''; draw('home'); }
}
function warnings() {
  const s = lazy.safe && lazy.safe.data; if (!s) return 0;
  return s.agents.filter(a => a.v.level).length + s.checks.filter(c => !c.ok).length;
}
function viewHome() {
  const J = lazy.journal && lazy.journal.data, B = lazy.stats && lazy.stats.data, A = lazy.alerts && lazy.alerts.data;
  const n = cats ? sum(chosen()) : 0, ups = lazy.updates && lazy.updates.data;
  const top = careBusy ? head('Проверяю', careBusy + '…', btn('Проверить Mac', runCare, false, true))
    : care ? head(fmt(n), n ? 'можно очистить прямо сейчас' : 'Лишнего не нашлось', btn('Проверить снова', runCare, true), btn('Очистить', doClean, false, !n))
    : head('Проверка Mac', 'Лишние файлы, защита, обновления и дубли за один проход', btn('Проверить Mac', runCare));
  const line = (title, note, val, act) => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: title }), el('div', { className: 'dim', textContent: note })), val && el('span', { className: 'num', textContent: val }), act);
  const list = scroll();
  if (care) {
    const w = warnings();
    list.append(line('Очистка', 'Кэш, временные файлы и логи', fmt(n), link('Посмотреть', () => go('clean'))),
      line('Защита', w ? plural(w, 'замечание', 'замечания', 'замечаний') : 'Замечаний нет', '', link('Посмотреть', () => go('safe', 'check'))),
      line('Обновления', ups && ups.length ? ups.map(u => u.app.name).slice(0, 4).join(', ') : 'Новых версий не нашлось', ups && ups.length ? String(ups.length) : '', link('Посмотреть', () => go('apps', 'updates'))),
      line('Дубли в Загрузках', care.dups.length ? plural(care.dups.length, 'лишняя копия', 'лишние копии', 'лишних копий') : 'Дублей нет', care.dups.length ? fmt(sum(care.dups)) : '', link('Посмотреть', () => { root = env.home + '/Downloads'; delete lazy.dups; go('files', 'dups'); })));
  }
  if (B) {
    const b = B.battery, h = B.health || {};
    list.append(el('div', { className: 'title', textContent: 'Состояние' }),
      line('Диск', 'Свободно из ' + fmt(env.total), fmt(env.free), link('Посмотреть', () => go('map'))),
      line('Память', B.heavy.name ? 'Больше всех занимает ' + B.heavy.name : '', B.mem.total ? Math.round(100 * B.mem.used / B.mem.total) + '\u00a0%' : '', link('Программы', () => go('speed', 'procs'))));
    if (b.percent != null) list.append(line('Батарея', h.health ? 'Осталось ' + Math.round(h.health) + '\u00a0% исходной ёмкости, ' + plural(h.cycles, 'цикл', 'цикла', 'циклов') : '', Math.round(b.percent) + '\u00a0%'));
  }
  list.append(el('div', { className: 'title', textContent: 'Дополнительно' }),
    line('Протереть экран', 'Экран станет чёрным, клавиши отключатся на минуту', '', link('Начать', () => call('wipe'))),
    line('Предупреждения', 'Когда мало места, памяти, заряда мыши или Mac греется', '', A && toggle(A.on, async on => { await load('alerts', () => call('alerts', { on }), true); if (on && !lazy.alerts.data.on) tell('Уведомления выключены', 'Разрешите их для ER Cleaner в Системных настройках, раздел «Уведомления».'); }, 'Предупреждения')));
  if (J && J.count) list.append(line('Всего освобождено', plural(J.count, 'очистка', 'очистки', 'очисток'), fmt(J.freed)));
  return view(top, list);
}
const startHome = async () => { if (!env) await refresh(); load('stats', () => call('stats'), true); load('journal', () => call('journal'), true); load('alerts', () => call('alerts')); };

// ---------- очистка ----------
const chosen = () => cats.flatMap(c => c.items.filter(i => i.on));
async function doScan() {
  if (busy) return;
  busy = 'Ищу лишнее'; cats = null; draw('clean');
  try { await refresh(); cats = await scan(env, t => { busy = 'Проверяю: ' + t.toLowerCase(); draw('clean'); }); }
  finally { busy = ''; draw('clean'); }
}
function viewClean() {
  if (!cats) return view(busy ? empty(busy + '…') : empty('Кэш, временные файлы, логи и другое, что можно удалить.', btn('Проверить', doScan)));
  const n = sum(chosen()), all = sum(cats.flatMap(c => c.items)), list = scroll();
  for (const c of cats) {
    const on = c.items.filter(i => i.on), cb = check(on.length > 0 && on.length === c.items.length, v => { c.items.forEach(i => i.on = v); draw(); }, c.title, !c.items.length || busy);
    cb.indeterminate = on.length > 0 && on.length < c.items.length;
    const t = el('button', { className: 't', disabled: !c.items.length }, el('b', { textContent: c.title }), el('div', { className: 'dim', textContent: c.note }));
    t.setAttribute('aria-expanded', open.has(c.id)); t.onclick = () => { open.has(c.id) ? open.delete(c.id) : open.add(c.id); draw(); };
    const right = c.locked ? link('Дать доступ', () => call('access'))
      : el('span', { className: 'num' + (c.items.length ? '' : ' dim'), textContent: c.items.length ? fmt(sum(c.items)) : 'пусто' });
    const cat = el('div', { className: 'cat' }, el('div', { className: 'row' }, cb, t, right));
    if (open.has(c.id) && c.items.length) {
      const box = el('div', { className: 'items' });
      for (const i of c.items.slice(0, 200))
        box.append(el('label', { title: i.paths[0] }, check(i.on, v => { i.on = v; draw(); }, i.name, busy), el('span', { className: 'cut', textContent: i.name }), i.tag && el('span', { className: 'tag', textContent: i.tag }), el('span', { className: 'num dim', textContent: fmt(i.bytes) })));
      if (c.items.length > 200) box.append(el('div', { className: 'dim', textContent: 'И ещё ' + (c.items.length - 200) + ' мелких' }));
      cat.append(box);
    }
    list.append(cat);
  }
  const go_ = btn('Очистить', doClean, false, !n || busy); go_.id = 'do-clean';
  return view(head(fmt(n), busy ? busy + '…' : 'выбрано из ' + fmt(all), btn('Проверить снова', doScan, true, busy), go_),
accessBanner(), list);
}
const PLACES = { trash: 'Корзина', mail: 'вложения Почты', phone: 'копии iPhone', safari: 'Safari', messages: 'Сообщения', rights: 'список разрешений' };
function accessBanner() {
  const closed = Object.keys(PLACES).filter(k => shut(env, k)); if (env.fda && !closed.length) return null;
  return el('div', { className: 'banner' }, el('span', {}, env.fda ? 'Доступ есть, но часть мест macOS держит закрытыми.' : 'macOS не даёт ER Cleaner полный доступ к диску. Включите его в настройках и перезапустите программу.',
    el('div', { className: 'dim', textContent: 'Закрыто: ' + closed.map(k => PLACES[k]).join(', ') + '.' })), link('Открыть настройки', () => call('access')), link('Перезапустить', () => call('restart')));
}
async function doClean() {
  if (busy) return;
  const list = chosen(), size = sum(list), hard = cats.filter(c => ['trash', 'phone', 'models'].includes(c.id) && c.items.some(i => i.on)).map(c => c.title.toLowerCase());
  if (!await ask('Удалить ' + fmt(size) + '?', 'Файлы удалятся сразу, минуя Корзину.' + (hard.length ? ' В том числе навсегда: ' + hard.join(', ') + '.' : '') + ' Лучше сначала закрыть программы, кэш которых вы отметили.', 'Удалить')) return;
  let freed = 0, skipped = 0, done = 0;
  busy = 'Удаляю'; draw();
  try {
    for (const i of list) {
      for (const r of await call('remove', { paths: i.paths })) { freed += r.freed; if (r.code) skipped++; }
      busy = 'Удалено ' + (++done) + ' из ' + list.length; if (done % 5 === 0) draw('clean');
    }
  } finally { busy = ''; }
  await record(freed);
  await doScan(); draw('home');
  await tell('Освобождено ' + fmt(freed), skipped ? 'Пропущено: ' + skipped + '. Эти файлы заняты программами или защищены macOS.' : 'Всё выбранное удалено.');
}

// ---------- защита ----------
async function loadSafe() {
  await needApps();
  const s = await call('security'), agents = await call('agents');
  agents.forEach(a => a.v = verdict(a)); agents.sort((a, b) => b.v.level - a.v.level);
  const unsigned = [];
  await pool(apps.slice(), 4, async a => { const st = signState(await call('sign', { path: a.path })); if (st === 'none' || st === 'adhoc' || ADWARE.test(a.name + a.id)) unsigned.push(a); });
  return { agents, unsigned, checks: [
    { title: 'Проверка программ (Gatekeeper)', ok: /assessments enabled/i.test(s.gatekeeper), bad: 'Выключена: macOS не проверяет скачанные программы', to: 'privacy' },
    { title: 'Шифрование диска (FileVault)', ok: /FileVault is On/i.test(s.filevault), bad: 'Выключено: файлы можно прочитать, сняв диск', to: 'filevault' },
    { title: 'Защита системы (SIP)', ok: /status:\s*enabled/i.test(s.sip), bad: 'Выключена: системные файлы можно изменить', to: '' },
    { title: 'Брандмауэр', ok: /enabled|State = [12]/i.test(s.firewall) && !/disabled/i.test(s.firewall), bad: 'Выключен: важно в чужих сетях Wi-Fi', to: 'firewall' }] };
}
const PERMS = { SystemPolicyAllFiles: 'Полный доступ к диску', Accessibility: 'Управление компьютером', ScreenCapture: 'Запись экрана', ListenEvent: 'Отслеживание клавиатуры', PostEvent: 'Имитация нажатий', Camera: 'Камера', Microphone: 'Микрофон',
  AddressBook: 'Контакты', Calendar: 'Календарь', Reminders: 'Напоминания', Photos: 'Фото', PhotosAdd: 'Добавление фото', AppleEvents: 'Управление программами', BluetoothAlways: 'Bluetooth', SystemPolicyDesktopFolder: 'Рабочий стол',
  SystemPolicyDocumentsFolder: 'Документы', SystemPolicyDownloadsFolder: 'Загрузки', SystemPolicyNetworkVolumes: 'Сетевые диски', SystemPolicyRemovableVolumes: 'Внешние диски', SystemPolicyAppBundles: 'Изменение программ', SystemPolicyAppData: 'Данные других программ', SpeechRecognition: 'Распознавание речи', MediaLibrary: 'Медиатека' };
const permName = s => PERMS[s.replace(/^kTCCService/, '')] || s.replace(/^kTCCService/, '');
function viewSafe() {
  const bar = subs([['check', 'Проверка'], ['privacy', 'Следы в браузерах'], ['perms', 'Разрешения']]);
  if (sub.safe === 'privacy') {
    const w = pending('privacy', 'Смотрю браузеры…', startSafe); if (w) return view(bar, w);
    const l = lazy.privacy.data, on = l.filter(i => i.on);
    return view(bar, l.length ? scroll(...l.map(i => el('label', { className: 'row' }, check(i.on, v => { i.on = v; draw(); }, i.name, i.busy), el('div', { className: 't' }, el('b', { textContent: i.name }), el('div', { className: 'dim', textContent: i.busy ? 'Сначала закройте браузер' : i.note })), el('span', { className: 'num dim', textContent: fmt(i.bytes) })))) : empty('Историю браузеров не вижу. Для Safari нужен полный доступ к диску.', btn('Открыть настройки', () => call('access'))),
      l.length && el('div', { className: 'foot' }, el('span', { className: 'dim', textContent: 'Пароли и закладки не затрагиваются. Синхронизация может вернуть историю.' }), btn('Удалить', async () => {
        if (!await ask('Удалить следы?', on.map(i => i.name).join('\n') + '\n\nВернуть их будет нельзя.', 'Удалить')) return;
        let bad = 0; for (const i of on) for (const r of await call('remove', { paths: i.paths })) if (r.code) bad++;
        await refresh(); await load('privacy', () => browserData(env), true); await tell(bad ? 'Удалено не всё' : 'Следы удалены', bad ? 'Часть файлов занята. Закройте браузер и повторите.' : 'Готово.');
      }, false, !on.length)));
  }
  if (sub.safe === 'perms') {
    const w = pending('perms', 'Читаю разрешения…', startSafe); if (w) return view(bar, w);
    const by = {}; for (const p of lazy.perms.data) (by[p.service] = by[p.service] || []).push(p);
    const names = Object.keys(by).sort((a, b) => permName(a).localeCompare(permName(b), 'ru'));
    if (!names.length) return view(bar, empty('Чтобы увидеть, каким программам что разрешено, нужен полный доступ к диску.', btn('Открыть настройки', () => call('access'))));
    return view(bar, scroll(...names.flatMap(s => [el('div', { className: 'title', textContent: permName(s) }), ...by[s].map(p => el('div', { className: 'file' }, el('span', { className: 'cut', title: p.id, textContent: p.path ? base(p.path).replace(/\.app$/, '') : p.id }), !p.path && el('span', { className: 'tag', textContent: 'программа удалена' }),
      link('Отозвать', async () => { if (!await ask('Отозвать разрешение?', permName(s) + ': ' + (p.path ? base(p.path) : p.id) + '. Программа сможет запросить его снова.', 'Отозвать')) return; const ok = await call('permreset', { service: p.service, id: p.id }); await load('perms', () => call('perms'), true); if (!ok) { call('goto', { to: 'privacy' }); } })))])),
      el('div', { className: 'foot' }, el('span', { className: 'dim', textContent: 'Если macOS не даст отозвать разрешение, откроются настройки.' }), btn('Настройки macOS', () => call('goto', { to: 'privacy' }), true)));
  }
  const w = pending('safe', 'Проверяю настройки защиты, автозапуск и подписи программ…', startSafe); if (w) return view(bar, w);
  const d = lazy.safe.data, bad = d.agents.filter(a => a.v.level), n = warnings();
  return view(bar, head(n ? plural(n, 'замечание', 'замечания', 'замечаний') : 'Замечаний нет', 'Это проверка по признакам, а не антивирус с базой вирусов', btn('Проверить снова', () => load('safe', loadSafe, true), true)), scroll(
    ...d.checks.map(c => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: c.title }), el('div', { className: 'dim', textContent: c.ok ? 'Включено' : c.bad })), c.ok ? null : c.to && link('Настроить', () => call('goto', { to: c.to })))),
    bad.length && el('div', { className: 'title', textContent: 'Автозапуск, который стоит проверить' }), ...(bad.length ? bad.map(agentRow) : []),
    d.unsigned.length && el('div', { className: 'title', textContent: 'Программы без подписи разработчика' }),
    ...d.unsigned.map(a => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: a.name }), el('div', { className: 'dim', textContent: 'Нормально для своих и открытых программ. Незнакомую лучше удалить.' })), link('Открыть карточку', () => { go('apps', 'remove'); pick(a); })))));
}
const startSafe = () => sub.safe === 'privacy' ? load('privacy', async () => { await refresh(); return browserData(env); }) : sub.safe === 'perms' ? load('perms', () => call('perms')) : load('safe', loadSafe);

// ---------- скорость ----------
const TASKS = [['ram', 'Освободить память', 'Сбрасывает файловый кэш. Эффект временный: macOS заполнит его снова.', 1], ['dns', 'Сбросить кэш DNS', 'Помогает, если сайт не открывается или открывается старый адрес.', 1], ['snapshots', 'Удалить снимки Time Machine', 'Освобождает место, занятое локальными снимками. Копии на внешнем диске останутся.', 1],
  ['spotlight', 'Перестроить поиск Spotlight', 'Если поиск не находит файлы. Индексация займёт до нескольких часов.', 1], ['openwith', 'Починить меню «Открыть в программе»', 'Убирает дубли и удалённые программы из меню.', 0], ['finder', 'Перезапустить Finder и Dock', 'Если зависли значки или предпросмотр. Окна Finder закроются.', 0],
  ['mail', 'Ускорить Почту', 'Сжимает базу писем. Почта должна быть закрыта.', 0], ['disk', 'Проверить диск', 'Ищет ошибки файловой системы, ничего не меняет. Mac может подвиснуть на минуту.', 0], ['rights', 'Исправить права на свои файлы', 'Если программы не могут сохранить файлы в вашей папке.', 1]];
const task = {};
async function runTask(t) {
  task[t[0]] = 'Выполняю…'; draw();
  const r = await call('task', { id: t[0] });
  task[t[0]] = r.ok ? 'Готово' : /-128|cancel/i.test(r.out) ? 'Отменено' : 'Не удалось'; draw('speed'); refresh();
  if (task[t[0]] === 'Не удалось') tell(t[1], r.out.trim().slice(0, 600) || 'macOS не выполнила задачу.');
}
const SCOPE = { user: 'только для вас', global: 'для всех пользователей', daemon: 'служба системы, нужен пароль' };
function agentRow(a) {
  return el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: a.label }), el('span', { className: 'dim cut', textContent: (a.v.why || SCOPE[a.scope]) + '. ' + short(a.prog), title: a.args || a.prog })),
    a.v.level === 2 && el('span', { className: 'tag hot', textContent: 'подозрительно' }), link('Удалить', async () => {
      if (!await ask('Удалить автозапуск?', a.label + '\nФайл переместится в Корзину. Сама программа останется.', 'В Корзину')) return;
      const [r] = await call('trash', { paths: [a.path] }); if (!r.ok) await tell('Не удалось удалить', 'macOS не дала переместить файл.'); reloadAgents();
    }), toggle(!a.disabled, async on => { const r = await call('agent', { scope: a.scope, label: a.label, path: a.path, on: on ? 1 : 0 }); if (!r.ok) await tell('Не удалось изменить', 'macOS не дала изменить эту запись.'); reloadAgents(); }, 'Запускать ' + a.label));
}
async function reloadAgents() {
  const l = await call('agents'); l.forEach(a => a.v = verdict(a)); l.sort((a, b) => b.v.level - a.v.level || a.label.localeCompare(b.label));
  lazy.agents = { data: l }; if (lazy.safe && lazy.safe.data) lazy.safe.data.agents = l; draw();
}
function viewSpeed() {
  const bar = subs([['tasks', 'Обслуживание'], ['auto', 'Автозагрузка'], ['procs', 'Что нагружает Mac']]);
  if (sub.speed === 'auto') {
    const w = pending('agents', 'Читаю автозагрузку…', startSpeed); if (w) return view(bar, w);
    const L = lazy.logins && lazy.logins.data, l = lazy.agents.data;
    return view(bar, scroll(el('div', { className: 'title', textContent: 'Открываются при входе' }),
      ...(!L ? [el('div', { className: 'file dim', textContent: 'Читаю…' })] : !L.ok ? [el('div', { className: 'row' }, el('span', { className: 't dim', textContent: 'Разрешите ER Cleaner управлять System Events или откройте список в настройках.' }), link('Открыть настройки', () => call('goto', { to: 'login' })))]
        : L.items.length ? L.items.map(i => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: i.name }), el('span', { className: 'dim cut', textContent: i.exists ? short(i.path) : 'Программа не найдена' })), link('Убрать', async () => { await call('loginremove', { name: i.name }); load('logins', () => call('loginitems'), true); }))) : [el('div', { className: 'file dim', textContent: 'Пусто' })]),
      el('div', { className: 'title', textContent: 'Работают в фоне' }), ...(l.length ? l.map(agentRow) : [el('div', { className: 'file dim', textContent: 'Сторонних записей нет' })])),
      el('div', { className: 'foot' }, el('span', { className: 'dim', textContent: 'Переключатель отключает запись, не удаляя её.' }), btn('Настройки macOS', () => call('goto', { to: 'login' }), true)));
  }
  if (sub.speed === 'procs') {
    const w = pending('procs', 'Считаю…', startSpeed); if (w) return view(bar, w);
    return view(bar, scroll(...lazy.procs.data.slice(0, 40).map(p => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: p.name }), el('div', { className: 'dim num', textContent: 'Процессор ' + Math.round(p.cpu) + '\u00a0%' })), el('span', { className: 'num', textContent: fmt(p.bytes) }),
      link('Закрыть', async () => { if (!await ask('Закрыть «' + p.name + '»?', 'Программа спросит про несохранённые файлы.', 'Закрыть')) return; if (!await call('quit', { path: p.path })) await tell('Программа не закрылась', 'Возможно, она ждёт вашего ответа.'); loadProcs(); })))),
      el('div', { className: 'foot' }, el('span', { className: 'dim', textContent: 'Процессор: 100\u00a0% равны одному ядру.' }), btn('Обновить', loadProcs, true)));
  }
  return view(bar, scroll(...TASKS.map(t => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: t[1] }), el('div', { className: 'dim', textContent: t[2] })), t[3] ? el('span', { className: 'tag', textContent: 'нужен пароль' }) : null, task[t[0]] ? el('span', { className: 'dim', textContent: task[t[0]] }) : null, btn('Запустить', () => runTask(t), true, task[t[0]] === 'Выполняю…')))));
}
const loadProcs = () => load('procs', async () => (await call('procs')).sort((a, b) => b.bytes - a.bytes), true);
const startSpeed = () => { if (sub.speed === 'auto') { load('agents', reloadAgentsData); load('logins', () => call('loginitems')); } if (sub.speed === 'procs') loadProcs(); };
const reloadAgentsData = async () => { const l = await call('agents'); l.forEach(a => a.v = verdict(a)); return l.sort((a, b) => b.v.level - a.v.level || a.label.localeCompare(b.label)); };

// ---------- программы ----------
let appsNode = null, order = 'name';
const SORT = { name: (a, b) => a.name.localeCompare(b.name, 'ru'), size: (a, b) => (b.bytes || 0) - (a.bytes || 0), used: (a, b) => (a.used || 0) - (b.used || 0) };
function viewApps() {
  const bar = subs([['remove', 'Удаление'], ['updates', 'Обновления'], ['orphans', 'Остатки удалённых']]);
  if (sub.apps === 'updates') {
    const w = pending('updates', 'Спрашиваю у разработчиков и App Store новые версии…', startApps); if (w) return view(bar, w);
    const l = lazy.updates.data;
    return view(bar, head(l.length ? plural(l.length, 'обновление', 'обновления', 'обновлений') : 'Всё обновлено', 'Вижу программы из App Store и те, что обновляются через Sparkle. Остальные проверяют себя сами.', btn('Обновления macOS', () => call('goto', { to: 'update' }), true), btn('Проверить снова', () => load('updates', loadUpdates, true), true)),
      scroll(...l.map(u => el('div', { className: 'row' }, el('div', { className: 't' }, el('b', { textContent: u.app.name }), el('div', { className: 'dim', textContent: u.app.version + ' → ' + u.to })), link(u.app.mas ? 'Открыть App Store' : 'Открыть и обновить', () => u.app.mas ? call('goto', { to: 'store' }) : call('launch', { path: u.app.path }))))));
  }
  if (sub.apps === 'orphans') {
    const w = pending('orphans', 'Ищу файлы программ, которых уже нет…', startApps); if (w) return view(bar, w);
    const l = lazy.orphans.data, on = l.filter(i => i.on);
    return view(bar, head(fmt(sum(on)), 'выбрано из ' + fmt(sum(l)) + '. Проверьте имена: некоторые файлы могут быть нужны плагинам и утилитам.', btn('В Корзину', async () => {
      if (!await ask('Убрать остатки?', on.map(i => i.id).join('\n'), 'В Корзину')) return;
      const r = await call('trash', { paths: on.flatMap(i => i.paths) }), bad = r.filter(x => !x.ok).length;
      await load('orphans', async () => orphans(await needApps(), env), true); refresh();
      await tell('Остатки в Корзине', bad ? 'Не удалось переместить: ' + bad + '. macOS защищает эти файлы.' : 'Место освободится, когда вы очистите Корзину.');
    }, false, !on.length)), scroll(...(l.length ? l.map(i => el('label', { className: 'row', title: i.paths.map(short).join('\n') }, check(i.on, v => { i.on = v; draw(); }, i.id), el('div', { className: 't' }, el('b', { textContent: i.id }), el('div', { className: 'dim', textContent: plural(i.paths.length, 'место', 'места', 'мест') })), el('span', { className: 'num dim', textContent: fmt(i.bytes) }))) : [empty('Остатков не нашлось.')])));
  }
  if (!appsNode) {
    const f = el('input', { id: 'find', className: 'field', type: 'text', placeholder: 'Найти программу', oninput: () => apps && drawApps() }); f.setAttribute('aria-label', 'Найти программу');
    const o = el('select', { className: 'field', onchange: () => { order = o.value; drawApps(); } }, ...[['name', 'По имени'], ['size', 'По размеру'], ['used', 'Давно не открывали']].map(([v, t]) => el('option', { value: v, textContent: t })));
    o.style.margin = '0 14px 10px'; o.setAttribute('aria-label', 'Порядок');
    appsNode = el('div', { className: 'split' }, el('div', { id: 'side' }, f, o, el('div', { className: 'scroll', id: 'list' })), el('div', { id: 'detail' }));
  }
  return view(bar, appsNode);
}
async function loadUpdates() {
  await needApps(); const out = [];
  await pool(apps.filter(a => a.feed || a.mas), 6, async app => { const to = newest(app, await call('feed', { path: app.path }), env.os || '0'); if (to) out.push({ app, to }); });
  return out.sort((a, b) => a.app.name.localeCompare(b.app.name, 'ru'));
}
let measured = false;
const startApps = async () => {
  if (sub.apps === 'updates') return load('updates', loadUpdates);
  if (sub.apps === 'orphans') return load('orphans', async () => { const l = await needApps(); await refresh(); return orphans(l, env); });
  if (!apps) $('#list').replaceChildren(empty('Собираю список…'));
  drawDetail(); await needApps(); drawApps();
  if (measured) return; measured = true;
  pool(apps.slice(), 3, async a => {
    a.icon = await call('icon', { path: a.path }); drawRow(a);
    a.bytes = (await call('measure', { paths: [a.path] })).bytes; drawRow(a);
    if (cur && cur.app === a) drawDetail();
  }).then(() => order === 'size' && drawApps());
};
function drawRow(a) {
  if (!a.row) a.row = el('button', { className: 'app', onclick: () => pick(a) });
  a.row.setAttribute('aria-selected', !!cur && cur.app === a);
  a.row.replaceChildren(a.icon ? el('img', { src: a.icon, alt: '' }) : el('span', { className: 'ph' }), el('span', { className: 'cut', textContent: a.name }), el('span', { className: 'num dim', textContent: order === 'used' ? day(a.used) || 'нет данных' : a.bytes ? fmt(a.bytes) : '' }));
}
function drawApps() {
  const box = appsNode && appsNode.querySelector('#list'); if (!box) return;
  const q = low(appsNode.querySelector('#find').value.trim()), l = apps.filter(a => low(a.name).includes(q)).sort(SORT[order]);
  l.forEach(drawRow);
  box.replaceChildren(...(l.length ? l.map(a => a.row) : [empty(q ? 'Ничего не нашлось' : 'Сторонних программ нет')]));
}
async function pick(a) {
  if (cur && cur.busy) return;
  const me = cur = { app: a, items: null, twin: false, busy: '' };
  apps.forEach(drawRow); drawDetail();
  const r = await leftovers(a, apps, env);
  if (cur !== me) return;
  me.items = r.items; me.twin = r.twin; drawDetail();
}
function drawDetail() {
  const box = appsNode && appsNode.querySelector('#detail'); if (!box) return;
  if (!cur) { box.replaceChildren(empty('Выберите программу, и я найду все её файлы: настройки, кэш, данные и автозапуск.')); return; }
  const a = cur.app, items = cur.items || [], on = items.filter(i => i.on);
  const list = scroll(el('div', { className: 'file' }, check(true, () => {}, a.name, true), el('span', { className: 'cut', textContent: a.path, title: a.path }), el('span', { className: 'num dim', textContent: a.bytes ? fmt(a.bytes) : '' })));
  for (const i of items)
    list.append(el('label', { className: 'file', title: i.path }, check(i.on, v => { i.on = v; drawDetail(); }, i.path, cur.busy), el('span', { className: 'cut', textContent: short(i.path) }), i.admin && el('span', { className: 'tag', textContent: 'нужен пароль' }), el('span', { className: 'num dim', textContent: fmt(i.bytes) })));
  const note = !cur.items ? 'Ищу файлы программы…' : cur.twin ? 'Есть вторая копия этой программы, поэтому её настройки и данные не трогаю.'
    : /^com\.adobe\./i.test(a.id) ? 'Программы Adobe лучше сначала удалить через Creative Cloud, а здесь убрать остатки.' : !items.length ? 'Других файлов этой программы не нашлось.' : '';
  if (note) list.append(el('div', { className: 'file dim', textContent: note }));
  const k = btn('Удалить программу', () => kill(false), false, !cur.items || cur.busy); k.id = 'do-kill';
  const r = btn('Сбросить', () => kill(true), true, !on.length || cur.busy); r.id = 'do-reset'; r.title = 'Оставить программу, убрать её настройки и данные';
  box.replaceChildren(
    el('div', { className: 'head' }, ...[a.icon && el('img', { src: a.icon, alt: '' }), el('div', { className: 'grow' }, el('h1', { textContent: a.name }), el('div', { className: 'dim', textContent: [a.version && 'Версия ' + a.version, a.used && 'открывали ' + day(a.used)].filter(Boolean).join(', ') })), link('Показать в Finder', () => call('reveal', { path: a.path }))].filter(Boolean)),
    list, el('div', { className: 'foot' }, el('span', {}, el('b', { className: 'num', textContent: fmt((a.bytes || 0) + sum(on)) }), el('span', { className: 'dim', textContent: cur.busy ? '  ' + cur.busy : '  в Корзину' })), r, k));
}
async function kill(reset) {
  const me = cur, a = me.app, extra = me.items.filter(i => i.on).map(i => i.path);
  if (!await ask(reset ? 'Сбросить «' + a.name + '»?' : 'Удалить «' + a.name + '»?', (reset ? 'Программа останется, но откроется как новая: без настроек, входа и локальных данных. Отмеченные файлы (' + extra.length + ') переместятся в Корзину.'
    : 'Программа и отмеченные файлы (' + extra.length + ') переместятся в Корзину. Пока она не очищена, всё можно вернуть.') + ' Если программа открыта, она закроется.', reset ? 'Сбросить' : 'В Корзину')) return;
  let bad = [], text = '';
  me.busy = 'закрываю программу…'; drawDetail();
  try {
    if (!await call('quit', { path: a.path })) text = '«' + a.name + '» не закрылась. Возможно, она спрашивает про сохранение. Закройте её и попробуйте снова.';
    else {
      me.busy = 'переношу в Корзину…'; drawDetail();
      // Сначала сама программа: если она не удалилась, её данные остаются на месте.
      const r = reset ? { ok: true } : (await call('trash', { paths: [a.path] }))[0];
      if (!r.ok) text = 'macOS не дала удалить программу. Ничего не изменено. Проверьте пароль администратора и доступ к Finder в настройках.';
      else if (extra.length) bad = (await call('trash', { paths: extra })).filter(x => !x.ok).map(x => x.path);
    }
  } finally { me.busy = ''; }
  if (text) { drawDetail(); await tell(reset ? 'Не получилось сбросить' : 'Не получилось удалить', text); return; }
  if (reset) pick(a); else { apps = apps.filter(x => x !== a); cur = null; drawApps(); drawDetail(); if (lazy.updates && lazy.updates.data) lazy.updates.data = lazy.updates.data.filter(u => u.app !== a); }
  delete lazy.agents; delete lazy.safe; delete lazy.orphans; refresh();
  await tell('«' + a.name + (reset ? '» сброшена' : '» удалена'), bad.length ? 'Эти файлы остались, macOS их защищает:\n' + bad.join('\n') : reset ? 'Старые настройки в Корзине.' : 'Программа и её файлы в Корзине. Место освободится, когда вы её очистите.');
}

// ---------- файлы ----------
let root = '', volumes = [], onlyOld = false;
const YEAR = 365 * 86400;
const LOADERS = {
  big: async () => (await call('files', { roots: [root], min: 50e6 })).sort((a, b) => b.bytes - a.bytes),
  dups: async () => { const g = {}; for (const f of await call('dups', { roots: [root], min: 100e3 })) (g[f.group] = g[f.group] || []).push(f); return Object.values(g).sort((a, b) => b[0].bytes * (b.length - 1) - a[0].bytes * (a.length - 1)); },
  similar: async () => similar(await call('images', { roots: [root] })),
  down: async () => {
    const d = env.home + '/Downloads', l = ((await call('list', { path: d })) || []).filter(e => e.name[0] !== '.').map(e => ({ path: d + '/' + e.name, mtime: e.mtime, on: false }));
    await pool(l, 6, async f => { f.bytes = (await call('measure', { paths: [f.path] })).bytes; });
    (await call('sources', { paths: l.map(f => f.path) })).forEach((s, i) => l[i].from = s);
    return l.sort((a, b) => b.bytes - a.bytes);
  },
};
const WAIT = { big: 'Ищу файлы больше 50 МБ…', dups: 'Сравниваю файлы побайтно. На большом диске это займёт несколько минут…', similar: 'Сравниваю фотографии…', down: 'Смотрю Загрузки…' };
const startFiles = async () => {
  if (!env) await refresh();
  if (!root) root = env.home;
  const V = (env.sysroot || '') + '/Volumes'; volumes = ((await call('list', { path: V })) || []).filter(v => v.type === 1 && v.name[0] !== '.').map(v => V + '/' + v.name);
  load(sub.files, LOADERS[sub.files]);
};
const fileRow = (f, note) => el('label', { className: 'file', title: f.path }, check(!!f.on, v => { f.on = v; draw(); }, base(f.path)), el('span', { className: 'cut' }, base(f.path) + '  ', el('span', { className: 'dim', textContent: short(dirOf(f.path)) })), el('span', { className: 'dim num', textContent: note }), el('span', { className: 'num', textContent: fmt(f.bytes) }), link('Показать', e => { e.preventDefault(); call('reveal', { path: f.path }); }));
const thumbs = {};
function viewFiles() {
  const k = sub.files, bar = subs([['big', 'Большие и старые'], ['dups', 'Дубли'], ['similar', 'Похожие фото'], ['down', 'Загрузки']]);
  const pickRoot = k !== 'down' && env && el('select', { className: 'field', onchange: e => { root = e.target.value; for (const x of ['big', 'dups', 'similar']) if (lazy[x] && !lazy[x].busy) delete lazy[x]; startFiles(); } },
    ...[...new Set([env.home, ...['Desktop', 'Documents', 'Downloads', 'Movies', 'Pictures'].map(d => env.home + '/' + d), ...volumes])].map(p => el('option', { value: p, selected: p === root, textContent: p === env.home ? 'Вся домашняя папка' : ({ Desktop: 'Рабочий стол', Documents: 'Документы', Downloads: 'Загрузки', Movies: 'Фильмы', Pictures: 'Изображения' })[base(p)] || base(p) })));
  if (pickRoot) pickRoot.setAttribute('aria-label', 'Где искать');
  const w = pending(k, WAIT[k], startFiles); if (w) return view(bar, w);
  let groups = lazy[k].data, flat_ = groups.flat(), list, extra = null;
  const now = Date.now() / 1000, on = flat_.filter(f => f.on);
  if (k === 'big') {
    const l = onlyOld ? flat_.filter(f => now - f.used > YEAR) : flat_;
    extra = btn(onlyOld ? 'Показать все' : 'Только старше года', () => { onlyOld = !onlyOld; draw(); }, true);
    list = l.length ? scroll(...l.slice(0, 400).map(f => fileRow(f, 'открывали ' + day(f.used)))) : empty(onlyOld ? 'Файлов, которые не открывали больше года, нет.' : 'Файлов больше 50 МБ нет.');
  } else if (k === 'down') {
    extra = btn('Отметить установщики', () => { flat_.forEach(f => { if (/\.(dmg|pkg|iso|xip)$/i.test(f.path)) f.on = true; }); draw(); }, true);
    list = flat_.length ? scroll(...flat_.slice(0, 400).map(f => fileRow(f, [f.from, day(f.mtime)].filter(Boolean).join(', ')))) : empty('Загрузки пустые.');
  } else {
    // Первый файл группы остаётся: у дублей самый старый, у похожих фото самый большой
    extra = btn('Отметить лишние', () => { groups.forEach(g => g.forEach((f, i) => f.on = i > 0)); draw(); }, true, !groups.length);
    list = !groups.length ? empty(k === 'dups' ? 'Одинаковых файлов нет.' : 'Похожих фотографий нет.') : k === 'dups' ? scroll(...groups.slice(0, 150).map(g => el('div', { className: 'group' }, ...g.map(f => fileRow(f, day(f.mtime))))))
      : scroll(...groups.slice(0, 60).map(g => el('div', { className: 'group' }, el('div', { className: 'photos' }, ...g.slice(0, 12).map(f => {
        const pic = el('div', { className: 'pic' }), set = s => { if (s) pic.style.backgroundImage = `url("${s}")`; };
        if (thumbs[f.path] !== undefined) set(thumbs[f.path]); else call('preview', { path: f.path }).then(s => { thumbs[f.path] = s; set(s); });
        return el('div', { className: 'photo', title: f.path, ondblclick: () => call('reveal', { path: f.path }) }, pic, el('label', {}, check(!!f.on, v => { f.on = v; draw(); }, base(f.path)), el('span', { className: 'cut', textContent: base(f.path) })), el('div', { className: 'dim num', textContent: fmt(f.bytes) }));
      })))));
  }
  const act = btn('В Корзину', async () => {
    const whole = k === 'dups' || k === 'similar' ? groups.filter(g => g.every(f => f.on)).length : 0;
    const ok = await toTrash(on, whole ? ' Внимание: в ' + plural(whole, 'группе', 'группах', 'группах') + ' отмечены все копии, ни одной не останется.' : '');
    if (!ok) return;
    lazy[k].data = groups[0] && Array.isArray(groups[0]) ? groups.map(g => g.filter(f => !ok.has(f.path))).filter(g => g.length > 1) : groups.filter(f => !ok.has(f.path)); draw();
  }, false, !on.length); act.id = 'do-trash';
  const waste = k === 'dups' || k === 'similar' ? sum(groups.flatMap(g => g.slice(1))) : sum(flat_);
  return view(bar, head(fmt(sum(on)), 'выбрано из ' + fmt(waste), pickRoot, extra, act), list);
}

const VIEWS = { home: viewHome, clean: viewClean, safe: viewSafe, speed: viewSpeed, apps: viewApps, files: viewFiles, map: () => viewMap() };
const START = { home: startHome, clean: () => { if (!cats && !busy) doScan(); }, safe: startSafe, speed: startSpeed, apps: startApps, files: startFiles, map: () => startMap() };
for (const [id, name] of TABS) { const b = el('button', { id: 't-' + id, textContent: name, onclick: () => go(id) }); b.setAttribute('role', 'tab'); $('nav').append(b); }
$('nav').append(el('div', { id: 'disk' }));
