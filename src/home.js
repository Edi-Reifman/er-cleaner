'use strict';
// Экран «Домашняя папка»: три вида одних и тех же данных. Отметки, выбранная папка и нижняя панель общие.
const GROUPS = {
  clean: { name: 'Можно очистить', color: '#F07A54', ink: '#1B1210', note: 'Создастся или скачается заново.' },
  need: { name: 'Нужно программам', color: '#7FA3BE', ink: '#12181C', note: 'Удаляйте, только если программа больше не нужна.' },
  yours: { name: 'Ваши файлы', color: '#5A5B62', ink: '#FFFFFF', note: 'Откройте папку, чтобы выбрать лишнее внутри.' },
};
const REST = { color: '#3D3E44', ink: '#F3F3F4' };
const SAFE_ = 'Ваши файлы. Целиком не удаляется.';
// папка: [название, пояснение, короткое название, группа]
const KNOWN = {
  'Downloads': ['Загрузки', 'Откройте и удалите старые установщики, архивы и видео.'], 'Documents': ['Документы', SAFE_], 'Pictures': ['Изображения', SAFE_], 'Music': ['Музыка', SAFE_], 'Movies': ['Фильмы', SAFE_],
  'Creative Cloud Files': ['Creative Cloud Files', 'Связаны с облаком Adobe: удалите здесь, пропадут и там.', 'Adobe'], 'Library': ['Library', 'Данные и настройки программ. Целиком не удаляется.'],
  '.cache': ['Кэш программ', 'Программы создадут его заново.', 'Кэш', 'clean'], '.npm': ['Кэш пакетов npm', 'Скачается заново при следующей установке.', 'npm', 'clean'], '.Trash': ['Корзина', 'Файлы удалятся навсегда.', '', 'clean'],
  '.codex': ['Codex', 'История и настройки Codex. Удаляйте, если больше им не пользуетесь.'], '.android': ['Android', 'Эмуляторы и ключи для сборки приложений.'], '.rustup': ['Rust, компилятор', 'Нужен, если вы собираете программы на Rust.', 'Rust'],
  '.cargo': ['Rust, библиотеки', 'Нужны, если вы собираете программы на Rust.', 'Cargo'], '.vscode': ['VS Code, расширения', 'Нужны, если вы пользуетесь VS Code.', 'VS Code'], '.local': ['Данные программ', 'Лучше не трогать.', 'Данные'],
};
const LOCKED = { '.ssh': 'Ключи доступа к серверам. Удалять нельзя.', '.gnupg': 'Ключи шифрования. Удалять нельзя.', '.config': 'Настройки многих программ. Откройте и выберите нужную.' };
const OWNER = { '.codex': ['com.openai.codex'], '.android': ['com.google.android.studio'], '.vscode': ['com.microsoft.VSCode'], '.ollama': ['com.electron.ollama', 'ai.ollama.app'] };
const SMALL = 500e6;
let homeMode = '', place = '', rootsList = [], tree = {}, sel = new Map(), focus = '', prechecked = false, cleaning = '', showSmall = false;

const isHome = () => place === env.home;
const inTrash = p => p === env.home + '/.Trash' || p.startsWith(env.home + '/.Trash/');
const isCloud = p => rootsList.some(r => r.cloud && (p === r.path || p.startsWith(r.path + '/')));
const pkg = n => /\.(app|photoslibrary|fcpbundle|imovielibrary|tvlibrary|musiclibrary|logicx|band|bundle|framework)$/i.test(n);

// Группа, название и пояснение папки
function describe(i) {
  const H = env.home + '/', rel = i.path.startsWith(H) ? i.path.slice(H.length) : '', first = rel.split('/')[0], top = rel && !rel.includes('/');
  if (top) {
    const k = KNOWN[i.name], hidden = i.name[0] === '.';
    i.group = k && k[3] || (hidden ? 'need' : 'yours');
    i.title = k ? k[0] : hidden ? 'Неизвестная папка' : i.name;
    i.full = k || !hidden ? i.title : 'Неизвестная папка ' + i.name;
    i.note = LOCKED[i.name] || (k ? k[1] : hidden ? 'Проверьте перед удалением' : i.dir ? SAFE_ : 'Ваш файл.');
    i.short = k ? k[2] || '' : hidden ? i.name : '';
    i.box = i.name === '.Trash' ? !shut(env, 'trash') : i.group !== 'yours' && i.name !== '.local' && i.can;
  } else {
    const k = KNOWN[first];
    i.group = /^Library\/(Caches|Logs)(\/|$)/.test(rel) || (k && k[3]) ? 'clean' : /^(\.|Library\/)/.test(rel) || (!rel && i.name[0] === '.') ? 'need' : 'yours';
    i.title = i.full = i.name; i.short = '';
    i.box = i.can || inTrash(i.path);
    i.note = inTrash(i.path) ? 'Удалится навсегда.' : i.group === 'clean' ? 'Кэш или логи, программы создадут их заново.' : i.group === 'need' ? 'Данные программы. Проверьте перед удалением.' : isCloud(i.path) ? 'Лежит в облаке: удалите здесь, пропадёт и там.' : i.dir ? 'Ваша папка.' : 'Ваш файл.';
  }
  i.open = i.dir && !pkg(i.name);
  return i;
}

// ---------- отметки: отмеченная папка включает всё внутри ----------
const parents = p => { const out = []; while ((p = dirOf(p)).length > 1) out.push(p); return out; };
const isOn = p => sel.has(p) || parents(p).some(x => sel.has(x));
const isPart = p => !isOn(p) && [...sel.keys()].some(x => x.startsWith(p + '/'));
const chosenHome = () => [...sel.values()];
function setMark(i, on) {
  if (cleaning || !i.box) return;
  if (on) { for (const p of [...sel.keys()]) if (p.startsWith(i.path + '/')) sel.delete(p); if (!isOn(i.path)) sel.set(i.path, i); }
  else {
    sel.delete(i.path);
    // Сняли часть отмеченной папки: вместо папки отмечаем её остальное содержимое
    for (let up = parents(i.path).find(x => sel.has(x)); up; ) {
      sel.delete(up);
      const down = parents(i.path).filter(x => x === up || x.startsWith(up + '/')).reverse();
      for (const d of down) for (const c of (tree[d] || { items: [] }).items) if (c.path !== i.path && !i.path.startsWith(c.path + '/') && c.box) sel.set(c.path, c);
      up = parents(i.path).find(x => sel.has(x));
    }
  }
  focus = i.path; draw('map');
}
const box = i => { const c = check(isOn(i.path), v => setMark(i, v), 'Отметить: ' + i.full, !!cleaning); c.indeterminate = isPart(i.path); return c; };

// ---------- данные ----------
async function startMap() {
  if (!env) await refresh();
  if (!homeMode) homeMode = await call('view');
  const S = env.sysroot || '', ls = async d => (await call('list', { path: d })) || [], CS = env.home + '/Library/CloudStorage', IC = env.home + '/Library/Mobile Documents/com~apple~CloudDocs';
  rootsList = [{ name: 'Домашняя папка', path: env.home }, { name: 'Весь диск', path: S || '/' }, ...((await ls(IC)).length ? [{ name: 'iCloud Drive', path: IC, cloud: true }] : []),
    ...(await ls(CS)).filter(e => e.type === 1).map(e => ({ name: e.name.replace(/^GoogleDrive-.*/, 'Google Диск').replace(/^OneDrive.*/, 'OneDrive'), path: CS + '/' + e.name, cloud: true })),
    ...(await ls(S + '/Volumes')).filter(e => e.type === 1).map(e => ({ name: e.name, path: S + '/Volumes/' + e.name }))];
  if (place) draw('map'); else enter(env.home);
}
async function enter(p, force) {
  if (cleaning && !force) return;
  place = p; showSmall = false;
  if (tree[p] && !force) { settle(tree[p]); draw('map'); return; }
  const m = tree[p] = { items: [], busy: true }; focus = ''; draw('map');
  const pre = p === '/' ? '' : p, cloud = isCloud(p), l = ((await call('list', { path: p })) || []).filter(e => e.type < 2);
  const can = await call('can', { paths: l.map(e => pre + '/' + e.name) }), top = p === env.home, misc = { n: 0, bytes: 0 };
  let last = 0;
  await pool(l.map((e, i) => ({ e, can: can[i] })), 6, async ({ e, can }) => {
    const path = pre + '/' + e.name, r = await call('measure', { paths: [path] }), bytes = cloud ? r.logical : r.bytes;
    if (bytes > 0) {
      if (top && e.type === 0 && e.name[0] === '.') { misc.n++; misc.bytes += bytes; }
      else m.items.push(describe({ name: e.name, path, dir: e.type === 1, bytes, can }));
    }
    if (Date.now() - last > 500 && place === p && tree[p] === m) { last = Date.now(); m.items.sort((a, b) => b.bytes - a.bytes); draw('map'); }
  });
  if (tree[p] !== m) return;
  if (misc.n) m.items.push({ name: '', path: p + '/.files', dir: false, bytes: misc.bytes, group: 'need', title: 'Служебные файлы', full: 'Служебные файлы', note: 'Настройки терминала и системы. Лучше не трогать.', short: '', box: false, open: false, own: true });
  m.items.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path)); m.busy = false;
  if (top && !prechecked) { prechecked = true; for (const i of m.items) if (i.box && ['.cache', '.npm', '.Trash'].includes(i.name)) sel.set(i.path, i); }
  // Размеры отмеченного обновляем вместе с пересчётом
  for (const i of m.items) if (sel.has(i.path)) sel.set(i.path, i);
  if (place === p) { settle(m); draw('map'); }
}
const settle = m => { if (!m.items.some(i => i.path === focus)) focus = m.items.length ? m.items[0].path : ''; };
// Крупные папки отдельно, мелкие одной строкой «Ещё N»
function split(items) {
  const lim = isHome() ? SMALL : Math.min(SMALL, sum(items) * 0.012), big = items.filter(i => i.bytes >= lim), few = items.filter(i => i.bytes < lim);
  if (few.length < 2) return { big: items, rest: null };
  const n = few.length, dirs = few.every(i => i.dir || i.own);
  return { big, rest: { rest: true, path: '+', few, bytes: sum(few), title: 'Ещё ' + (dirs ? plural(n, 'папка', 'папки', 'папок') : n), full: 'Ещё ' + (dirs ? plural(n, 'папка', 'папки', 'папок') : n), short: 'Ещё ' + n, note: isHome() ? 'Каждая меньше 500 МБ.' : 'Мелочь, каждая занимает мало места.', box: false } };
}
const paint = i => i.rest ? REST : GROUPS[i.group];
const square = c => { const s = el('i', { className: 'sq' }); s.style.background = c; return s; };
const openBtn = i => el('button', { className: 'go', textContent: '›', title: 'Открыть папку', ariaLabel: 'Открыть: ' + i.full, onclick: e => { e.preventDefault(); e.stopPropagation(); enter(i.path); } });
const act = i => i.open ? enter(i.path) : call('reveal', { path: i.own ? env.home : i.path });

// ---------- вид 1: по смыслу ----------
function groupLine(i) {
  const name = el('span', { className: 'nm', textContent: i.title }, isHome() && i.group !== 'yours' && i.name && el('small', { textContent: i.name })), size = el('span', { className: 'num', textContent: fmt(i.bytes) });
  let r;
  if (i.box) r = el('label', { className: 'line', title: i.note }, box(i), name, size, i.open && openBtn(i));
  else r = el('button', { className: 'line', title: i.note, onclick: () => act(i) }, name, size, i.open && el('span', { className: 'go', textContent: '›', ariaHidden: 'true' }));
  // Свои файлы внутри папки: строка папки открывает её, галочка отмечает
  if (i.box && i.open && i.group === 'yours') name.onclick = e => { e.preventDefault(); enter(i.path); };
  if (i.path === focus) r.setAttribute('aria-current', 'true');
  return r;
}
function viewGroups(m) {
  const by = Object.keys(GROUPS).map(k => ({ k, ...GROUPS[k], items: m.items.filter(i => i.group === k) })).filter(g => isHome() || g.items.length);
  const bar = el('div', { className: 'stack', ariaHidden: 'true' }, ...by.filter(g => g.items.length).map(g => { const i = el('i'); i.style.cssText = `background:${g.color};flex:${sum(g.items)} 1 0`; return i; }));
  const cols = el('div', { className: 'cols' }, ...by.map(g => el('section', { className: 'col' }, el('h2', {}, square(g.color), g.name), el('div', { className: 'sum', textContent: fmt(sum(g.items)) }), el('p', { textContent: !isHome() && g.k === 'yours' ? 'Отмеченное уйдёт в Корзину.' : g.note }),
    ...g.items.slice(0, 300).map(groupLine), g.items.length > 300 && el('div', { className: 'line' }, 'И ещё ' + (g.items.length - 300) + ' мелких'),
    isHome() && g.k === 'clean' && shut(env, 'trash') && el('div', { className: 'line' }, el('span', { className: 'nm' }, 'Корзина', el('small', { textContent: 'Нужен полный доступ к диску' })), el('button', { className: 'link', textContent: 'Дать', onclick: () => call('access') })))));
  cols.style.gridTemplateColumns = `repeat(${by.length},minmax(0,1fr))`;
  return el('div', { className: 'body scroll' }, bar, cols);
}

// ---------- вид 2: кольцо ----------
const RING_ORDER = ['yours', 'need', 'clean'];
function sectors(list) {
  const total = sum(list), gap = list.length > 1 ? 1 : 0, room = 360 - gap * list.length, least = 0.6;
  // Очень тонкие секторы делаем заметными за счёт крупных
  const thin = list.filter(i => i.bytes / total * room < least), free = room - thin.length * least, wide = total - sum(thin);
  let a = gap / 2;
  return list.map(i => { const w = thin.includes(i) ? least : i.bytes / wide * free, s = { i, a0: a, a1: a + w }; a += w + gap; return s; });
}
function arc(c, R, r, a0, a1) {
  if (a1 - a0 > 359.9) return `M${c - R} ${c}a${R} ${R} 0 1 1 ${2 * R} 0a${R} ${R} 0 1 1 ${-2 * R} 0zM${c - r} ${c}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  const p = (q, a) => { const t = (a - 90) * Math.PI / 180; return (c + q * Math.cos(t)).toFixed(2) + ' ' + (c + q * Math.sin(t)).toFixed(2); }, big = a1 - a0 > 180 ? 1 : 0;
  return `M${p(R, a0)}A${R} ${R} 0 ${big} 1 ${p(R, a1)}L${p(r, a1)}A${r} ${r} 0 ${big} 0 ${p(r, a0)}z`;
}
function current(all) { return all.find(i => i.path === focus) || all.find(i => i.rest && i.few.some(f => f.path === focus)) || all[0]; }
const choose = i => { focus = i.path; if (i.rest) showSmall = !showSmall; draw('map'); };
function viewRing(m) {
  const { big, rest } = split(m.items), all = [...big, rest].filter(Boolean), cur = current(all);
  const list = [...RING_ORDER.flatMap(g => big.filter(i => i.group === g)), rest].filter(Boolean), NS = 'http://www.w3.org/2000/svg';
  const D = Math.max(300, Math.min(innerHeight - (isHome() ? 250 : 290), ((innerWidth - 184 - 80 - 36) * 0.53), 560)), c = D / 2, R = c / 1.05, r = R * 0.64;
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('width', D); svg.setAttribute('height', D);
  for (const s of sectors(list)) {
    const p = document.createElementNS(NS, 'path'), on = s.i === cur;
    p.setAttribute('d', arc(c, on ? c : R, r, s.a0, s.a1)); p.setAttribute('fill', paint(s.i).color); p.setAttribute('opacity', on ? 1 : 0.78); p.setAttribute('data-path', s.i.path);
    if (on) p.style.filter = 'brightness(1.12)';
    const t = document.createElementNS(NS, 'title'); t.textContent = s.i.full + ', ' + fmt(s.i.bytes); p.append(t);
    p.onclick = () => choose(s.i); p.ondblclick = () => s.i.open && enter(s.i.path); svg.append(p);
  }
  const mid = el('div', { className: 'mid' }, el('b', { textContent: cur.full }), el('strong', { textContent: fmt(cur.bytes) }), el('span', { textContent: cur.note })), w = r * 1.62;
  mid.children[1].style.fontSize = Math.min(58, 58 * (r * 1.72) / wide(fmt(cur.bytes), 58, 700)) + 'px';
  Object.assign(mid.style, { left: c - w / 2 + 'px', width: w + 'px', top: c - r + 'px', height: 2 * r + 'px' });
  const row = i => {
    const e = el('div', { className: 'line' }, i.box ? box(i) : (() => { const s = el('span'); s.style.width = '18px'; return s; })(), square(paint(i).color), el('button', { className: 'nm', textContent: i.full, onclick: () => choose(i), ondblclick: () => i.open && enter(i.path) }), el('span', { className: 'num', textContent: fmt(i.bytes) }), i.open ? openBtn(i) : null);
    if (i === cur || i.path === focus) e.setAttribute('aria-current', 'true');
    return e;
  };
  const rows = [...big, ...(rest ? [rest] : [])].sort((a, b) => b.bytes - a.bytes).flatMap(i => i.rest && (showSmall || i.few.some(f => f.path === focus)) ? [row(i), ...i.few.slice(0, 200).map(row)] : [row(i)]);
  return el('div', { className: 'ring' }, el('div', { className: 'pie' }, el('div', { className: 'disc' }, svg, mid), cur.open && el('button', { className: 'link', textContent: 'Открыть папку', onclick: () => enter(cur.path) })), el('div', { className: 'side scroll' }, ...rows));
}

// ---------- вид 3: пузыри ----------
// Укладка от большого к малому: каждый круг касается двух уже стоящих и ближе всех к центру. Без случайности.
function packAt(rs, W, H) {
  const out = [];
  rs.forEach((r, n) => {
    if (!n) { out.push({ x: 0, y: 0, r }); return; }
    if (n === 1) { out.push(W >= H ? { x: out[0].r + r, y: 0, r } : { x: 0, y: out[0].r + r, r }); return; }
    let best = null, cost = Infinity;
    const mx = out.reduce((s, c) => s + c.x * c.r * c.r, 0) / out.reduce((s, c) => s + c.r * c.r, 0), my = out.reduce((s, c) => s + c.y * c.r * c.r, 0) / out.reduce((s, c) => s + c.r * c.r, 0);
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      const a = out[i], b = out[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), p = a.r + r, q = b.r + r;
      if (d > p + q || !d) continue;
      const t = (p * p - q * q + d * d) / (2 * d), h = Math.sqrt(Math.max(0, p * p - t * t));
      for (const s of [1, -1]) {
        const x = a.x + (t * dx - s * h * dy) / d, y = a.y + (t * dy + s * h * dx) / d, k = Math.max((Math.abs(x - mx) + r) / W, (Math.abs(y - my) + r) / H) + Math.hypot((x - mx) / W, (y - my) / H) * 0.3;
        if (k < cost - 1e-9 && out.every(c => Math.hypot(c.x - x, c.y - y) >= c.r + r - 1e-6)) { cost = k; best = { x, y, r }; }
      }
    }
    out.push(best || { x: Math.max(...out.map(c => c.x + c.r)) + r, y: 0, r });
  });
  return out;
}
function pack(sizes, W, H, gap = 8.5) {
  let lo = 0, hi = Math.min(W, H) / 2 / Math.sqrt(sizes[0]), best = null;
  const size = l => { const x0 = Math.min(...l.map(c => c.x - c.r)), x1 = Math.max(...l.map(c => c.x + c.r)), y0 = Math.min(...l.map(c => c.y - c.r)), y1 = Math.max(...l.map(c => c.y + c.r)); return { x0, y0, w: x1 - x0, h: y1 - y0 }; };
  for (let k = 0; k < 16; k++) {
    const s = (lo + hi) / 2, l = packAt(sizes.map(b => Math.sqrt(b) * s + gap / 2), W, H), z = size(l);
    if (z.w <= W && z.h <= H) { lo = s; best = l.map(c => ({ x: c.x - z.x0 + (W - z.w) / 2, y: c.y - z.y0 + (H - z.h) / 2, r: c.r - gap / 2 })); } else hi = s;
  }
  return best || [];
}
const ruler = document.createElement('canvas').getContext('2d');
const wide = (t, px, w = 600) => { ruler.font = `${w} ${px}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Inter, sans-serif`; return ruler.measureText(t).width * 1.04; };
// Подбираем подпись, которая помещается целиком: полное название, оно же в две строки, короткое, только размер
function label(i, r) {
  const size = fmt(i.bytes), fits = (lines, px) => { const h = px * 1.2 * lines.length + 16; return Math.max(...lines.map((t, n) => Math.hypot(wide(t, px), 2 * Math.abs(h / 2 - n * px * 1.2))), Math.hypot(wide(size, 13, 400), h)) <= 2 * r - 8; };
  const two = t => { const w = t.split(' '); if (w.length < 2) return null; let best = null; for (let k = 1; k < w.length; k++) { const p = [w.slice(0, k).join(' '), w.slice(k).join(' ')], m = Math.max(...p.map(x => x.length)); if (!best || m < best.m) best = { p, m }; } return best.p; };
  for (const lines of [[i.full], two(i.full), i.short && [i.short]]) if (lines) for (const px of [r > 90 ? 19 : 15, 15, 13]) if (fits(lines, px)) return { lines, px, size };
  for (const t of [i.full, i.short]) if (t && Math.hypot(wide(t, 13), 16) <= 2 * r - 5) return { lines: [t], px: 13, size: '' };
  return wide(size, 13, 400) <= 2 * r - 8 && r > 14 ? { lines: [], px: 13, size } : null;
}
function viewBubbles(m) {
  const { big, rest } = split(m.items), all = [...big, rest].filter(Boolean).sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1)), cur = current(all), area = el('div', { className: 'bubbles' });
  const fill = () => {
    const W = area.clientWidth, H = area.clientHeight; if (W < 50 || H < 50) return;
    pack(all.map(i => i.bytes), W - 12, H - 12).forEach((c, n) => {
      const i = all[n], g = paint(i), t = label(i, c.r), b = el('button', { className: 'bub', title: i.full + ', ' + fmt(i.bytes), ariaLabel: i.full + ', ' + fmt(i.bytes) }, ...(t ? [...t.lines.map(x => { const s = el('b', { textContent: x }); s.style.fontSize = t.px + 'px'; return s; }), t.size && el('small', { textContent: t.size })].filter(Boolean) : []));
      Object.assign(b.style, { left: c.x + 6 - c.r + 'px', top: c.y + 6 - c.r + 'px', width: 2 * c.r + 'px', height: 2 * c.r + 'px', background: g.color, color: g.ink });
      b.setAttribute('aria-pressed', i === cur); b.onclick = () => { focus = i.path; draw('map'); }; b.ondblclick = () => i.open && enter(i.path); area.append(b);
      if (i.rest ? i.few.some(f => isOn(f.path)) : isOn(i.path)) {
        const k = el('span', { className: 'tick' }), d = c.r * Math.SQRT1_2; k.innerHTML = '<svg width="20" height="20"><path d="M5.5 10.5l3 3 6-7" fill="none" stroke="#1B1210" stroke-width="2.2"/></svg>';
        Object.assign(k.style, { left: c.x + 6 + d - 10 + 'px', top: c.y + 6 - d - 10 + 'px' }); area.append(k);
      }
    });
  };
  requestAnimationFrame(fill);
  const on = !cur.rest && isOn(cur.path);
  return [area, el('div', { className: 'info' }, el('div', {}, el('b', { textContent: cur.full + '  ' }), el('span', { className: 'num', textContent: fmt(cur.bytes) }), el('p', { textContent: cur.note })),
    cur.box && btn(on ? 'Снять отметку' : 'Отметить', () => setMark(cur, !on), true, cleaning), cur.open && btn('Открыть папку', () => enter(cur.path), true), cur.rest && btn('Показать списком', () => setMode('groups'), true))];
}

// ---------- общий экран ----------
const MODES = [['groups', 'По смыслу'], ['ring', 'Кольцо'], ['bubbles', 'Пузыри']];
function setMode(v) { homeMode = v; call('view', { set: v }); draw('map'); }
const rootOf = p => rootsList.filter(r => p === r.path || p.startsWith(r.path === '/' ? '/' : r.path + '/')).sort((a, b) => b.path.length - a.path.length)[0] || rootsList[0];
function viewMap() {
  const m = tree[place]; if (!m) return el('div', { className: 'hf' }, empty('Открываю…'));
  const root = rootOf(place), pickRoot = el('select', { onchange: e => enter(e.target.value) }, ...rootsList.map(r => el('option', { value: r.path, textContent: r.name, selected: r === root })));
  pickRoot.setAttribute('aria-label', 'Что показать');
  // Ширина заголовка по тексту, чтобы стрелка стояла рядом
  pickRoot.style.width = wide(root.name, 28, 700) / 1.04 + 28 + 'px';
  const seg = el('div', { className: 'seg' }, ...MODES.map(([id, t]) => { const b = el('button', { textContent: t, onclick: () => setMode(id) }); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', id === homeMode); return b; }));
  seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Вид');
  let path = null;
  if (place !== root.path) {
    let p = root.path === '/' ? '' : root.path; const parts = place.slice(root.path.length).split('/').filter(Boolean);
    path = el('div', { className: 'path' }, el('button', { className: 'back', textContent: '‹ Назад', onclick: () => { const from = place, up = dirOf(place) || '/'; enter(up).then(() => { if (place === up && tree[up].items.some(i => i.path === from)) { focus = from; draw('map'); } }); } }), el('button', { textContent: root.name, onclick: () => enter(root.path) }),
      ...parts.flatMap((x, n) => { p += '/' + x; const to = p, t = n === 0 && root.path === env.home && KNOWN[x] ? KNOWN[x][0] : x; return ['›', n === parts.length - 1 ? el('span', { textContent: t }) : el('button', { textContent: t, onclick: () => enter(to) })]; }));
  }
  const body = !m.items.length ? empty(m.busy ? 'Считаю размеры…' : 'Здесь пусто или нет доступа.') : homeMode === 'ring' ? viewRing(m) : homeMode === 'bubbles' ? viewBubbles(m) : viewGroups(m);
  const l = chosenHome(), n = sum(l), cloudSel = l.length && l.every(i => rootOf(i.path).name === 'iCloud Drive');
  const b = btn('Очистить выбранное', cleanHome, false, !l.length || cleaning || m.busy); b.id = 'home-clean';
  return el('div', { className: 'hf' }, el('div', { className: 'top' }, el('div', { className: 'where' }, pickRoot), m.busy && el('span', { className: 'dim', textContent: 'Считаю размеры…' }), seg), path, ...[body].flat().filter(Boolean),
    el('div', { className: 'bottom' }, el('span', { textContent: cleaning || 'Выбрано: ' + (l.length ? fmt(n) : 'ничего') }), cloudSel && btn('Убрать с Mac, оставить в iCloud', () => evict(l), true), b));
}
async function evict(l) {
  const r = await call('evict', { paths: l.map(i => i.path) }), ok = r.every(Boolean); refresh();
  tell(ok ? 'Готово' : 'Получилось не со всеми', ok ? 'Файлы остались в iCloud и скачаются при открытии.' : 'Часть файлов ещё не загружена в iCloud или занята.');
}

// ---------- удаление ----------
function owners(list) {
  const out = new Map();
  for (const i of list) {
    if (inTrash(i.path)) continue;
    const rel = i.path.startsWith(env.home + '/') ? i.path.slice(env.home.length + 1).split('/') : [], ids = OWNER[rel[0]] || [];
    for (const r of env.running) {
      if (!r.path || r.path.startsWith('/System/') || low(r.id) === low(env.self)) continue;
      if (ids.some(x => low(x) === low(r.id)) || (rel[0] === 'Library' && rel[2] && isRunning(rel[2], [r])) || i.path === r.path) out.set(r.path, r);
    }
  }
  return [...out.values()];
}
async function cleanHome() {
  if (cleaning) return;
  const list = chosenHome().sort((a, b) => b.bytes - a.bytes), total = sum(list), forever = list.filter(i => inTrash(i.path)), move = list.filter(i => !inTrash(i.path));
  const cloud = move.some(i => isCloud(i.path)) ? '\n\nФайлы из облачной папки пропадут и в облаке.' : '';
  const names = list.slice(0, 60).map(i => i.full + (i.title === i.name || i.title === 'Неизвестная папка' ? '' : ' (' + i.name + ')') + ': ' + fmt(i.bytes)).join('\n') + (list.length > 60 ? '\nи ещё ' + (list.length - 60) : '');
  if (!await ask('Очистить ' + fmt(total) + '?', names + (move.length ? '\n\n' + (forever.length ? 'Всё, кроме содержимого Корзины, переместится' : 'Всё переместится') + ' в Корзину. Место освободится, когда вы её очистите.' : '') + cloud, 'Очистить')) return;
  if (forever.length && !await ask('Удалить файлы из Корзины навсегда?', 'Сейчас в ней отмечено ' + fmt(sum(forever)) + '. Вернуть их будет нельзя. Корзина очистится первой, остальное попадёт уже в пустую.', 'Удалить навсегда')) return;
  await refresh();
  const run = owners(move);
  if (run.length) {
    const who = run.map(r => '«' + r.name + '»').join(', ');
    if (!await ask('Сначала закройте программы', 'Сейчас открыты: ' + who + '. Их файлы отмечены к удалению. Программы спросят про несохранённое.', 'Закрыть и продолжить')) return;
    for (const r of run) if (!await call('quit', { path: r.path })) { await tell('«' + r.name + '» не закрылась', 'Возможно, она ждёт ответа про сохранение. Ничего не удалено.'); return; }
  }
  let freed = 0, moved = 0; const bad = [];
  try {
    if (forever.length) {                               // Корзина строго первой
      cleaning = 'Очищаю Корзину…'; draw('map');
      const T = env.home + '/.Trash', paths = forever.some(i => i.path === T) ? ((await call('list', { path: T })) || []).map(e => T + '/' + e.name) : forever.map(i => i.path);
      for (const r of await call('remove', { paths })) { freed += r.freed; if (r.code) bad.push(r.path); }
    }
    if (move.length) {
      cleaning = 'Перемещаю в Корзину…'; draw('map');
      const size = new Map(move.map(i => [i.path, i.bytes]));
      for (const r of await call('trash', { paths: move.map(i => i.path), mode: 'map' })) if (r.ok) moved += size.get(r.path); else bad.push(r.path);
    }
    await record(freed);
  } finally { cleaning = ''; }
  if (move.some(i => place === i.path || place.startsWith(i.path + '/'))) place = env.home;
  sel.clear(); tree = {}; await refresh(); const wait = enter(place, true); cats = null;
  await tell(freed || !moved ? 'Освобождено ' + fmt(freed) : 'Перемещено в Корзину ' + fmt(moved), [freed && moved ? 'В Корзину перемещено ' + fmt(moved) + '.' : '', moved ? 'Это место освободится, когда вы очистите Корзину.' : '', bad.length ? 'Осталось на месте, macOS не дала удалить:\n' + bad.slice(0, 20).map(short).join('\n') : ''].filter(Boolean).join('\n\n') || 'Готово.');
  await wait;
}
addEventListener('resize', () => tab === 'map' && draw());
go('home');
