'use strict';
const VERSION = '1.0.0';
const TZ = 'Africa/Cairo'; // لازم يطابق TZ في Code.gs
// آخر نسخة فوق. اللي هنا بيظهر مرة واحدة للمستخدم بعد كل تحديث.
const CHANGELOG = [
  { v: '1.0.0', rep: ['تسجيل وقت ومكان بداية العمل', 'تسجيل الزيارات باللوكيشن وصورة المبنى', 'قفل الزيارة بلوكيشن المغادرة'], admin: ['متابعة يوم المندوب وزياراته', 'إدارة العملاء والحسابات'] }
];
const PURPOSES = ['متابعة وتحصيل', 'زيارة ميدانية', 'حل شكوى', 'أخرى'];
const MAX_ACC = 1000, GOOD_ACC = 30;
const $app = document.getElementById('app');

/* ---------- أدوات ---------- */
function h(tag, props, ...kids) {
  const [t, ...cls] = tag.split('.');
  const el = document.createElement(t || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem('aq.' + k)); } catch { return null; } },
  set(k, v) { v === null ? localStorage.removeItem('aq.' + k) : localStorage.setItem('aq.' + k, JSON.stringify(v)); }
};
const now = () => new Date(Date.now() + (ls.get('offset') || 0));
const fmt = o => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, ...o });
const clock = d => fmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(d));
const longDay = d => fmt({ weekday: 'long', day: 'numeric', month: 'long' }).format(d);
const dayKey = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const time12 = s => s.replace(/(\d\d):(\d\d)$/, (_, a, b) => `${a % 12 || 12}:${b} ${a < 12 ? 'ص' : 'م'}`);
const norm = s => s.toLowerCase().replace(/[\u064b-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
const digits = s => s.replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6f0);
const phoneOk = s => /^\+?[\d\s-]{7,20}$/.test(digits(s).trim());
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}
function modal(...kids) {
  const el = h('div.modal', { role: 'dialog', 'aria-modal': 'true' }, h('div', {}, kids));
  document.body.append(el);
  el.querySelector('input,button')?.focus();
  return () => el.remove();
}
function ask(text, yes) {
  return new Promise(res => {
    const close = modal(h('p', {}, text), h('div.seg', {},
      h('button.btn', { onclick() { close(); res(true); } }, yes),
      h('button.btn.alt', { onclick() { close(); res(false); } }, 'رجوع')));
  });
}
/** يشغّل عملية من زرار: يقفله أثناء التنفيذ ويعرض الخطأ في مكانه. */
async function busy(btn, label, errBox, fn) {
  const old = [...btn.childNodes];
  btn.disabled = true; btn.replaceChildren(label); errBox.replaceChildren();
  try { await fn(); } catch (e) {
    if (e.code === 'AUTH') return signedOut(e.message);
    errBox.replaceChildren(h('div.note.bad', { role: 'alert' }, e.message));
  } finally { btn.disabled = false; btn.replaceChildren(...old); }
}

/* ---------- التخزين على الموبايل ---------- */
const db = new Promise((res, rej) => {
  const r = indexedDB.open('aquaora', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('queue', { keyPath: 'n', autoIncrement: true }); r.result.createObjectStore('kv'); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function store(name, mode, fn) {
  const tx = (await db).transaction(name, mode), r = fn(tx.objectStore(name));
  return new Promise((res, rej) => { tx.oncomplete = () => res(r && r.result); tx.onerror = tx.onabort = () => rej(new Error('مساحة الموبايل مش كفاية لحفظ البيانات')); });
}
const kv = { get: k => store('kv', 'readonly', s => s.get(k)), set: (k, v) => store('kv', 'readwrite', s => s.put(v, k)), del: k => store('kv', 'readwrite', s => s.delete(k)) };
const queue = {
  all: async uid => (await store('queue', 'readonly', s => s.getAll())).filter(x => x.userId === uid),
  put: x => store('queue', 'readwrite', s => s.put(x)), del: n => store('queue', 'readwrite', s => s.delete(n))
};

/* ---------- الخادم ---------- */
async function api(action, body) {
  let r;
  try {
    const res = await fetch(window.AQUA_API, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, action, token: ls.get('token') }), signal: AbortSignal.timeout(90000)
    });
    r = await res.json();
  } catch { throw Object.assign(new Error('مفيش اتصال بالإنترنت، جرّب تاني'), { code: 'NET' }); }
  if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code });
  ls.set('offset', new Date(r.now) - Date.now());
  return r.data;
}

/* ---------- اللوكيشن: من الـ GPS مباشرة، مفيش أي خانة للينك ---------- */
function locate(onProgress) {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('المتصفح ده مش بيدعم اللوكيشن. افتح اللينك من Chrome أو Safari.'));
    let best = null, over = false;
    const finish = err => {
      if (over) return; over = true;
      navigator.geolocation.clearWatch(w); clearTimeout(t);
      if (best && best.acc <= MAX_ACC) return res(best);
      rej(new Error(err && err.code === 1 ? 'لازم تسمح للتطبيق باستخدام اللوكيشن من إعدادات المتصفح، وبعدين جرّب تاني.'
        : best ? 'اللوكيشن مش دقيق. شغّل الـ GPS على الدقة العالية وقف في مكان مكشوف.'
        : 'مش قادر أحدد مكانك. اتأكد إن الـ GPS شغال وجرّب تاني.'));
    };
    const t = setTimeout(finish, 20000);
    const w = navigator.geolocation.watchPosition(p => {
      const c = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), at: now().toISOString() };
      if (!best || c.acc < best.acc) best = c;
      onProgress && onProgress(best.acc);
      if (best.acc <= GOOD_ACC) finish();
    }, e => { if (e.code === 1) finish(e); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  });
}

/* ---------- الكاميرا: بث مباشر فقط، مفيش اختيار صورة من الموبايل ---------- */
async function takePhoto(stampLines) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('الكاميرا مش متاحة في المتصفح ده. افتح اللينك من Chrome أو Safari.');
  let stream;
  const open = async () => {
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }); }
    catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'لازم تسمح للتطبيق باستخدام الكاميرا من إعدادات المتصفح، وبعدين جرّب تاني.' : 'الكاميرا مش شغالة. اقفل أي تطبيق تاني بيستخدمها وجرّب تاني.');
    }
  };
  const stop = () => stream && stream.getTracks().forEach(t => t.stop());
  await open();
  return new Promise(res => {
    const box = h('div.cam', { role: 'dialog', 'aria-label': 'كاميرا' });
    const end = v => { stop(); box.remove(); res(v); };
    const live = () => {
      const video = h('video', { autoplay: true, playsInline: true, muted: true });
      video.srcObject = stream;
      const snap = h('button.btn', { disabled: true, onclick: () => shoot(video) }, 'التقط الصورة');
      video.addEventListener('playing', () => { snap.disabled = false; });
      box.replaceChildren(video, h('div.bar', {}, snap, h('button.btn.alt', { onclick: () => end(null) }, 'إلغاء')));
      video.play().catch(() => {});
    };
    const shoot = video => {
      const k = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const c = h('canvas', { width: Math.round(video.videoWidth * k), height: Math.round(video.videoHeight * k) });
      const g = c.getContext('2d'), at = now();
      g.drawImage(video, 0, 0, c.width, c.height);
      const size = Math.max(14, Math.round(c.width / 36)), lines = [...stampLines, fmt({ dateStyle: 'medium', timeStyle: 'medium' }).format(at)];
      const top = c.height - (lines.length * 1.5 + .6) * size;
      g.fillStyle = 'rgba(8,40,47,.72)'; g.fillRect(0, top, c.width, c.height - top);
      g.fillStyle = '#fff'; g.font = `600 ${size}px Cairo, sans-serif`; g.direction = 'rtl'; g.textAlign = 'right'; g.textBaseline = 'top';
      lines.forEach((l, i) => g.fillText(l, c.width - size, top + (i * 1.5 + .4) * size, c.width - 2 * size));
      const url = c.toDataURL('image/jpeg', .75);
      stop();
      box.replaceChildren(h('img', { src: url, alt: 'الصورة' }), h('div.bar', {},
        h('button.btn', { onclick: () => end({ data: url.split(',')[1], at: at.toISOString() }) }, 'استخدم الصورة'),
        h('button.btn.alt', { async onclick() { try { await open(); live(); } catch { end(null); } } }, 'صوّر تاني')));
    };
    document.body.append(box); live();
  });
}

/* ---------- الدخول والخروج ---------- */
function shell(title, kids, back) {
  $app.replaceChildren(
    h('header.top', {}, h('h1', {}, title), back ? h('button', { onclick: back }, 'رجوع') : h('button', { onclick: logout }, 'خروج')),
    ...kids);
  window.scrollTo(0, 0);
}
function signedOut(msg) { ls.set('token', null); ls.set('user', null); loginView(msg); }
async function logout() {
  const u = ls.get('user');
  const pending = u.role === 'rep' ? (await queue.all(u.id)).length : 0;
  if (!await ask(pending ? `فيه ${pending} تسجيل لسه ماتبعتش. هيفضل محفوظ على الموبايل ده ويتبعت لما تدخل تاني بنفس الحساب.` : 'تسجيل الخروج من التطبيق؟', 'خروج')) return;
  api('logout').catch(() => {});
  signedOut();
}
function loginView(msg) {
  const user = h('input.ltr', { autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true });
  const pass = h('input.ltr', { type: 'password', autocomplete: 'current-password', required: true });
  const err = h('div', {}, msg && h('div.note.warn', {}, msg)), btn = h('button.btn', {}, 'دخول');
  $app.replaceChildren(h('form.login', {
    onsubmit(e) {
      e.preventDefault();
      busy(btn, 'لحظة واحدة…', err, async () => {
        const r = await api('login', { username: user.value, password: pass.value });
        ls.set('token', r.token); ls.set('user', r.user);
        start();
      });
    }
  }, h('img', { src: 'icon-192.png', alt: '' }), h('h1', {}, 'مبيعات AQUAora'),
    h('label.f', {}, 'اسم المستخدم', user), h('label.f', {}, 'كلمة السر', pass), err, btn));
}
function whatsNew(user) {
  const seen = ls.get('seen.' + user.id);
  ls.set('seen.' + user.id, VERSION);
  if (!seen || seen === VERSION) return;
  const upTo = CHANGELOG.findIndex(c => c.v === seen);
  const items = CHANGELOG.slice(0, upTo < 0 ? 1 : upTo).flatMap(c => c[user.role] || []);
  if (!items.length) return;
  const close = modal(h('h2', {}, 'الجديد في التطبيق'), h('ul', {}, items.map(i => h('li', {}, i))),
    h('p.mute', {}, 'كل بياناتك القديمة محفوظة زي ما هي.'), h('button.btn', { onclick: () => close() }, 'تمام'));
}
function start() {
  if (!window.AQUA_API) { $app.replaceChildren(h('main', {}, h('div.note.warn', {}, 'التطبيق لسه ماتربطش بالخادم.'))); return; }
  const user = ls.get('user');
  if (!ls.get('token') || !user) return loginView();
  whatsNew(user);
  if (user.role === 'admin') adminView('report'); else { repHome(); sync(); }
}

/* ---------- المندوب ---------- */
const me = () => ls.get('user');
let syncing = false, syncMsg = '', onHome = false;

async function enqueue(kind, payload) {
  await queue.put({ userId: me().id, kind, payload });
  navigator.storage?.persist?.().catch(() => {});
  sync();
}
async function sync() {
  const u = me();
  if (syncing || !u || u.role !== 'rep') return;
  syncing = true; syncMsg = '';
  try {
    for (let item; (item = (await queue.all(u.id)).find(x => !x.error));) {
      if (onHome) repHome();
      try {
        await api(item.kind, item.payload);
        const home = await cachedHome(u); apply(home, item, false);
        await kv.set('home:' + u.id, home); await queue.del(item.n);
      }
      catch (e) {
        if (e.code === 'INVALID' || e.code === 'FORBIDDEN') await queue.put({ ...item, error: e.message });
        else throw e;
      }
    }
    await kv.set('home:' + u.id, await api('home'));
  } catch (e) {
    if (e.code === 'AUTH') { syncing = false; return signedOut(e.message); }
    syncMsg = e.message;
  } finally { syncing = false; }
  if (!syncMsg && (await queue.all(u.id)).some(x => !x.error)) return sync();
  if (onHome && me()?.id === u.id) repHome();
}
addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
setInterval(async () => { const u = me(); if (!document.hidden && u?.role === 'rep' && (await queue.all(u.id)).some(x => !x.error)) sync(); }, 45000);

/** يطبّق تسجيل من الموبايل على بيانات اليوم، سواء لسه مستني أو اتبعت خلاص */
function apply(home, { kind, payload: p, error }, pending) {
  const i = home.visits.findIndex(v => v.id === p.id);
  if (kind === 'startDay' && !(home.start && dayKey(home.start.at) === dayKey(p.at))) home.start = { id: p.id, at: p.at };
  if (kind === 'openVisit') {
    if (p.clientKind === 'new' && !home.clients.some(c => norm(c.name) === norm(p.clientName))) home.clients.push({ id: p.clientId, name: p.clientName });
    if (i < 0) home.visits.push({ id: p.id, at: p.at, clientName: p.clientName, purpose: p.purpose === 'أخرى' ? 'أخرى: ' + p.purposeOther : p.purpose, clientKind: p.clientKind === 'new' ? 'جديد' : 'قديم', open: true, pending, error });
  }
  if (kind === 'closeVisit' && i >= 0) Object.assign(home.visits[i], { open: false, leaveAt: p.at, pending, error: error || home.visits[i].error });
}
const cachedHome = async u => await kv.get('home:' + u.id) || { clients: [], visits: [] };

async function myDay() {
  const u = me(), today = dayKey(now());
  const home = await cachedHome(u), q = await queue.all(u.id);
  q.forEach(x => apply(home, x, true));
  return {
    begin: home.start && dayKey(home.start.at) === today ? home.start.at : null, pending: q.length, failed: q.filter(x => x.error),
    clients: home.clients.sort((a, b) => a.name.localeCompare(b.name, 'ar')),
    visits: home.visits.filter(v => v.open || dayKey(v.at) === today).sort((a, b) => a.at < b.at ? 1 : -1)
  };
}

async function repHome() {
  onHome = true;
  const d = await myDay(), u = me();
  if (!onHome || !u) return;
  const open = d.visits.find(v => v.open), err = h('div');
  const beginBtn = h('button.btn.big', {
    onclick: () => busy(beginBtn, 'بحدد مكانك…', err, async () => {
      const loc = await locate(a => beginBtn.replaceChildren(`بحدد مكانك… الدقة ${a} متر`));
      await enqueue('startDay', { id: uuid(), at: now().toISOString(), loc });
      repHome();
    })
  }, 'بداية العمل');
  shell('مبيعات AQUAora', [h('main', {},
    h('div', {}, h('h2', {}, 'أهلا ' + u.name), h('p.mute', {}, longDay(now()))),
    !d.begin && !open && h('section.card', {}, h('p', {}, 'سجّل بداية يومك من مكان الشغل. الوقت واللوكيشن بيتسجلوا تلقائي.'), err, beginBtn),
    d.begin && h('div.note.ok.num', {}, `بدأت العمل الساعة ${clock(d.begin)}`),
    open && h('section.card', {}, h('h2', {}, 'زيارة مفتوحة: ' + open.clientName),
      h('p.mute.num', {}, `وصلت الساعة ${clock(open.at)}${dayKey(open.at) === dayKey(now()) ? '' : ' يوم ' + longDay(new Date(open.at))}. اقفلها قبل ما تمشي من عند العميل.`),
      h('button.btn.big', { onclick: () => closeForm(open) }, 'تسجيل النتيجة وقفل الزيارة')),
    d.begin && !open && h('button.btn.big', { onclick: () => openForm(d.clients) }, 'زيارة جديدة'),
    d.failed.length > 0 && h('div.note.bad', {}, h('p', {}, 'فيه تسجيل السيستم رفضه: ' + d.failed[0].error),
      h('button.btn.small.alt', { async onclick() { for (const f of d.failed) { delete f.error; await queue.put(f); } sync(); } }, 'جرّب تاني')),
    d.pending > d.failed.length && h('div.note.warn', { role: 'status' }, syncing ? 'بيتم إرسال التسجيلات…' : `${syncMsg || 'في انتظار الإرسال'}. تسجيلاتك محفوظة على الموبايل وهتتبعت لوحدها لما النت يرجع.`,
      !syncing && h('div', {}, h('button.btn.small.alt', { onclick: sync }, 'ابعت دلوقتي'))),
    d.begin && h('section.card', {}, h('h2', {}, `زيارات النهارده (${d.visits.length})`),
      d.visits.length ? h('div', {}, d.visits.map(v => h('div.visit', {},
        h('div.row', {}, h('h3.grow', {}, v.clientName), h('span.tag' + (v.error ? '.bad' : v.pending ? '.warn' : v.open ? '' : '.ok'), {}, v.error ? 'مرفوضة' : v.pending ? 'في انتظار الإرسال' : v.open ? 'مفتوحة' : 'اتسجلت')),
        h('p.mute.num', {}, [v.clientKind === 'جديد' ? 'عميل جديد' : v.purpose, `وصول ${clock(v.at)}`, v.leaveAt && `مغادرة ${clock(v.leaveAt)}`].filter(Boolean).join('، '))))) : h('p.mute', {}, 'لسه مفيش زيارات. اضغط "زيارة جديدة" لما توصل عند أول عميل.')),
    h('p.mute', {}, 'نسخة ' + VERSION))]);
}

/** خطوة اللوكيشن: زرار ثم نتيجة */
function locStep(text, done) {
  const box = h('div', { style: 'display:grid;gap:10px' }), err = h('div');
  const btn = h('button.btn.alt', {
    type: 'button', onclick: () => busy(btn, 'بحدد مكانك…', err, async () => {
      const loc = await locate(a => btn.replaceChildren(`بحدد مكانك… الدقة ${a} متر`));
      box.replaceChildren(h('div.note.ok.num', {}, `اللوكيشن اتسجل الساعة ${clock(loc.at)} بدقة ${loc.acc} متر`));
      done(loc);
    })
  }, text);
  box.append(btn, err);
  return box;
}

function openForm(clients) {
  onHome = false;
  const s = { kind: null, client: null, purpose: null, loc: null, photo: null };
  const err = h('div'), who = h('div', { style: 'display:grid;gap:12px' }), photoBox = h('div', { style: 'display:grid;gap:10px' });
  const newName = h('input', { maxLength: 150, placeholder: 'اسم المصنع أو الشركة' });
  const other = h('input', { maxLength: 200, placeholder: 'اكتب سبب الزيارة' });
  const pick = (items, get, set) => h('div.seg', {}, items.map(([v, t]) => h('button.opt', { type: 'button', 'aria-pressed': String(get() === v), onclick: () => set(v) }, t)));
  const drawWho = () => who.replaceChildren(...[
    pick([['old', 'عميل قديم'], ['new', 'عميل جديد']], () => s.kind, v => { s.kind = v; drawWho(); }),
    s.kind === 'new' && h('label.f', {}, 'اسم العميل الجديد', newName),
    s.kind === 'old' && (s.client ? h('div.row', {}, h('div.note.grow', {}, h('b', {}, s.client.name)), h('button.btn.small.alt', { type: 'button', onclick() { s.client = null; drawWho(); } }, 'تغيير')) : clientPicker()),
    s.kind === 'old' && s.client && h('div', { style: 'display:grid;gap:8px' }, h('h3', {}, 'سبب الزيارة'), pick(PURPOSES.map(p => [p, p]), () => s.purpose, v => { s.purpose = v; drawWho(); }), s.purpose === 'أخرى' && other)
  ].filter(Boolean));
  const clientPicker = () => {
    if (!clients.length) return h('div.note.warn', {}, 'قايمة العملاء فاضية. اطلب من المدير يضيف العملاء، أو سجّله كعميل جديد.');
    const list = h('div.list'), q = h('input', { type: 'search', placeholder: 'ابحث باسم العميل', oninput: () => draw() });
    const draw = () => {
      const hit = clients.filter(c => norm(c.name).includes(norm(q.value)));
      list.replaceChildren(...hit.slice(0, 100).map(c => h('button', { type: 'button', onclick() { s.client = c; drawWho(); } }, c.name)), ...(hit.length ? [] : [h('p.mute', { style: 'padding:12px' }, 'مفيش عميل بالاسم ده.')]));
    };
    draw();
    return h('div', { style: 'display:grid;gap:8px' }, q, list);
  };
  const clientName = () => s.kind === 'new' ? newName.value.trim() : s.client?.name;
  const drawPhoto = () => {
    const shoot = h('button.btn.alt', {
      type: 'button', disabled: !s.loc, onclick: () => busy(shoot, 'بفتح الكاميرا…', err, async () => {
        const p = await takePhoto([clientName(), me().name, `\u2066${s.loc.lat.toFixed(6)}, ${s.loc.lng.toFixed(6)}\u2069`].filter(Boolean));
        if (p) { s.photo = p; drawPhoto(); }
      })
    }, s.photo ? 'صوّر تاني' : 'صوّر مبنى العميل من بره');
    photoBox.replaceChildren(...[s.photo && h('img.shot', { src: 'data:image/jpeg;base64,' + s.photo.data, alt: 'صورة المبنى' }), shoot, !s.loc && h('p.mute', {}, 'سجّل اللوكيشن الأول وبعدين صوّر.')].filter(Boolean));
  };
  const save = h('button.btn.big', {
    onclick: () => busy(save, 'بحفظ…', err, async () => {
      const miss = !s.kind ? 'حدد العميل قديم ولا جديد' : !clientName() ? (s.kind === 'new' ? 'اكتب اسم العميل الجديد' : 'اختار العميل من القايمة')
        : s.kind === 'old' && !s.purpose ? 'اختار سبب الزيارة' : s.kind === 'old' && s.purpose === 'أخرى' && !other.value.trim() ? 'اكتب سبب الزيارة'
        : !s.loc ? 'سجّل لوكيشن العميل' : !s.photo ? 'صوّر مبنى العميل' : null;
      if (miss) throw new Error(miss);
      const v = { id: uuid(), at: s.loc.at, clientKind: s.kind, clientId: s.kind === 'new' ? uuid() : s.client.id, clientName: clientName(), purpose: s.kind === 'old' ? s.purpose : '', purposeOther: other.value.trim(), loc: s.loc, photo: s.photo.data, photoAt: s.photo.at };
      await enqueue('openVisit', v);
      repHome();
    })
  }, 'بدء الزيارة');
  drawWho(); drawPhoto();
  shell('زيارة جديدة', [h('main', {},
    h('section.card', {}, h('h2', {}, 'العميل'), who),
    h('section.card', {}, h('h2', {}, 'لوكيشن الوصول'), locStep('سجّل مكاني دلوقتي', l => { s.loc = l; err.replaceChildren(); drawPhoto(); })),
    h('section.card', {}, h('h2', {}, 'صورة المبنى'), photoBox),
    err, save)], async () => { if (!(s.loc || s.photo) || await ask('هتخرج من غير ما تبدأ الزيارة؟ اللوكيشن والصورة مش هيتحفظوا.', 'خروج')) repHome(); });
}

async function closeForm(visit) {
  onHome = false;
  const key = 'draft:' + visit.id;
  const d = await kv.get(key) || { contacts: [{ name: '', phone: '' }], result: '', opinion: '' };
  const keep = () => kv.set(key, d).catch(() => {});
  let loc = null;
  const err = h('div'), list = h('div', { style: 'display:grid;gap:16px' });
  const draw = () => list.replaceChildren(...d.contacts.map((c, i) => h('div', { style: 'display:grid;gap:8px' },
    h('div.row', {}, h('h3.grow', {}, d.contacts.length > 1 ? `جهة اتصال ${i + 1}` : 'الشخص اللي قابلته'), i > 0 && h('button.btn.small.danger', { type: 'button', onclick() { d.contacts.splice(i, 1); keep(); draw(); } }, 'حذف')),
    h('label.f', {}, 'الاسم', h('input', { value: c.name, maxLength: 100, oninput(e) { c.name = e.target.value; keep(); } })),
    h('label.f', {}, 'رقم التليفون', h('input', { type: 'tel', value: c.phone, maxLength: 25, oninput(e) { c.phone = e.target.value; keep(); } })))));
  const area = (k, ph) => h('textarea', { value: d[k], maxLength: 5000, placeholder: ph, oninput(e) { d[k] = e.target.value; keep(); } });
  const save = h('button.btn.big', {
    onclick: () => busy(save, 'بقفل الزيارة…', err, async () => {
      const cs = d.contacts.filter(c => c.name.trim() || c.phone.trim());
      const miss = !cs.length ? 'اكتب اسم ورقم تليفون الشخص اللي قابلته' : cs.some(c => !c.name.trim()) ? 'اكتب اسم جهة الاتصال' : cs.some(c => !phoneOk(c.phone)) ? 'رقم التليفون ناقص أو غير صحيح'
        : !d.result.trim() ? 'اكتب نتيجة الزيارة' : !loc ? 'سجّل لوكيشن المغادرة علشان الزيارة تتقفل' : null;
      if (miss) throw new Error(miss);
      await enqueue('closeVisit', { id: visit.id, at: loc.at, loc, contacts: cs, result: d.result, opinion: d.opinion });
      await kv.del(key);
      repHome();
    })
  }, 'قفل الزيارة');
  draw();
  shell(visit.clientName, [h('main', {},
    h('section.card', {}, h('h2', {}, 'جهات الاتصال'), list, h('button.btn.alt', { type: 'button', onclick() { d.contacts.push({ name: '', phone: '' }); keep(); draw(); } }, 'إضافة جهة اتصال')),
    h('section.card', {}, h('label.f', {}, 'نتيجة الزيارة', area('result', 'حصل إيه في الزيارة؟')), h('label.f', {}, 'رأي المندوب', area('opinion', 'رأيك في العميل والخطوة الجاية'))),
    h('section.card', {}, h('h2', {}, 'لوكيشن المغادرة'), h('p.mute', {}, 'سجّله وانت ماشي من عند العميل. الزيارة مش بتتقفل من غيره.'), locStep('سجّل لوكيشن المغادرة', l => { loc = l; err.replaceChildren(); })),
    err, save)], repHome);
}

/* ---------- المدير ---------- */
let adm = null;
const filter = { from: null, to: null, userId: '' };
function adminView(tab) {
  onHome = false;
  const body = h('main.wide', {}, h('p.mute', {}, 'بحمّل البيانات…'));
  shell('مبيعات AQUAora', [h('nav.tabs', { role: 'tablist' }, [['report', 'المتابعة'], ['clients', 'العملاء'], ['users', 'الحسابات']].map(([k, t]) =>
    h('button', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => adminView(k) }, t))), body]);
  const load = async () => {
    try {
      if (!adm || tab !== 'report') adm = await api('adminData');
      if (body.isConnected) ({ report: reportTab, clients: clientsTab, users: usersTab })[tab](body);
    } catch (e) {
      if (e.code === 'AUTH') return signedOut(e.message);
      body.replaceChildren(h('div.note.bad', {}, e.message), h('button.btn.alt', { onclick: load }, 'جرّب تاني'));
    }
  };
  load();
}

function reportTab(body) {
  const today = dayKey(now());
  filter.from ??= today; filter.to ??= today;
  const out = h('div', { style: 'display:grid;gap:16px' });
  const from = h('input', { type: 'date', value: filter.from, onchange: () => run() }), to = h('input', { type: 'date', value: filter.to, onchange: () => run() });
  const rep = h('select', { onchange: () => run() }, h('option', { value: '' }, 'كل المندوبين'), adm.users.filter(u => u.role === 'rep').map(u => h('option', { value: u.id }, u.name)));
  rep.value = filter.userId;
  const quick = (t, back, len) => h('button.btn.small.alt', { onclick() { from.value = dayKey(now() - (back + len - 1) * 864e5); to.value = dayKey(now() - back * 864e5); run(); } }, t);
  let n = 0;
  const run = async () => {
    const my = ++n;
    Object.assign(filter, { from: from.value, to: to.value, userId: rep.value });
    out.replaceChildren(h('p.mute', {}, 'بحمّل الزيارات…'));
    try { const r = await api('report', filter); if (my === n) out.replaceChildren(...drawReport(r)); }
    catch (e) { if (e.code === 'AUTH') return signedOut(e.message); if (my === n) out.replaceChildren(h('div.note.bad', {}, e.message), h('button.btn.alt', { onclick: run }, 'جرّب تاني')); }
  };
  body.replaceChildren(h('section.card', {},
    h('div.row', {}, quick('النهارده', 0, 1), quick('امبارح', 1, 1), quick('آخر 7 أيام', 0, 7), quick('آخر 30 يوم', 0, 30)),
    h('div.row', {}, h('label.f.grow', {}, 'من', from), h('label.f.grow', {}, 'إلى', to)), h('label.f', {}, 'المندوب', rep)),
    out, h('p.mute', {}, h('a', { href: adm.sheetUrl, target: '_blank', rel: 'noopener' }, 'افتح كل البيانات في Google Sheets')));
  run();
}
const link = (href, t) => h('a', { href, target: '_blank', rel: 'noopener' }, t);
function flagsBox(f) { return f && h('div.note.warn', {}, h('b', {}, 'محتاج مراجعة: '), f.split(' | ').join('، ')); }
function drawReport({ days, visits }) {
  const groups = new Map();
  const g = x => { const k = x.day + x.userId; if (!groups.has(k)) groups.set(k, { day: x.day, name: x.userName, visits: [] }); return groups.get(k); };
  days.forEach(d => { g(d).begin = d; }); visits.forEach(v => g(v).visits.push(v));
  if (!groups.size) return [h('div.card', {}, h('p', {}, 'مفيش تسجيلات في الفترة دي.'))];
  const stat = (n, t) => h('div', {}, h('b.num', {}, String(n)), h('span.mute', {}, t));
  return [
    h('section.card', {}, h('div.stats', {}, stat(visits.length, 'زيارة'), stat(visits.filter(v => v.clientKind === 'جديد').length, 'عميل جديد'), stat([...visits, ...days].filter(v => v.flags).length, 'محتاج مراجعة'))),
    ...[...groups.values()].sort((a, b) => a.day < b.day ? 1 : a.day > b.day ? -1 : a.name.localeCompare(b.name, 'ar')).map(x => h('section.card', {},
      h('div', {}, h('h2', {}, x.name), h('p.mute', {}, longDay(new Date(x.day + 'T12:00:00Z')))),
      x.begin ? h('p.num', {}, `بدأ العمل الساعة ${time12(x.begin.time)}، `, link(x.begin.map, 'المكان على الخريطة')) : h('p.mute', {}, 'ماسجلش بداية العمل'),
      x.begin && flagsBox(x.begin.flags),
      h('div', {}, x.visits.sort((a, b) => a.time < b.time ? -1 : 1).map(visitCard))))
  ];
}
function visitCard(v) {
  const photo = h('div'), btn = h('button.btn.small.alt', {
    onclick: () => busy(btn, 'بحمّل الصورة…', photo, async () => {
      const r = await api('photo', { visitId: v.id });
      photo.replaceChildren(h('img.shot', { src: 'data:image/jpeg;base64,' + r.photo, alt: 'مبنى ' + v.clientName })); btn.hidden = true;
    })
  }, 'صورة المبنى');
  const line = (t, d) => d && [h('dt', {}, t), h('dd', {}, d)];
  return h('article.visit', { style: 'gap:10px' },
    h('div.row', {}, h('h3.grow', {}, v.clientName), h('span.tag', {}, v.clientKind === 'جديد' ? 'عميل جديد' : v.purpose), v.open && h('span.tag.warn', {}, 'لسه مفتوحة')),
    h('p.mute.num', {}, v.open ? `وصل ${time12(v.time)}` : `وصل ${time12(v.time)}، مشي ${time12(v.leaveTime)}، المدة ${v.minutes} دقيقة`),
    flagsBox(v.flags),
    h('dl', {}, v.contacts.length > 0 && line('قابل', v.contacts.map(c => h('div', {}, c.name + ' ', h('a.ltr', { href: 'tel:' + c.phone.replace(/[^\d+]/g, '') }, c.phone)))), line('النتيجة', v.result), line('رأي المندوب', v.opinion)),
    h('div.row', {}, link(v.map, 'لوكيشن الوصول'), v.leaveMap && link(v.leaveMap, 'لوكيشن المغادرة'), btn), photo);
}

function clientsTab(body) {
  const err = h('div'), names = h('textarea', { placeholder: 'اكتب أو الصق أسماء العملاء، كل اسم في سطر' });
  const add = h('button.btn', {
    onclick: () => busy(add, 'بضيف…', err, async () => {
      const list = names.value.split('\n').map(x => x.trim()).filter(Boolean);
      if (!list.length) throw new Error('اكتب اسم عميل واحد على الأقل');
      const r = await api('addClients', { names: list });
      adm = await api('adminData'); names.value = ''; draw();
      err.replaceChildren(h('div.note.ok', {}, `اتضاف ${r.added} عميل` + (r.skipped ? `، و${r.skipped} كانوا موجودين قبل كده` : '')));
    })
  }, 'إضافة العملاء');
  const q = h('input', { type: 'search', placeholder: 'ابحث باسم العميل', oninput: () => draw() }), list = h('div'), count = h('h2');
  const draw = () => {
    const hit = adm.clients.filter(c => norm(c.name).includes(norm(q.value))).sort((a, b) => b.active - a.active || a.name.localeCompare(b.name, 'ar'));
    count.textContent = `العملاء (${adm.clients.filter(c => c.active).length})`;
    list.replaceChildren(...hit.slice(0, 200).map(c => h('div.visit', {}, h('div.row', {}, h('div.grow', {}, h('h3', {}, c.name), h('p.mute', {}, c.map ? link(c.map, 'الموقع المسجل') : 'الموقع هيتسجل مع أول زيارة', !c.active && ' (موقوف)')),
      h('button.btn.small.alt', { onclick: () => editClient(c) }, 'تعديل')))));
  };
  const editClient = c => {
    const name = h('input', { value: c.name, maxLength: 150 }), e = h('div');
    const act = (b, ch) => busy(b, 'بحفظ…', e, async () => { await api('updateClient', { id: c.id, ...ch }); adm = await api('adminData'); close(); draw(); });
    const close = modal(h('h2', {}, 'تعديل العميل'), h('label.f', {}, 'اسم العميل', name), e,
      h('button.btn', { onclick(ev) { act(ev.target, { name: name.value }); } }, 'حفظ الاسم'),
      c.map && h('button.btn.alt', { onclick(ev) { act(ev.target, { resetLocation: true }); } }, 'امسح الموقع المسجل وخده من الزيارة الجاية'),
      h('button.btn.' + (c.active ? 'danger' : 'alt'), { onclick(ev) { act(ev.target, { active: !c.active }); } }, c.active ? 'إخفاء من قايمة المندوب' : 'إظهار في قايمة المندوب'),
      h('button.btn.alt', { onclick: () => close() }, 'إلغاء'));
  };
  draw();
  body.replaceChildren(h('section.card', {}, h('h2', {}, 'إضافة عملاء قدامى'), names, err, add), h('section.card', {}, count, q, list));
}

function usersTab(body) {
  const err = h('div'), list = h('div');
  const name = h('input', { maxLength: 100 }), user = h('input.ltr', { autocapitalize: 'none', autocomplete: 'off', maxLength: 30 }), pass = h('input.ltr', { autocomplete: 'off', maxLength: 60 });
  const share = (u, p) => `مبيعات AQUAora\n${location.href.split(/[?#]/)[0]}\nاسم المستخدم: ${u}\nكلمة السر: ${p}`;
  const shareBox = (u, p) => h('div.note.ok', { style: 'display:grid;gap:8px' }, h('b', {}, 'ابعت البيانات دي للمندوب:'), h('div', { style: 'white-space:pre-wrap;overflow-wrap:anywhere' }, share(u, p)),
    h('button.btn.small.alt', { async onclick(e) { await navigator.clipboard.writeText(share(u, p)); e.target.textContent = 'اتنسخت'; } }, 'نسخ'));
  const add = h('button.btn', {
    onclick: () => busy(add, 'بضيف…', err, async () => {
      const u = await api('addUser', { name: name.value, username: user.value, password: pass.value });
      const box = shareBox(u.username, pass.value);
      adm = await api('adminData'); name.value = user.value = pass.value = ''; draw(); err.replaceChildren(box);
    })
  }, 'إضافة المندوب');
  const draw = () => list.replaceChildren(...adm.users.map(u => h('div.visit', {}, h('div.row', {}, h('div.grow', {}, h('h3', {}, u.name), h('p.mute', {}, h('span.ltr', {}, u.username), u.role === 'admin' ? ' (المدير)' : u.active ? '' : ' (موقوف)')),
    h('button.btn.small.alt', { onclick: () => edit(u) }, 'تعديل')))));
  const edit = u => {
    const p = h('input.ltr', { autocomplete: 'off', maxLength: 60 }), e = h('div');
    const self = u.id === me().id;
    const close = modal(h('h2', {}, u.name), h('label.f', {}, 'كلمة سر جديدة', p), h('p.mute', {}, self ? 'هتحتاج تدخل تاني بكلمة السر الجديدة.' : 'المندوب هيخرج من التطبيق ويدخل بكلمة السر الجديدة.'), e,
      h('button.btn', {
        onclick: ev => busy(ev.target, 'بحفظ…', e, async () => {
          await api('updateUser', { id: u.id, password: p.value });
          if (self) { close(); return signedOut('كلمة السر اتغيرت. ادخل بالجديدة.'); }
          e.replaceChildren(shareBox(u.username, p.value));
        })
      }, 'تغيير كلمة السر'),
      !self && h('button.btn.' + (u.active ? 'danger' : 'alt'), { onclick: ev => busy(ev.target, 'بحفظ…', e, async () => { await api('updateUser', { id: u.id, active: !u.active }); adm = await api('adminData'); close(); draw(); }) }, u.active ? 'إيقاف الحساب' : 'تفعيل الحساب'),
      h('button.btn.alt', { onclick: () => close() }, 'إغلاق'));
  };
  draw();
  body.replaceChildren(h('section.card', {}, h('h2', {}, 'إضافة مندوب'), h('label.f', {}, 'اسم المندوب', name), h('label.f', {}, 'اسم المستخدم (إنجليزي)', user), h('label.f', {}, 'كلمة السر', pass), err, add),
    h('section.card', {}, h('h2', {}, 'الحسابات'), list));
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
