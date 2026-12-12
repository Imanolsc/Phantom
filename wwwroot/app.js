/* Phantom 2 · registro personal de entrenamiento (móvil primero).
   Datos del documento (compatible con la versión anterior):
   { categories[], exercises[], routines[], workouts[], cardio[], activeWorkout, settings{} }
   Reglas de seguridad:
   - Nunca se guarda nada hasta haber cargado los datos del servidor (S.loaded).
   - Cada guardado envía la fecha de la versión cargada; si otro dispositivo cambió algo, se recarga en vez de pisarlo.
   - El servidor bloquea guardados que borren varios entrenamientos de golpe y guarda copia de cada versión. */
'use strict';
const B = window.backend;
const $ = s => document.querySelector(s);
const app = $('#app');
const S = {
  profile: null, doc: null, updatedAt: null, loaded: false, view: 'home', params: {},
  dirty: false, saving: false, pendingSave: false, sync: 'ok', rest: null,
  editing: null, // copia de un entreno del historial que se está editando
  histFilter: 'all', histQuery: '', histMonth: null, histDay: null,
  progEx: null, progRange: 'all', pickerCb: null
};

/* ---------- utilidades ---------- */
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const esc = s => String(s ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
const pad = n => String(n).padStart(2, '0');
const isoDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDate = s => new Date(s + 'T12:00:00');
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : NaN; };
const fmt = (n, d = 0) => isFinite(n) ? new Intl.NumberFormat('es-ES', { maximumFractionDigits: d }).format(n) : '—';
const fmtKg = n => fmt(n, 1);
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DOW = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const dayLabel = s => { const d = parseDate(s), t = isoDate(), y = new Date(); y.setDate(y.getDate() - 1);
  if (s === t) return 'Hoy'; if (s === isoDate(y)) return 'Ayer';
  return new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short' }).format(d); };
const longDate = s => new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(parseDate(s));
const weekStart = (d = new Date(), offset = 0) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7) + offset * 7); return isoDate(x); };
const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return isoDate(d); };
const inWeek = (date, offset = 0) => { const a = weekStart(new Date(), offset); return date >= a && date <= addDays(a, 6); };
const clock = sec => `${Math.floor(sec / 60)}:${pad(Math.max(0, Math.floor(sec % 60)))}`;
const durText = min => !min ? '' : min >= 60 ? `${Math.floor(min / 60)} h ${min % 60 ? (min % 60) + ' min' : ''}` : `${min} min`;

/* ---------- modelo ---------- */
function normalize(doc) {
  doc = doc && typeof doc === 'object' ? doc : {};
  for (const k of ['categories', 'exercises', 'routines', 'workouts', 'cardio']) if (!Array.isArray(doc[k])) doc[k] = [];
  if (doc.activeWorkout === undefined) doc.activeWorkout = null;
  doc.settings = { restSeconds: 90, ...(doc.settings || {}) };
  delete doc.username; delete doc.role;
  doc.routines.forEach(r => (r.items ||= []).forEach(i => { i.repsMin ??= i.reps; i.repsMax ??= i.reps; }));
  return doc;
}
const D = () => S.doc;
const exById = id => D().exercises.find(e => e.id === id);
const catById = id => D().categories.find(c => c.id === id);
const exName = id => exById(id)?.name || 'Ejercicio';
const validSet = s => num(s.reps) > 0 && s.weight !== '' && s.weight != null && num(s.weight) >= 0;
const e1rm = (w, r) => r > 0 ? w * (1 + Math.min(r, 15) / 30) : 0;
const workoutVolume = w => w.exercises.reduce((a, e) => a + e.sets.filter(validSet).reduce((b, s) => b + num(s.weight) * num(s.reps) + (s.dropsets || []).filter(validSet).reduce((c, d) => c + num(d.weight) * num(d.reps), 0), 0), 0);
const workoutSets = w => w.exercises.reduce((a, e) => a + e.sets.filter(validSet).length, 0);
const sortedWorkouts = () => D().workouts.slice().sort((a, b) => b.date.localeCompare(a.date));
function bestOf(ex) { // mejor serie de un ejercicio en un entreno
  let best = null;
  for (const s of ex.sets.filter(validSet)) { const v = e1rm(num(s.weight), num(s.reps)); if (!best || v > best.e1rm) best = { weight: num(s.weight), reps: num(s.reps), e1rm: v }; }
  return best;
}
function lastPerformance(exerciseId, beforeId) { // última vez que hiciste el ejercicio (sin contar el entreno actual)
  for (const w of sortedWorkouts()) { if (w.id === beforeId) continue; const e = w.exercises.find(x => x.exerciseId === exerciseId && x.sets.some(validSet)); if (e) return { date: w.date, sets: e.sets.filter(validSet) }; }
  return null;
}
function exHistory(exerciseId) {
  return sortedWorkouts().slice().reverse().map(w => { const e = w.exercises.filter(x => x.exerciseId === exerciseId); if (!e.length) return null;
    const sets = e.flatMap(x => x.sets.filter(validSet)); if (!sets.length) return null;
    const best = bestOf({ sets }); return { id: w.id, date: w.date, best, maxW: Math.max(...sets.map(s => num(s.weight))), volume: sets.reduce((a, s) => a + num(s.weight) * num(s.reps), 0), sets };
  }).filter(Boolean);
}
function prsInWorkout(w) { // récords conseguidos en ese entreno frente a todo lo anterior
  const prev = D().workouts.filter(x => x.date < w.date || (x.date === w.date && x.id !== w.id && D().workouts.indexOf(x) > D().workouts.indexOf(w)));
  const out = [];
  for (const e of w.exercises) {
    const b = bestOf(e); if (!b) continue;
    let pe = 0, pw = 0, had = false;
    for (const x of prev) for (const pe2 of x.exercises.filter(y => y.exerciseId === e.exerciseId)) { const pb = bestOf(pe2); if (pb) { had = true; pe = Math.max(pe, pb.e1rm); pw = Math.max(pw, ...pe2.sets.filter(validSet).map(s => num(s.weight))); } }
    if (!had) continue;
    const maxW = Math.max(...e.sets.filter(validSet).map(s => num(s.weight)));
    if (maxW > pw) out.push({ name: e.name, text: `Peso máximo: ${fmtKg(maxW)} kg` });
    else if (b.e1rm > pe + 0.01) out.push({ name: e.name, text: `Mejor serie: ${fmtKg(b.weight)} kg × ${b.reps}` });
  }
  return out;
}
const lastDoneRoutine = r => sortedWorkouts().find(w => w.routineId === r.id || w.routineName === r.name)?.date;

/* ---------- guardado seguro ---------- */
const draftKey = () => `phantom.draft.${S.profile?.id}`;
function writeDraft() { try { localStorage.setItem(draftKey(), JSON.stringify({ activeWorkout: D().activeWorkout, at: Date.now() })); } catch {} }
function save(delay = 1200) {
  if (!S.loaded) return; // jamás guardar sin haber cargado
  S.dirty = true; writeDraft(); setSync('pending');
  clearTimeout(save.t); save.t = setTimeout(flush, delay);
}
async function flush() {
  clearTimeout(save.t);
  if (!S.loaded || !S.dirty) return;
  if (S.saving) { S.pendingSave = true; return; }
  S.saving = true; S.dirty = false; setSync('saving');
  try {
    S.updatedAt = await B.save(JSON.parse(JSON.stringify(D())), S.updatedAt, false);
    setSync('ok');
  } catch (e) {
    if (e.code === 'CONFLICT') await onConflict();
    else if (e.code === 'SAFETY') { setSync('error'); await reloadFromServer(); alertSheet('Guardado bloqueado por seguridad', `El servidor ha impedido un cambio que habría borrado varios entrenamientos a la vez (${esc(e.message.replace(/^SAFETY:\s*/, ''))}). Se han recargado tus datos tal y como estaban.`); }
    else if (e.code === 'AUTH') { S.dirty = true; setSync('error'); toast('Tu sesión ha caducado. Vuelve a iniciar sesión.'); S.profile = null; render(); }
    else { S.dirty = true; setSync('error'); clearTimeout(save.t); save.t = setTimeout(flush, 5000); }
  } finally {
    S.saving = false;
    if (S.pendingSave) { S.pendingSave = false; S.dirty = true; flush(); }
  }
}
async function onConflict() {
  const localActive = D().activeWorkout;
  await reloadFromServer();
  if (localActive) { D().activeWorkout = localActive; S.dirty = true; flush(); }
  toast('Había cambios de otro dispositivo: se han cargado los más recientes.');
}
async function reloadFromServer() {
  const r = await B.load();
  if (!r.doc) throw new Error('No hay datos');
  S.doc = normalize(r.doc); S.updatedAt = r.updatedAt; S.dirty = false; render();
}
function setSync(st) { S.sync = st; const el = $('#syncDot'); if (el) { el.dataset.state = st; el.title = { ok: 'Guardado', pending: 'Cambios pendientes', saving: 'Guardando…', error: 'Sin conexión: se reintentará' }[st]; } }
window.addEventListener('pagehide', () => { if (S.loaded && S.dirty) B.save(JSON.parse(JSON.stringify(D())), S.updatedAt, false, true).catch(() => {}); });
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') { if (S.dirty) flush(); return; }
  if (!S.loaded || S.dirty || S.saving) return;
  try { const r = await B.load(); if (r.doc && r.updatedAt !== S.updatedAt && !S.dirty && !S.saving) { const keep = S.view === 'workout'; S.doc = normalize(r.doc); S.updatedAt = r.updatedAt; if (!keep) render(); } } catch {}
});

/* ---------- arranque ---------- */
async function init() {
  if (!B.hasSession()) return render();
  try { S.profile = await B.me(); await loadData(); }
  catch (e) { if (e.code !== 'AUTH') { app.innerHTML = fatal(e); return; } S.profile = null; }
  render();
}
async function loadData() {
  const r = await B.load();
  let doc = r.doc;
  if (!doc) doc = {}; // usuario nuevo sin documento
  S.doc = normalize(doc); S.updatedAt = r.updatedAt; S.loaded = true;
  // Recupera un entreno en curso que no llegó al servidor (p. ej. se cortó la conexión)
  try { const dr = JSON.parse(localStorage.getItem(draftKey()) || 'null');
    if (dr?.activeWorkout && !S.doc.activeWorkout && (!r.updatedAt || dr.at > Date.parse(r.updatedAt))) { S.doc.activeWorkout = dr.activeWorkout; save(200); toast('Se ha recuperado tu entreno en curso.'); }
  } catch {}
  if (S.doc.activeWorkout) S.view = 'workout';
}
/* tema claro / oscuro (preferencia de este dispositivo) */
const themePref = () => { try { return localStorage.getItem('phantom.theme') || 'light'; } catch { return 'light'; } };
const lightMQ = matchMedia('(prefers-color-scheme: light)');
function applyTheme() {
  const p = themePref(), t = p === 'auto' ? (lightMQ.matches ? 'light' : 'dark') : p;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'light' ? '#111a2b' : '#0a101c');
}
lightMQ.addEventListener?.('change', applyTheme);
applyTheme();

const fatal = e => `<div class="fatal"><img src="assets/phantom.png" alt=""><h1>No se pudieron cargar tus datos</h1><p>${esc(e.message)}</p><p class="muted">No se ha guardado nada. Comprueba la conexión y vuelve a intentarlo.</p><button class="btn primary" onclick="location.reload()">Reintentar</button></div>`;

/* ---------- navegación y estructura ---------- */
const ICON = {
  home: '<path d="m3.5 10 8.5-7 8.5 7v10.5h-6v-6h-5v6h-6z"/>',
  workout: '<path d="M6 8v8M4 10v4M18 8v8m2-6v4M6 12h12"/>',
  history: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4m8-4v4"/>',
  progress: '<path d="M4 19V5m0 14h16M7 15l4-4 3 2 5-6"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3.2"/>', list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>', pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-3.2 3.1-5 7-5s6.4 1.8 7 5"/>', gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>', plus: '<path d="M12 5v14M5 12h14"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', dots: '<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/>', back: '<path d="m15 5-7 7 7 7"/>', close: '<path d="M6 6l12 12M18 6 6 18"/>',
  run: '<circle cx="14" cy="4.5" r="2"/><path d="m9 21 3-6 3 2v5M6 12l3-4h5l2 4 3 1M12 15l-2-4"/>', trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4.5a3 3 0 0 0 3.5 4M16 6h3.5a3 3 0 0 1-3.5 4M12 13v4m-4 3h8"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>', swap: '<path d="M7 4 3 8l4 4M3 8h13M17 20l4-4-4-4M21 16H8"/>', up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  trash: '<path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/>', note: '<path d="M5 4h14v16H5zM8 9h8M8 13h8M8 17h5"/>', edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>', copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  fire: '<path d="M12 21c-4 0-7-2.7-7-6.5 0-3.5 3-5.5 4-9 2 1.5 3 3.5 3 5.5 1-1 1.5-2 1.5-3.5 2.5 2 4.5 4.5 4.5 7 0 3.8-3 6.5-6 6.5z"/>'
};
const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
// Menú lateral (en el móvil se despliega con ☰ o deslizando desde el borde izquierdo)
// Mismo menú que la app original (+ Cardio)
const MENU = () => [['home', 'Inicio', 'home'], ['workout', 'Entrenamiento', 'pulse'], ['history', 'Historial', 'clock'], ['progress', 'Progreso', 'progress'],
  'Planificar', ['routines', 'Rutinas', 'list'], ['exercises', 'Ejercicios', 'workout'], ['cardio', 'Cardio', 'run'],
  'Cuenta', ...(S.profile?.role === 'Administrador' ? [['admin', 'Administración', 'gear']] : []), ['settings', 'Mi perfil', 'user']];
function go(view, params = {}) { S.view = view; S.params = params; closeSheet(); closeMenu(); render(); window.scrollTo(0, 0); }
const openMenu = () => { $('.side')?.classList.add('open'); $('.menu-bg')?.classList.add('open'); };
const closeMenu = () => { $('.side')?.classList.remove('open'); $('.menu-bg')?.classList.remove('open'); };

function shell(title, body, { back = null, actions = '', sub = '' } = {}) {
  const cur = { 'routine-edit': 'routines', more: 'settings' }[S.view] || S.view;
  const nav = MENU().map(m => typeof m === 'string' ? `<hr><p class="sec-label">${m}</p>` : `<button class="tab ${cur === m[0] ? 'on' : ''}" data-go="${m[0]}">${ic(m[2])}<span>${m[1]}</span>${m[0] === 'workout' && D().activeWorkout ? '<i class="live"></i>' : ''}</button>`).join('');
  return `${B.demo ? '<div class="demo-bar">MODO DEMO · datos de prueba, no se toca tu cuenta real</div>' : ''}
  <div class="layout">
    <div class="menu-bg" data-action="close-menu"></div>
    <aside class="side"><button class="brand" data-go="home" aria-label="Ir al inicio"><img src="assets/phantom.png" alt=""><span>Phantom</span></button><nav>${nav}</nav>
      <div class="side-foot"><b>${esc(S.profile.username)}</b><button class="link" data-action="logout">Cerrar sesión</button></div></aside>
    <main class="main">
      <header class="top"><button class="icon-btn menu-btn" data-action="open-menu" aria-label="Abrir menú">${ic('menu')}</button>${back ? `<button class="icon-btn" data-go="${back}" aria-label="Volver">${ic('back')}</button>` : ''}<div class="top-title"><p class="eyebrow">Tu espacio de entrenamiento</p><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="top-actions">${actions}<span id="syncDot" class="sync" data-state="${S.sync}"></span></div></header>
      <div class="content">${body}</div>
    </main>
  </div>${restBar()}`;
}
// gesto: deslizar desde el borde izquierdo abre el menú; hacia la izquierda lo cierra
let touch0 = null;
document.addEventListener('touchstart', e => { const t = e.changedTouches[0]; touch0 = { x: t.clientX, y: t.clientY }; }, { passive: true });
document.addEventListener('touchend', e => {
  if (!touch0 || $('.sheet')) return; const t = e.changedTouches[0], dx = t.clientX - touch0.x, dy = t.clientY - touch0.y;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { if (dx > 0 && touch0.x < 30) openMenu(); else if (dx < 0 && $('.side.open')) closeMenu(); }
  touch0 = null;
}, { passive: true });

function render() {
  if (!S.profile) return renderLogin();
  if (!S.loaded) return;
  const views = { home, workout: workoutView, history: historyView, progress: progressView, more: moreView, exercises: exercisesView, routines: routinesView, 'routine-edit': routineEditView, cardio: cardioView, settings: settingsView, admin: adminView };
  const y = window.scrollY;
  app.innerHTML = (views[S.view] || home)();
  if (S.keepScroll) { window.scrollTo(0, y); S.keepScroll = false; }
  afterRender();
}
function rerender() { S.keepScroll = true; render(); }
const FOLD = new WeakSet(); // ejercicios plegados (solo en pantalla, no se guarda)

// Arrastrar para reordenar con el dedo o el ratón (asa ⠿): ejercicios del entreno, rutinas y ejercicios de una rutina
function reorder(kind, from, to) {
  const arr = kind === 'wo' ? target().exercises : kind === 'rl' ? D().routines : S.params.draft.items;
  arr.splice(to, 0, arr.splice(from, 1)[0]);
  if (kind === 'wo') touch(); else if (kind === 'rl') save();
  navigator.vibrate?.(15); rerender();
}
document.addEventListener('pointerdown', e0 => {
  const h = e0.target.closest('.drag'); if (!h || e0.button > 0) return;
  const card = h.closest('[data-sort]'), list = [...card.parentElement.querySelectorAll(':scope > [data-sort]')];
  if (list.length < 2) return;
  e0.preventDefault(); h.setPointerCapture(e0.pointerId);
  const from = list.indexOf(card), y0 = e0.clientY + scrollY, rects = list.map(c => { const r = c.getBoundingClientRect(); return { top: r.top + scrollY, h: r.height, x: r.left + r.width / 2 }; });
  const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].top - rects[0].h) : 12, size = rects[from].h + gap;
  const cols = getComputedStyle(card.parentElement).gridTemplateColumns?.split(' ').length > 1; // en PC las rutinas van en 2 columnas
  let to = from, lastY = e0.clientY, lastX = e0.clientX, timer = null;
  card.classList.add('dragging'); document.body.classList.add('is-dragging');
  const place = () => {
    const dy = lastY + scrollY - y0, dx = cols ? lastX - e0.clientX : 0; card.style.transform = `translate(${dx}px,${dy}px)`;
    if (cols) { const cx = rects[from].x + dx, cy = rects[from].top + rects[from].h / 2 + dy; let best = 1e9; rects.forEach((r, k) => { const d = Math.hypot(r.x - cx, r.top + r.h / 2 - cy); if (d < best) { best = d; to = k; } }); list.forEach((c, k) => c.classList.toggle('drop-here', k === to && k !== from)); return; }
    const mid = rects[from].top + rects[from].h / 2 + dy; to = from;
    rects.forEach((r, k) => { const c = r.top + r.h / 2; if (k < from && mid < c) to = Math.min(to, k); if (k > from && mid > c) to = Math.max(to, k); });
    list.forEach((c, k) => { if (c === card) return; const s = from < to && k > from && k <= to ? -size : from > to && k < from && k >= to ? size : 0; c.style.transform = s ? `translateY(${s}px)` : ''; });
  };
  const move = ev => { lastY = ev.clientY; lastX = ev.clientX; place();
    clearInterval(timer); const edge = lastY < 80 ? -10 : lastY > innerHeight - 80 ? 10 : 0;
    if (edge) timer = setInterval(() => { scrollBy(0, edge); place(); }, 16); };
  const up = () => { clearInterval(timer); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
    list.forEach(c => { c.style.transform = ''; c.classList.remove('drop-here'); }); card.classList.remove('dragging'); document.body.classList.remove('is-dragging');
    if (to !== from) reorder(card.dataset.sort, from, to); };
  h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
});
function afterRender() {
  const f = S.afterRender; S.afterRender = null; f?.();
}

/* ---------- acceso ---------- */
function renderLogin() {
  app.innerHTML = `<main class="login"><div class="login-card"><div class="brand" style="color:var(--ink);padding:0;margin:0"><img src="assets/phantom.png" alt="" class="login-logo"><span>Phantom</span></div><h1>Entrena a tu ritmo.</h1><p>Inicia sesión con la cuenta que te proporcionó el administrador.</p>
  <form id="loginForm"><label class="field"><span>Usuario</span><input name="username" required autocomplete="username" autocapitalize="none"></label>
  <label class="field"><span>Contraseña</span><input name="password" type="password" required autocomplete="current-password"></label>
  <p class="error" id="loginErr"></p><button class="btn primary block">Entrar</button></form>${B.demo ? '<p class="muted center">Modo demo: escribe cualquier usuario y contraseña.</p>' : ''}</div></main>`;
  $('#loginForm').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target), btn = e.target.querySelector('button'); btn.disabled = true;
    try { S.profile = await B.login(f.get('username').trim(), f.get('password')); await loadData(); render(); }
    catch (err) { S.profile = null; $('#loginErr').textContent = err.message === 'Failed to fetch' ? 'No hay conexión con el servidor.' : (err.code === 'AUTH' || err.status === 400 ? 'Usuario o contraseña incorrectos.' : err.message); btn.disabled = false; }
  };
}

/* ---------- INICIO ---------- */
function home() {
  const ws = D().workouts, cw = D().cardio, a = D().activeWorkout;
  const wk = ws.filter(w => inWeek(w.date)), lw = ws.filter(w => inWeek(w.date, -1));
  const vol = wk.reduce((s, w) => s + workoutVolume(w), 0), lvol = lw.reduce((s, w) => s + workoutVolume(w), 0);
  const cMin = cw.filter(c => inWeek(c.date)).reduce((s, c) => s + (num(c.minutes) || 0), 0);
  const ws0 = weekStart();
  const strip = DOW.map((d, i) => { const day = addDays(ws0, i), g = ws.some(w => w.date === day), c = cw.some(x => x.date === day);
    return `<div class="day ${day === isoDate() ? 'today' : ''}"><span>${d}</span><b class="${g ? 'g' : ''} ${c ? 'c' : ''}">${parseDate(day).getDate()}</b></div>`; }).join('');
  const sugg = suggestedRoutine();
  const recentPR = sortedWorkouts().filter(w => w.date >= addDays(isoDate(), -30)).flatMap(w => prsInWorkout(w).map(p => ({ ...p, date: w.date }))).slice(0, 4);
  const recent = feed().slice(0, 4);
  const streak = weekStreak();
  return shell(`Hola, ${esc(S.profile.username)}`, `
    ${a ? `<button class="live-card" data-go="workout"><span class="pulse"></span><div><b>Entreno en curso</b><p>${esc(a.routineName || 'Entreno libre')} · ${a.exercises.length} ejercicios</p></div><span class="btn small primary">Continuar</span></button>` : ''}
    <section class="card"><div class="week">${strip}</div>
      <div class="stats">
        <div><b>${wk.length}</b><span>entrenos</span></div>
        <div><b>${wk.reduce((s, w) => s + workoutSets(w), 0)}</b><span>series</span></div>
        <div><b>${fmt(vol / 1000, 1)}<small> t</small></b><span>volumen ${lvol ? `<em class="${vol >= lvol ? 'up' : 'down'}">${vol >= lvol ? '▲' : '▼'}${fmt(Math.abs(vol - lvol) / lvol * 100)}%</em>` : ''}</span></div>
        <div><b>${cMin}<small> min</small></b><span>cardio</span></div>
      </div>
      ${streak > 1 ? `<p class="streak">${ic('fire')} ${streak} semanas seguidas entrenando</p>` : ''}
    </section>
    ${!a ? `<section class="quick">
      ${sugg ? `<button class="quick-main" data-action="start-routine" data-id="${sugg.id}"><span class="muted">Siguiente sugerida</span><b>${esc(sugg.name)}</b><span class="muted">${sugg.items.length} ejercicios${lastDoneRoutine(sugg) ? ' · última vez ' + dayLabel(lastDoneRoutine(sugg)).toLowerCase() : ''}</span><span class="btn primary">Empezar</span></button>` : ''}
      <div class="quick-row"><button class="tile" data-go="workout">${ic('workout')}<span>Elegir rutina</span></button><button class="tile" data-action="start-free">${ic('plus')}<span>Entreno libre</span></button><button class="tile" data-go="cardio">${ic('run')}<span>Cardio</span></button></div>
    </section>` : ''}
    ${recentPR.length ? `<section class="card"><h2>${ic('trophy')} Récords recientes</h2>${recentPR.map(p => `<div class="row"><div class="grow"><b>${esc(p.name)}</b><p class="muted">${esc(p.text)}</p></div><span class="muted">${dayLabel(p.date)}</span></div>`).join('')}</section>` : ''}
    <section class="card"><div class="card-head"><h2>Última actividad</h2><button class="link" data-go="history">Ver todo</button></div>
      ${recent.map(feedRow).join('') || '<p class="empty">Aún no hay actividad. ¡Empieza tu primer entreno!</p>'}</section>`);
}
function suggestedRoutine() {
  const rs = D().routines.filter(r => r.items.length); if (!rs.length) return null;
  return rs.slice().sort((a, b) => (lastDoneRoutine(a) || '0').localeCompare(lastDoneRoutine(b) || '0'))[0];
}
function weekStreak() { let n = 0; for (let o = 0; o > -104; o--) { const has = D().workouts.some(w => inWeek(w.date, o)) || D().cardio.some(c => inWeek(c.date, o)); if (has) n++; else if (o < 0) break; } return n; }
function feed() {
  return [...D().workouts.map(w => ({ kind: 'w', date: w.date, item: w })), ...D().cardio.map(c => ({ kind: 'c', date: c.date, item: c }))]
    .sort((a, b) => b.date.localeCompare(a.date));
}
function feedRow(f) {
  if (f.kind === 'w') { const w = f.item, prs = prsInWorkout(w).length;
    return `<button class="row tap" data-action="open-workout" data-id="${w.id}"><span class="badge g">${ic('workout')}</span><div class="grow"><b>${esc(w.routineName || 'Entreno libre')}</b><p class="muted">${workoutSets(w)} series · ${fmt(workoutVolume(w))} kg${w.durationMin ? ' · ' + durText(w.durationMin) : ''}</p></div><div class="right"><span class="muted">${dayLabel(w.date)}</span>${prs ? `<span class="pr">${ic('trophy')}${prs}</span>` : ''}</div></button>`; }
  const c = f.item;
  return `<button class="row tap" data-action="open-cardio" data-id="${c.id}"><span class="badge c">${ic('run')}</span><div class="grow"><b>${esc(c.type)}</b><p class="muted">${c.minutes} min${c.km ? ' · ' + fmt(num(c.km), 2) + ' km' : ''}${c.km && /Correr|Cinta|Caminar/.test(c.type) ? ' · ' + pace(c) : ''}</p></div><span class="muted">${dayLabel(c.date)}</span></button>`;
}
const pace = c => { const p = num(c.minutes) / num(c.km); return isFinite(p) && p > 0 ? `${Math.floor(p)}:${pad(Math.round((p % 1) * 60))} /km` : ''; };

/* ---------- ENTRENAR ---------- */
function target() { return S.editing || D().activeWorkout; }
function newExerciseEntry(exId, sets = 3, min = '', max = '') {
  const ex = exById(exId);
  return { uid: uuid(), exerciseId: exId, name: ex?.name || 'Ejercicio', targetSets: sets, targetReps: max || min || '', targetRepsMin: min, targetRepsMax: max,
    sets: Array.from({ length: Math.max(1, sets) }, () => ({ reps: '', weight: '', dropsets: [] })) };
}
function startWorkout(routine) {
  if (D().activeWorkout) return go('workout');
  D().activeWorkout = { id: uuid(), date: isoDate(), startedAt: new Date().toISOString(), routineId: routine?.id || null, routineName: routine?.name || 'Entreno libre',
    exercises: routine ? routine.items.filter(i => exById(i.exerciseId)).map(i => newExerciseEntry(i.exerciseId, i.sets, i.repsMin, i.repsMax)) : [] };
  save(300); go('workout');
}
function workoutView() {
  const w = target();
  if (!w) return startScreen();
  const editing = !!S.editing;
  const vol = workoutVolume(w), done = w.exercises.filter(e => e.sets.some(validSet)).length;
  const body = `
    <section class="wo-head">
      <div><label class="inline-edit"><input data-wfield="routineName" value="${esc(w.routineName || '')}" placeholder="Nombre del entreno"></label>
      <p class="muted">${editing ? `<input type="date" data-wfield="date" value="${w.date}" class="date-in">` : `${longDate(w.date)}`}</p></div>
      ${!editing ? `<div class="elapsed">${ic('timer')}<span id="elapsed">${clock((Date.now() - Date.parse(w.startedAt || Date.now())) / 1000)}</span></div>` : ''}
    </section>
    <div class="wo-sum"><span>${done}/${w.exercises.length} ejercicios</span><span id="woVol">${fmt(vol)} kg</span><span id="woSets">${workoutSets(w)} series</span>
      ${w.exercises.length > 1 ? `<button class="chip ${S.compact ? 'on' : ''}" data-action="wo-compact">${ic(S.compact ? 'down' : 'up')} ${S.compact ? 'Desplegar todo' : 'Plegar todo'}</button>` : ''}</div>
    ${w.exercises.length > 1 ? '<p class="muted small drag-tip">Mantén pulsado ⠿ y arrastra para cambiar el orden. Toca el nombre para plegar.</p>' : ''}
    <div class="sortable">${w.exercises.map((e, i) => exerciseCard(w, e, i)).join('') || '<p class="empty">Añade el primer ejercicio con el botón de abajo.</p>'}</div>
    <button class="btn ghost block add-ex" data-action="add-exercise">${ic('plus')} Añadir ejercicio</button>
    <label class="field"><span>Notas del entreno</span><textarea data-wfield="notes" rows="2" placeholder="Cómo te has sentido, máquinas ocupadas, etc.">${esc(w.notes || '')}</textarea></label>
    <div class="wo-foot">${editing
      ? `<button class="btn ghost" data-action="cancel-edit">Cancelar</button><button class="btn primary" data-action="save-edit">Guardar cambios</button>`
      : `<button class="btn ghost danger-t" data-action="discard-workout">Descartar</button><button class="btn primary" data-action="finish-workout">Finalizar</button>`}</div>`;
  S.afterRender = () => { if (!editing) tickElapsed(); };
  return shell(editing ? 'Editar entreno' : 'Entrenamiento', body, { back: editing ? 'history' : null });
}
function exerciseCard(w, e, i) {
  const last = lastPerformance(e.exerciseId, w.id);
  const tgt = e.targetRepsMin && e.targetRepsMax && e.targetRepsMin != e.targetRepsMax ? `${e.targetSets}×${e.targetRepsMin}–${e.targetRepsMax}` : e.targetReps ? `${e.targetSets}×${e.targetReps}` : '';
  const suggestion = progressionHint(e, last);
  const folded = S.compact || FOLD.has(e);
  const doneSets = e.sets.filter(s => s.done || validSet(s)).length;
  if (folded) return `<article class="card ex folded ${doneSets && doneSets >= e.sets.length ? 'complete' : ''}" data-ei="${i}" data-sort="wo">
    <div class="ex-head"><button class="drag" aria-label="Arrastrar para mover">${ic('grip')}</button><button class="grow ex-title" data-action="ex-fold" data-ei="${i}"><h3>${esc(e.name)}</h3><p class="muted">${doneSets}/${e.sets.length} series${doneSets ? ' · ' + e.sets.filter(validSet).map(s => `${fmtKg(num(s.weight))}×${s.reps}`).join(', ') : ''}</p></button>
      <button class="icon-btn" data-action="ex-fold" data-ei="${i}" aria-label="Desplegar">${ic('down')}</button></div></article>`;
  return `<article class="card ex" data-ei="${i}" data-sort="wo">
    <div class="ex-head"><button class="drag" aria-label="Arrastrar para mover">${ic('grip')}</button><div class="grow"><button class="ex-title" data-action="ex-fold" data-ei="${i}"><h3>${esc(e.name)}</h3></button><p class="muted">${tgt ? 'Objetivo ' + tgt : ''}${last ? `${tgt ? ' · ' : ''}Última vez ${dayLabel(last.date).toLowerCase()}: ${last.sets.map(s => `${fmtKg(num(s.weight))}×${s.reps}`).join(', ')}` : (tgt ? '' : 'Primera vez')}</p>
      ${suggestion ? `<p class="hint">${suggestion}</p>` : ''}${e.note ? `<p class="ex-note">${ic('note')} ${esc(e.note)}</p>` : ''}</div>
      <button class="icon-btn" data-action="ex-menu" data-ei="${i}" aria-label="Opciones">${ic('dots')}</button></div>
    <div class="sets"><div class="set-h"><span>Serie</span><span>kg</span><span>Reps</span><span></span></div>
    ${e.sets.map((s, si) => setRow(e, s, i, si, last)).join('')}</div>
    <div class="ex-actions"><button class="btn small ghost" data-action="add-set" data-ei="${i}">${ic('plus')} Serie</button></div>
  </article>`;
}
function setRow(e, s, ei, si, last) {
  const ph = last?.sets[si] || last?.sets[last.sets.length - 1] || e.sets[si - 1] || {};
  const phW = s.weight === '' && e.sets[si - 1]?.weight !== '' && e.sets[si - 1]?.weight != null ? e.sets[si - 1].weight : ph.weight ?? '';
  const phR = ph.reps ?? e.targetRepsMax ?? '';
  return `<div class="set ${s.done ? 'done' : ''} ${s.warmup ? 'warm' : ''}" data-ei="${ei}" data-si="${si}">
      <button class="set-n" data-action="set-menu" data-ei="${ei}" data-si="${si}">${s.warmup ? 'C' : si + 1 - e.sets.slice(0, si).filter(x => x.warmup).length}</button>
      <input inputmode="decimal" data-set="weight" value="${esc(s.weight)}" placeholder="${esc(phW)}" aria-label="Peso">
      <input inputmode="numeric" data-set="reps" value="${esc(s.reps)}" placeholder="${esc(phR)}" aria-label="Repeticiones">
      <button class="chk" data-action="toggle-set" data-ei="${ei}" data-si="${si}" aria-label="Serie hecha">${ic('check')}</button>
    </div>
    ${(s.dropsets || []).map((d, di) => `<div class="set drop" data-ei="${ei}" data-si="${si}" data-di="${di}"><span class="set-n small">↘</span>
      <input inputmode="decimal" data-drop="weight" value="${esc(d.weight)}" placeholder="kg"><input inputmode="numeric" data-drop="reps" value="${esc(d.reps)}" placeholder="reps">
      <button class="icon-btn small" data-action="del-drop" data-ei="${ei}" data-si="${si}" data-di="${di}">${ic('close')}</button></div>`).join('')}`;
}
function progressionHint(e, last) {
  if (!last || !e.targetRepsMax) return '';
  const max = num(e.targetRepsMax), work = last.sets.filter(s => !s.warmup);
  if (!work.length || !isFinite(max)) return '';
  const top = Math.max(...work.map(s => num(s.weight)));
  const atTop = work.filter(s => num(s.weight) === top);
  if (atTop.length >= num(e.targetSets || atTop.length) && atTop.every(s => num(s.reps) >= max)) return `💡 La última vez completaste ${max} reps en todas las series: prueba a subir un poco el peso (${fmtKg(top + (top >= 40 ? 2.5 : 1))} kg) si la técnica fue buena.`;
  return '';
}
function startScreen() {
  const rs = D().routines;
  return shell('Entrenamiento', `
    <section class="quick-row three"><button class="tile" data-action="start-free">${ic('plus')}<span>Entreno libre</span></button><button class="tile" data-go="cardio">${ic('run')}<span>Registrar cardio</span></button><button class="tile" data-go="routines">${ic('edit')}<span>Mis rutinas</span></button></section>
    <h2 class="sec">Empezar una rutina</h2>
    ${rs.map(r => `<article class="card routine"><div class="grow"><h3>${esc(r.name)}</h3><p class="muted">${r.items.map(i => esc(exName(i.exerciseId))).join(' · ') || 'Sin ejercicios'}</p><p class="muted small">${lastDoneRoutine(r) ? 'Última vez: ' + dayLabel(lastDoneRoutine(r)) : 'Aún no la has hecho'}</p></div><button class="btn primary" data-action="start-routine" data-id="${r.id}">Empezar</button></article>`).join('') || '<p class="empty">No tienes rutinas. Crea una en «Mis rutinas» o empieza un entreno libre.</p>'}`);
}
function tickElapsed() {
  clearInterval(tickElapsed.t);
  tickElapsed.t = setInterval(() => { const el = $('#elapsed'), w = D()?.activeWorkout; if (!el || !w) return clearInterval(tickElapsed.t); el.textContent = clock((Date.now() - Date.parse(w.startedAt)) / 1000); }, 1000);
}
function updateSummary() { const w = target(); if (!w) return; const v = $('#woVol'), s = $('#woSets'); if (v) v.textContent = fmt(workoutVolume(w)) + ' kg'; if (s) s.textContent = workoutSets(w) + ' series'; }
function touch() { if (S.editing) return; save(); }

/* descanso */
function restBar() {
  if (!S.rest) return '';
  return `<div class="rest" id="restBar"><button class="icon-btn" data-action="rest-add" data-s="-15">−15</button><div class="rest-c"><span class="muted">Descanso</span><b id="restT">${clock((S.rest.end - Date.now()) / 1000)}</b></div><button class="icon-btn" data-action="rest-add" data-s="15">+15</button><button class="icon-btn" data-action="rest-stop">${ic('close')}</button><i class="rest-p" id="restP"></i></div>`;
}
function startRest(sec = D().settings.restSeconds) {
  if (!sec) return;
  S.rest = { end: Date.now() + sec * 1000, total: sec };
  const old = $('#restBar'); if (old) old.remove(); app.insertAdjacentHTML('beforeend', restBar());
  clearInterval(startRest.t);
  startRest.t = setInterval(() => {
    if (!S.rest) return clearInterval(startRest.t);
    const left = (S.rest.end - Date.now()) / 1000, t = $('#restT'), p = $('#restP');
    if (t) t.textContent = clock(Math.max(0, left)); if (p) p.style.width = `${Math.max(0, 100 - left / S.rest.total * 100)}%`;
    if (left <= 0) { clearInterval(startRest.t); S.rest = null; navigator.vibrate?.([200, 100, 200]); beep(); $('#restBar')?.remove(); toast('¡Descanso terminado!'); }
  }, 250);
}
function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = .15; o.start(); o.stop(c.currentTime + .35); } catch {} }

/* finalizar */
function finishSheet() {
  const w = D().activeWorkout;
  const valid = w.exercises.filter(e => e.sets.some(validSet));
  if (!valid.length) return alertSheet('Nada que guardar', 'Registra al menos una serie con kg y repeticiones (pulsa ✓ para copiar los valores sugeridos).');
  const min = Math.max(1, Math.round((Date.now() - Date.parse(w.startedAt)) / 60000));
  const tmp = { ...w, exercises: valid };
  const prs = prsInWorkout(tmp);
  const r = D().routines.find(x => x.id === w.routineId);
  const changed = r && (r.items.map(i => i.exerciseId).join() !== w.exercises.map(e => e.exerciseId).join());
  openSheet(`<h2>¡Buen entreno!</h2>
    <div class="stats sheet-stats"><div><b>${durText(min)}</b><span>duración</span></div><div><b>${workoutSets(tmp)}</b><span>series</span></div><div><b>${fmt(workoutVolume(tmp))}</b><span>kg volumen</span></div></div>
    ${prs.length ? `<div class="prs">${prs.map(p => `<p>${ic('trophy')} <b>${esc(p.name)}</b> · ${esc(p.text)}</p>`).join('')}</div>` : ''}
    ${w.exercises.length - valid.length ? `<p class="muted">${w.exercises.length - valid.length} ejercicio(s) sin series se quitarán del registro.</p>` : ''}
    ${changed ? `<label class="check"><input type="checkbox" id="updRoutine"> Actualizar la rutina «${esc(r.name)}» con los ejercicios de hoy</label>` : ''}
    <label class="field"><span>Duración (min)</span><input id="finDur" inputmode="numeric" value="${min}"></label>
    <div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Seguir entrenando</button><button class="btn primary" data-action="confirm-finish">Guardar entreno</button></div>`);
}
function confirmFinish() {
  const w = D().activeWorkout;
  if ($('#updRoutine')?.checked) { const r = D().routines.find(x => x.id === w.routineId); if (r) r.items = w.exercises.filter(e => e.sets.some(validSet)).map(e => ({ exerciseId: e.exerciseId, sets: e.sets.filter(s => validSet(s) && !s.warmup).length || e.targetSets || 3, reps: e.targetRepsMax || e.targetReps || 10, repsMin: e.targetRepsMin || e.targetReps || 10, repsMax: e.targetRepsMax || e.targetReps || 10 })); }
  const saved = cleanWorkout(w);
  saved.durationMin = Math.max(1, parseInt($('#finDur')?.value) || saved.durationMin || 0);
  saved.finishedAt = new Date().toISOString();
  D().workouts.unshift(saved); D().activeWorkout = null; S.rest = null;
  try { localStorage.removeItem(draftKey()); } catch {}
  save(0); closeSheet(); toast('Entreno guardado.'); go('history'); openWorkoutSheet(saved.id);
}
function cleanWorkout(w) {
  const c = JSON.parse(JSON.stringify(w));
  c.exercises = c.exercises.map(e => { delete e.uid; e.sets = e.sets.filter(validSet).map(s => ({ ...s, weight: String(num(s.weight)), reps: String(num(s.reps)), dropsets: (s.dropsets || []).filter(validSet) })); e.sets.forEach(s => delete s.done); return e; }).filter(e => e.sets.length);
  return c;
}

/* ---------- HISTORIAL ---------- */
function historyView() {
  const month = S.histMonth || isoDate().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate(), lead = (first.getDay() + 6) % 7;
  const wd = new Set(D().workouts.map(w => w.date)), cd = new Set(D().cardio.map(c => c.date));
  let cells = Array.from({ length: lead }, () => '<span></span>').join('');
  for (let d = 1; d <= days; d++) { const s = `${month}-${pad(d)}`; cells += `<button class="cal-d ${s === isoDate() ? 'today' : ''} ${S.histDay === s ? 'sel' : ''}" data-action="cal-day" data-d="${s}"><span>${d}</span><i>${wd.has(s) ? '<b class="g"></b>' : ''}${cd.has(s) ? '<b class="c"></b>' : ''}</i></button>`; }
  const inMonth = feed().filter(f => f.date.startsWith(month));
  const q = S.histQuery.trim().toLowerCase();
  let list = (S.histDay ? feed().filter(f => f.date === S.histDay) : q ? feed() : inMonth)
    .filter(f => S.histFilter === 'all' || (S.histFilter === 'w' ? f.kind === 'w' : f.kind === 'c'))
    .filter(f => !q || (f.kind === 'w' ? `${f.item.routineName} ${f.item.exercises.map(e => e.name).join(' ')}` : f.item.type).toLowerCase().includes(q));
  const mStats = { w: inMonth.filter(f => f.kind === 'w').length, c: inMonth.filter(f => f.kind === 'c').length, vol: inMonth.filter(f => f.kind === 'w').reduce((s, f) => s + workoutVolume(f.item), 0) };
  return shell('Historial', `
    <section class="card cal"><div class="cal-head"><button class="icon-btn" data-action="cal-move" data-n="-1">${ic('back')}</button><b>${MONTHS[m - 1]} ${y}</b><button class="icon-btn flip" data-action="cal-move" data-n="1">${ic('back')}</button></div>
      <div class="cal-grid">${DOW.map(d => `<span class="cal-w">${d}</span>`).join('')}${cells}</div>
      <p class="muted center small">${mStats.w} entrenos · ${mStats.c} cardio · ${fmt(mStats.vol / 1000, 1)} t levantadas</p></section>
    <div class="filters"><label class="search">${ic('search')}<input id="histQ" type="search" placeholder="Buscar ejercicio o rutina" value="${esc(S.histQuery)}"></label>
      <div class="chips">${[['all', 'Todo'], ['w', 'Fuerza'], ['c', 'Cardio']].map(([k, n]) => `<button class="chip ${S.histFilter === k ? 'on' : ''}" data-action="hist-filter" data-k="${k}">${n}</button>`).join('')}</div></div>
    ${S.histDay ? `<p class="sec-row"><b>${longDate(S.histDay)}</b><button class="link" data-action="cal-day" data-d="${S.histDay}">Ver todo el mes</button></p>` : ''}
    <section class="list">${groupByDay(list)}</section>`);
}
function groupByDay(list) {
  if (!list.length) return '<p class="empty">No hay actividad aquí.</p>';
  let out = '', cur = '';
  for (const f of list) { if (f.date !== cur) { cur = f.date; out += `<p class="day-label">${dayLabel(f.date)}</p>`; } out += `<div class="card flat">${feedRow(f)}</div>`; }
  return out;
}
function openWorkoutSheet(id) {
  const w = D().workouts.find(x => x.id === id); if (!w) return;
  const prs = prsInWorkout(w);
  openSheet(`<div class="sheet-title"><div><p class="muted">${longDate(w.date)}</p><h2>${esc(w.routineName || 'Entreno libre')}</h2></div></div>
    <div class="stats sheet-stats"><div><b>${durText(w.durationMin) || '—'}</b><span>duración</span></div><div><b>${workoutSets(w)}</b><span>series</span></div><div><b>${fmt(workoutVolume(w))}</b><span>kg volumen</span></div></div>
    ${prs.length ? `<div class="prs">${prs.map(p => `<p>${ic('trophy')} <b>${esc(p.name)}</b> · ${esc(p.text)}</p>`).join('')}</div>` : ''}
    ${w.exercises.map(e => `<div class="hist-ex"><b>${esc(e.name)}</b><div class="pills">${e.sets.filter(validSet).map(s => `<span class="pill ${s.warmup ? 'warm' : ''}">${fmtKg(num(s.weight))} × ${s.reps}${(s.dropsets || []).map(d => ` ↘ ${fmtKg(num(d.weight))}×${d.reps}`).join('')}</span>`).join('')}</div>${e.note ? `<p class="muted small">${esc(e.note)}</p>` : ''}</div>`).join('')}
    ${w.notes ? `<p class="notes">${esc(w.notes)}</p>` : ''}
    <div class="sheet-actions three"><button class="btn ghost" data-action="repeat-workout" data-id="${w.id}">${ic('copy')} Repetir</button><button class="btn ghost" data-action="edit-workout" data-id="${w.id}">${ic('edit')} Editar</button><button class="btn ghost danger-t" data-action="delete-workout" data-id="${w.id}">${ic('trash')} Borrar</button></div>`);
}

/* ---------- CARDIO ---------- */
const CARDIO_TYPES = ['Cinta', 'Correr exterior', 'Bici estática', 'Bici exterior', 'Spinning', 'Elíptica', 'Caminar', 'Fútbol', 'Natación', 'Otro'];
function cardioView() {
  const c = S.params.id ? D().cardio.find(x => x.id === S.params.id) : null;
  const v = c || { date: isoDate(), type: D().cardio[0]?.type || 'Cinta', minutes: '', km: '', intensity: 'Moderada', notes: '' };
  return shell(c ? 'Editar cardio' : 'Registrar cardio', `
    <form id="cardioForm" class="card form">
      <div class="chips wrap">${CARDIO_TYPES.map(t => `<label class="chip ${v.type === t ? 'on' : ''}"><input type="radio" name="type" value="${t}" ${v.type === t ? 'checked' : ''}>${t}</label>`).join('')}</div>
      <div class="two"><label class="field"><span>Fecha</span><input type="date" name="date" value="${v.date}" required></label><label class="field"><span>Minutos</span><input name="minutes" inputmode="numeric" value="${esc(v.minutes)}" required></label></div>
      <div class="two"><label class="field"><span>Distancia (km, opcional)</span><input name="km" inputmode="decimal" value="${esc(v.km ?? '')}"></label>
      <label class="field"><span>Intensidad</span><select name="intensity">${['Suave', 'Moderada', 'Intensa'].map(i => `<option ${v.intensity === i ? 'selected' : ''}>${i}</option>`).join('')}</select></label></div>
      <label class="field"><span>Notas</span><input name="notes" value="${esc(v.notes || '')}" placeholder="Ruta, sensaciones, intervalos…"></label>
      <p class="muted small" id="paceOut"></p>
      <div class="sheet-actions">${c ? `<button type="button" class="btn ghost danger-t" data-action="delete-cardio" data-id="${c.id}">Borrar</button>` : ''}<button class="btn primary">${c ? 'Guardar' : 'Añadir'}</button></div>
    </form>`, { back: c ? 'history' : 'workout' });
}

/* ---------- PROGRESO ---------- */
function progressView() {
  const used = [...new Set(D().workouts.flatMap(w => w.exercises.filter(e => e.sets.some(validSet)).map(e => e.exerciseId)))];
  if (!S.progEx || !used.includes(S.progEx)) S.progEx = mostFrequent(used);
  const exId = S.progEx;
  const cut = { '3m': addDays(isoDate(), -91), '6m': addDays(isoDate(), -182), '1a': addDays(isoDate(), -365), all: '0' }[S.progRange];
  const h = exId ? exHistory(exId).filter(x => x.date >= cut) : [];
  const best = h.reduce((a, x) => !a || x.best.e1rm > a.best.e1rm ? x : a, null);
  const maxW = h.length ? Math.max(...h.map(x => x.maxW)) : 0;
  const weeks = Array.from({ length: 12 }, (_, i) => { const o = i - 11, ws = D().workouts.filter(w => inWeek(w.date, o)); return { label: parseDate(weekStart(new Date(), o)).getDate() + '/' + (parseDate(weekStart(new Date(), o)).getMonth() + 1), v: ws.reduce((s, w) => s + workoutVolume(w), 0), sets: ws.reduce((s, w) => s + workoutSets(w), 0) }; });
  const groups = {}; D().workouts.filter(w => inWeek(w.date)).forEach(w => w.exercises.forEach(e => { const c = catById(exById(e.exerciseId)?.categoryId)?.name || 'Otros'; groups[c] = (groups[c] || 0) + e.sets.filter(s => validSet(s) && !s.warmup).length; }));
  const gmax = Math.max(1, ...Object.values(groups));
  const cweeks = Array.from({ length: 8 }, (_, i) => { const o = i - 7, cs = D().cardio.filter(c => inWeek(c.date, o)); return { label: parseDate(weekStart(new Date(), o)).getDate() + '/' + (parseDate(weekStart(new Date(), o)).getMonth() + 1), v: cs.reduce((s, c) => s + (num(c.minutes) || 0), 0), km: cs.reduce((s, c) => s + (num(c.km) || 0), 0) }; });
  return shell('Progreso', `
    <button class="card picker-btn" data-action="pick-progress">${ic('search')}<div class="grow"><span class="muted small">Ejercicio</span><b>${exId ? esc(exName(exId)) : 'Elige un ejercicio'}</b></div>${ic('down')}</button>
    <div class="chips">${[['3m', '3 meses'], ['6m', '6 meses'], ['1a', '1 año'], ['all', 'Todo']].map(([k, n]) => `<button class="chip ${S.progRange === k ? 'on' : ''}" data-action="prog-range" data-k="${k}">${n}</button>`).join('')}</div>
    ${exId && h.length ? `
    <section class="stats tiles"><div><b>${fmtKg(best.best.e1rm)}</b><span>1RM estimado</span></div><div><b>${fmtKg(maxW)}</b><span>peso máximo</span></div><div><b>${fmtKg(best.best.weight)}×${best.best.reps}</b><span>mejor serie</span></div><div><b>${h.length}</b><span>sesiones</span></div></section>
    <section class="card"><h2>Evolución</h2>${lineChart(h)}<p class="legend"><i class="l1"></i> 1RM estimado <i class="l2"></i> peso máximo</p></section>
    <section class="card"><h2>Últimas sesiones</h2>${h.slice(-6).reverse().map(x => `<div class="row"><div class="grow"><b>${dayLabel(x.date)}</b><p class="muted">${x.sets.map(s => `${fmtKg(num(s.weight))}×${s.reps}`).join(' · ')}</p></div><span class="muted">${fmt(x.volume)} kg</span></div>`).join('')}</section>`
    : '<p class="empty">Todavía no hay series de este ejercicio en el periodo elegido.</p>'}
    ${weekCompare()}
    <section class="card"><h2>Volumen semanal</h2>${barChart(weeks.map(w => ({ label: w.label, v: w.v, tip: `${fmt(w.v)} kg · ${w.sets} series` })))}</section>
    <section class="card"><h2>Series por grupo esta semana</h2>${Object.keys(groups).length ? Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([g, n]) => `<div class="hbar"><span>${esc(g)}</span><div><i style="width:${n / gmax * 100}%"></i></div><b>${n}</b></div>`).join('') : '<p class="empty">Aún no has entrenado esta semana.</p>'}
      <p class="muted small">Como referencia general, muchas personas progresan con unas 10–20 series semanales por grupo muscular.</p></section>
    <section class="card"><h2>Cardio (minutos por semana)</h2>${barChart(cweeks.map(w => ({ label: w.label, v: w.v, tip: `${w.v} min${w.km ? ' · ' + fmt(w.km, 1) + ' km' : ''}` })), 'c')}
      ${longestRun()}</section>`);
}
// "Esta semana y la anterior" (como en la app original)
function weekCompare() {
  const wk = o => { const ws = D().workouts.filter(w => inWeek(w.date, o)); return { v: ws.reduce((s, w) => s + workoutVolume(w), 0), n: ws.length }; };
  const a = wk(0), b = wk(-1), dv = b.v ? Math.round((a.v - b.v) / b.v * 100) : null, dn = a.n - b.n;
  const vt = dv === null ? (a.v ? 'Sin volumen la semana pasada' : 'Aún sin volumen registrado') : (dv > 0 ? '+' : '') + dv + '% frente a la semana pasada';
  const card = (cls, label, x, extra) => `<article class="card ${cls}"><div class="week-card-label"><span class="week-dot"></span>${label}${extra}</div><strong>${fmt(x.v)} <small>kg de volumen</small></strong><p>${x.n} ${x.n === 1 ? 'entrenamiento' : 'entrenamientos'}</p>`;
  return `<section class="weekly-progress"><div><p class="eyebrow">Ritmo de entrenamiento</p><h2 style="margin:0">Esta semana y la anterior</h2></div><div class="week-compare-cards">
    ${card('week-current-card', 'Esta semana', a, ' <span class="pill">En curso</span>')}<p class="week-secondary">${vt} · ${dn === 0 ? 'mismos entrenos' : (dn > 0 ? '+' : '') + dn + ' entrenos'}</p></article>
    ${card('week-previous-card', 'Semana pasada', b, '')}<p class="week-secondary">Semana completa</p></article></div></section>`;
}
const mostFrequent = ids => { const c = {}; D().workouts.forEach(w => w.exercises.forEach(e => { if (ids.includes(e.exerciseId)) c[e.exerciseId] = (c[e.exerciseId] || 0) + 1; })); return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || null; };
function longestRun() { const runs = D().cardio.filter(c => /Correr|Cinta/.test(c.type) && num(c.km) > 0); if (!runs.length) return ''; const r = runs.reduce((a, c) => num(c.km) > num(a.km) ? c : a); return `<p class="muted small">Carrera más larga: <b>${fmt(num(r.km), 2)} km</b> en ${r.minutes} min (${pace(r)}) · ${dayLabel(r.date)}</p>`; }
function lineChart(h) {
  if (h.length < 2) return '<p class="muted">Necesitas al menos dos sesiones para ver la gráfica.</p>';
  const W = 320, H = 150, P = 26, vals = h.flatMap(x => [x.best.e1rm, x.maxW]), lo = Math.min(...vals) * .95, hi = Math.max(...vals) * 1.03;
  const X = i => P + i * (W - P - 8) / (h.length - 1), Y = v => H - 18 - (v - lo) / (hi - lo || 1) * (H - 30);
  const path = f => h.map((x, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(f(x)).toFixed(1)}`).join('');
  const ticks = [lo, (lo + hi) / 2, hi].map(v => `<text x="2" y="${Y(v) + 3}" class="ax">${fmt(v)}</text><line x1="${P}" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart">${ticks}<path d="${path(x => x.maxW)}" class="l2"/><path d="${path(x => x.best.e1rm)}" class="l1"/>${h.map((x, i) => `<circle cx="${X(i)}" cy="${Y(x.best.e1rm)}" r="2.6" class="p1"><title>${dayLabel(x.date)}: ${fmtKg(x.best.e1rm)} kg</title></circle>`).join('')}
    <text x="${P}" y="${H - 3}" class="ax">${dayLabel(h[0].date)}</text><text x="${W}" y="${H - 3}" class="ax" text-anchor="end">${dayLabel(h[h.length - 1].date)}</text></svg>`;
}
function barChart(data, cls = '') {
  const max = Math.max(1, ...data.map(d => d.v));
  return `<div class="bars ${cls}">${data.map((d, i) => `<div class="bar ${i === data.length - 1 ? 'now' : ''}" title="${esc(d.tip)}"><i style="height:${d.v / max * 100}%"></i><span>${d.label}</span></div>`).join('')}</div>`;
}

/* ---------- MÁS / ejercicios / rutinas / ajustes ---------- */
function moreView() {
  const it = (go, icon, t, s) => `<button class="row tap" data-go="${go}"><span class="badge">${ic(icon)}</span><div class="grow"><b>${t}</b><p class="muted">${s}</p></div></button>`;
  return shell('Más', `<section class="card">
    ${it('routines', 'edit', 'Rutinas', `${D().routines.length} rutinas`)}
    ${it('exercises', 'workout', 'Ejercicios', `${D().exercises.length} ejercicios en ${D().categories.length} grupos`)}
    ${it('cardio', 'run', 'Registrar cardio', 'Cinta, bici, correr, fútbol…')}
    ${it('settings', 'note', 'Ajustes, copias y exportar', 'Descanso, copias de seguridad, CSV, cuenta')}
    ${S.profile.role === 'Administrador' ? it('admin', 'more', 'Administración', 'Usuarios de Phantom') : ''}
    </section><button class="btn ghost block" data-action="logout">Cerrar sesión</button>${B.demo ? '<button class="btn ghost block" data-action="reset-demo">Reiniciar datos de demo</button>' : ''}`);
}
function exercisesView() {
  const q = (S.params.q || '').toLowerCase();
  const count = id => D().workouts.filter(w => w.exercises.some(e => e.exerciseId === id && e.sets.some(validSet))).length;
  const cats = D().categories.map(c => ({ c, list: D().exercises.filter(e => e.categoryId === c.id && e.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name)) }));
  return shell('Ejercicios', `
    <div class="filters"><label class="search">${ic('search')}<input id="exQ" type="search" placeholder="Buscar" value="${esc(S.params.q || '')}"></label></div>
    <div class="toolbar"><p class="muted small">${D().exercises.length} ejercicios en ${D().categories.length} categorías</p><div class="row-btns"><button class="btn" data-action="new-category">${ic('plus')} Categoría</button><button class="btn primary" data-action="new-exercise">${ic('plus')} Ejercicio</button></div></div>
    <div class="categories">${cats.filter(x => x.list.length || !q).map(({ c, list }) => `<article class="card exercise-card"><header class="category-head"><div class="grow"><h2>${esc(c.name)}</h2><p class="muted small">${list.length} ejercicio${list.length === 1 ? '' : 's'}</p></div><button class="icon-btn" data-action="edit-category" data-id="${c.id}" aria-label="Editar categoría">${ic('edit')}</button></header>
      <div class="exercise-list">${list.map(e => `<button class="row tap" data-action="edit-exercise" data-id="${e.id}"><div class="grow"><b>${esc(e.name)}</b>${count(e.id) ? `<p class="muted">${count(e.id)} sesiones</p>` : ''}</div>${ic('edit')}</button>`).join('') || '<p class="muted small" style="padding:12px 0">Sin ejercicios todavía.</p>'}</div></article>`).join('') || '<p class="empty">No hay ejercicios que coincidan con la búsqueda.</p>'}</div>`);
}
function routinesView() {
  const R = D().routines;
  return shell('Rutinas', `<div class="toolbar"><p class="muted small">${R.length} rutinas · organiza tus ejercicios y objetivos.</p><button class="btn primary" data-action="new-routine">${ic('plus')} Nueva rutina</button></div>
    <div class="routine-grid sortable">${R.map(r => { const tot = r.items.reduce((n, i) => n + (+i.sets || 0), 0), last = lastDoneRoutine(r);
      return `<article class="card routine-card" data-sort="rl"><div class="routine-card-head"><button class="drag" aria-label="Arrastrar para mover">${ic('grip')}</button><div class="grow"><p class="eyebrow">Rutina</p><h2>${esc(r.name)}</h2><p class="muted small">${r.items.length} ejercicios · ${tot} series · ${last ? 'última vez ' + dayLabel(last).toLowerCase() : 'sin hacer todavía'}</p></div>
        <div class="row-btns"><button class="icon-btn" data-action="edit-routine" data-id="${r.id}" aria-label="Editar">${ic('edit')}</button><button class="icon-btn" data-action="routine-menu" data-id="${r.id}" aria-label="Más opciones">${ic('dots')}</button></div></div>
        <div class="routine-preview">${r.items.map((i, k) => `<div class="routine-preview-row"><span class="routine-position">${k + 1}</span><div class="grow"><b>${esc(exName(i.exerciseId))}</b><p class="muted small">${i.sets} series · ${i.repsMin && i.repsMin != i.repsMax ? i.repsMin + '–' : ''}${i.repsMax || i.reps} reps objetivo</p></div><span class="pill">${esc(catById(exById(i.exerciseId)?.categoryId)?.name || '')}</span></div>`).join('')}</div>
        <button class="btn primary routine-start" data-action="start-routine" data-id="${r.id}">Empezar esta rutina <span aria-hidden="true">→</span></button></article>`; }).join('')
      || `<article class="card empty-big"><h2>Aún no tienes rutinas</h2><p class="muted">Combina ejercicios en un orden y define series y repeticiones para empezar rápido cada sesión.</p><button class="btn primary" data-action="new-routine">Crear mi primera rutina</button></article>`}</div>`, { sub: 'Prepara tus sesiones y empieza con un toque.' });
}
function routineEditView() {
  const r = S.params.draft;
  return shell(r.isNew ? 'Nueva rutina' : 'Editar rutina', `
    <label class="field"><span>Nombre</span><input id="rName" value="${esc(r.name)}" placeholder="Ej. Pecho y espalda"></label>
    ${r.items.length > 1 ? '<p class="muted small drag-tip">Mantén pulsado ⠿ y arrastra para cambiar el orden.</p>' : ''}
    <div class="sortable">${r.items.map((i, k) => `<article class="card r-edit" data-k="${k}" data-sort="re"><div class="card-head"><button class="drag" aria-label="Arrastrar para mover">${ic('grip')}</button><b class="grow"><span class="routine-position">${k + 1}</span> ${esc(exName(i.exerciseId))}</b><div class="row-btns"><button class="icon-btn" data-action="r-up" data-k="${k}">${ic('up')}</button><button class="icon-btn" data-action="r-down" data-k="${k}">${ic('down')}</button><button class="icon-btn" data-action="r-del" data-k="${k}">${ic('trash')}</button></div></div>
      <div class="three"><label class="field"><span>Series</span><input inputmode="numeric" data-r="sets" value="${i.sets}"></label><label class="field"><span>Reps mín.</span><input inputmode="numeric" data-r="repsMin" value="${i.repsMin ?? ''}"></label><label class="field"><span>Reps máx.</span><input inputmode="numeric" data-r="repsMax" value="${i.repsMax ?? ''}"></label></div></article>`).join('')}</div>
    <button class="btn ghost block" data-action="r-add">${ic('plus')} Añadir ejercicio</button>
    <div class="wo-foot"><button class="btn ghost" data-go="routines">Cancelar</button><button class="btn primary" data-action="r-save">Guardar rutina</button></div>`, { back: 'routines' });
}
function settingsView() {
  S.afterRender = loadBackups;
  const tp = themePref();
  return shell('Mi perfil', `
    <article class="profile-identity"><span class="profile-avatar">${esc((S.profile.username || 'P')[0].toUpperCase())}</span><div><p class="eyebrow">Cuenta personal</p><h2 style="margin:0 0 6px">${esc(S.profile.username)}</h2><span class="pill ${S.profile.role === 'Administrador' ? '' : 'mint'}">${esc(S.profile.role || 'Usuario')}</span></div></article>
    <section class="card"><h2>Apariencia</h2><div class="chips theme-chips">${[['light', 'Claro'], ['dark', 'Oscuro'], ['auto', 'Automático']].map(([k, n]) => `<button class="chip ${tp === k ? 'on' : ''}" data-action="set-theme" data-k="${k}">${n}</button>`).join('')}</div>
      <p class="muted small" style="margin-top:8px">«Automático» sigue el modo claro u oscuro de tu móvil.</p></section>
    <section class="card"><h2>Entrenamiento</h2><label class="field"><span>Descanso por defecto (segundos, 0 = sin temporizador)</span><input id="restSec" inputmode="numeric" value="${D().settings.restSeconds}"></label></section>
    <section class="card"><h2>Exportar mis datos</h2><p class="muted small">Descarga tus datos para guardarlos o abrirlos en Excel.</p>
      <div class="row-btns"><button class="btn small ghost" data-action="export-json">Copia completa (JSON)</button><button class="btn small ghost" data-action="export-csv">Series (CSV)</button><button class="btn small ghost" data-action="export-cardio">Cardio (CSV)</button></div></section>
    <section class="card"><h2>Copias de seguridad</h2><p class="muted small">Cada vez que cambian tus datos, el servidor guarda la versión anterior. Si algo sale mal, puedes volver a una copia.</p><div id="backups"><p class="muted">Cargando…</p></div></section>
    <section class="card"><h2>Cuenta</h2><form id="nameForm"><label class="field"><span>Nombre de usuario</span><input name="username" value="${esc(S.profile.username)}" pattern="[A-Za-z0-9._-]{3,32}" required></label><button class="btn small ghost">Cambiar nombre</button></form>
      <form id="passForm"><label class="field"><span>Contraseña actual</span><input name="cur" type="password" required autocomplete="current-password"></label><label class="field"><span>Nueva contraseña (10+ caracteres, mayúscula, minúscula y número)</span><input name="new" type="password" minlength="10" required autocomplete="new-password"></label><button class="btn small ghost">Cambiar contraseña</button></form><p class="muted small" id="accMsg"></p></section>${B.demo ? '<button class="btn ghost block" data-action="reset-demo">Reiniciar datos de demo</button>' : ''}`);
}
async function loadBackups() {
  const el = $('#backups'); if (!el) return;
  try { const list = await B.listBackups();
    el.innerHTML = list.length ? list.slice(0, 15).map(b => `<div class="row"><div class="grow"><b>${new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(b.created_at))}</b><p class="muted small">${b.workouts_count} entrenos${b.reason !== 'auto' ? ' · copia manual' : ''}</p></div><button class="btn small ghost" data-action="restore" data-id="${b.id}" data-n="${b.workouts_count}">Restaurar</button></div>`).join('') : '<p class="muted">Aún no hay copias.</p>';
  } catch (e) { el.innerHTML = `<p class="muted">No se pudieron cargar: ${esc(e.message)}</p>`; }
}
function adminView() {
  S.afterRender = async () => { const el = $('#users'); try { const us = await B.adminList(); const adm = us.filter(u => u.role === 'Administrador').length;
    $('#adminSummary').innerHTML = `<span>${us.length} cuentas</span><span>${adm} administradores</span><span>${us.length - adm} usuarios</span>`;
    el.innerHTML = us.map(u => `<div class="row"><span class="avatar">${esc(u.username[0].toUpperCase())}</span><div class="grow"><b>${esc(u.username)}</b><p class="muted small">${u.role === 'Administrador' ? 'Administrador' : 'Usuario estándar'}</p></div><span class="pill ${u.role === 'Administrador' ? '' : 'mint'}">${esc(u.role)}</span><button class="btn small ghost" data-action="user-edit" data-u='${esc(JSON.stringify(u))}'>Editar</button><button class="btn small ghost danger-t" data-action="user-del" data-id="${u.id}" data-name="${esc(u.username)}">Borrar</button></div>`).join(''); } catch (e) { el.textContent = e.message; } };
  return shell('Administración', `<div class="admin-toolbar"><div><p class="muted small">${esc(S.profile.username)} · administrador</p><h2 style="margin:6px 0 0">Gestiona los accesos a Phantom</h2></div><button class="btn primary" data-action="user-new">${ic('plus')} Crear usuario</button></div>
    <div class="admin-summary" id="adminSummary"><span>Cargando cuentas…</span></div><section class="card user-list" id="users"><p class="muted">Cargando…</p></section>`, { sub: 'Crea cuentas, actualiza roles o restablece el acceso.' });
}
function userSheet(u) {
  openSheet(`<h2>${u ? 'Editar usuario' : 'Crear usuario'}</h2><form id="userForm"><label class="field"><span>Usuario</span><input name="username" value="${esc(u?.username || '')}" required pattern="[A-Za-z0-9._-]{3,32}"></label>
    <label class="field"><span>Rol</span><select name="role"><option ${u?.role === 'Usuario' ? 'selected' : ''}>Usuario</option><option ${u?.role === 'Administrador' ? 'selected' : ''}>Administrador</option></select></label>
    <label class="field"><span>${u ? 'Nueva contraseña (opcional)' : 'Contraseña'}</span><input name="password" type="password" ${u ? '' : 'required'} minlength="10" autocomplete="new-password"></label><p class="error" id="userErr"></p>
    <div class="sheet-actions"><button type="button" class="btn ghost" data-action="close-sheet">Cancelar</button><button class="btn primary">Guardar</button></div></form>`);
  $('#userForm').onsubmit = async e => { e.preventDefault(); const f = new FormData(e.target), b = { username: f.get('username'), role: f.get('role') }; if (f.get('password')) { b.password = f.get('password'); b.newPassword = f.get('password'); }
    try { u ? await B.adminUpdate(u.id, b) : await B.adminCreate(b); closeSheet(); render(); toast('Usuario guardado.'); } catch (err) { $('#userErr').textContent = err.message; } };
}

/* ---------- hojas (modales inferiores) ---------- */
function openSheet(html) {
  closeSheet();
  document.body.insertAdjacentHTML('beforeend', `<div class="sheet-bg" data-action="close-sheet"></div><div class="sheet" role="dialog"><div class="grip"></div>${html}</div>`);
  document.body.classList.add('noscroll');
}
function closeSheet() { document.querySelectorAll('.sheet,.sheet-bg').forEach(x => x.remove()); document.body.classList.remove('noscroll'); }
function alertSheet(t, msg) { openSheet(`<h2>${t}</h2><p>${msg}</p><div class="sheet-actions"><button class="btn primary" data-action="close-sheet">Entendido</button></div>`); }
function confirmSheet(t, msg, okText, onOk, danger = true) {
  S.confirmCb = onOk;
  openSheet(`<h2>${t}</h2><p>${msg}</p><div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancelar</button><button class="btn ${danger ? 'danger' : 'primary'}" data-action="confirm-ok">${okText}</button></div>`);
}
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.classList.add('out'), 2600); setTimeout(() => t.remove(), 3100); }

/* selector de ejercicios con búsqueda y creación rápida */
function pickExercise(cb, { onlyUsed = false, title = 'Añadir ejercicio' } = {}) {
  S.pickerCb = cb;
  const used = new Set(D().workouts.flatMap(w => w.exercises.map(e => e.exerciseId)));
  const recent = [...new Set(sortedWorkouts().flatMap(w => w.exercises.map(e => e.exerciseId)))].filter(id => exById(id)).slice(0, 6);
  const list = cats => cats.map(c => { const xs = D().exercises.filter(e => e.categoryId === c.id && (!onlyUsed || used.has(e.id))).sort((a, b) => a.name.localeCompare(b.name)); return xs.length ? `<p class="pick-cat">${esc(c.name)}</p>${xs.map(e => `<button class="pick" data-action="pick" data-id="${e.id}" data-name="${esc(e.name.toLowerCase())}">${esc(e.name)}</button>`).join('')}` : ''; }).join('');
  openSheet(`<h2>${title}</h2><label class="search">${ic('search')}<input id="pickQ" type="search" placeholder="Buscar o escribir uno nuevo" autocomplete="off"></label>
    ${!onlyUsed && recent.length ? `<div class="pick-recent"><p class="pick-cat">Recientes</p><div class="chips wrap">${recent.map(id => `<button class="chip" data-action="pick" data-id="${id}">${esc(exName(id))}</button>`).join('')}</div></div>` : ''}
    <div id="pickList" class="pick-list">${list(D().categories)}</div>
    ${!onlyUsed ? `<div id="pickNew" class="pick-new" hidden><p class="muted small">¿No está? Créalo:</p><div class="two"><select id="pickCat">${D().categories.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}<option value="__new">+ Nuevo grupo…</option></select><button class="btn primary" data-action="pick-create">Crear «<span id="pickNewName"></span>»</button></div></div>` : ''}`);
  const q = $('#pickQ');
  q.oninput = () => { const v = q.value.trim().toLowerCase(); document.querySelectorAll('#pickList .pick').forEach(b => b.hidden = v && !b.dataset.name.includes(v));
    document.querySelectorAll('#pickList .pick-cat').forEach(p => { let n = p.nextElementSibling, any = false; while (n && n.classList.contains('pick')) { if (!n.hidden) any = true; n = n.nextElementSibling; } p.hidden = !any; });
    const nn = $('#pickNew'); if (nn) { nn.hidden = !v || D().exercises.some(e => e.name.toLowerCase() === v); $('#pickNewName').textContent = q.value.trim(); }
    const r = $('.pick-recent'); if (r) r.hidden = !!v; };
}

/* ---------- acciones (delegación de eventos) ---------- */
const A = {
  'start-routine': el => startWorkout(D().routines.find(r => r.id === el.dataset.id)),
  'start-free': () => startWorkout(null),
  'add-exercise': () => pickExercise(id => { target().exercises.push(newExerciseEntry(id, 3)); touch(); closeSheet(); rerender(); setTimeout(() => document.querySelector('.card.ex:last-of-type')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }),
  'add-set': el => { const e = target().exercises[el.dataset.ei], l = e.sets[e.sets.length - 1]; e.sets.push({ reps: '', weight: l && l.weight !== '' ? l.weight : '', dropsets: [] }); touch(); rerender(); },
  'toggle-set': el => {
    const e = target().exercises[el.dataset.ei], s = e.sets[el.dataset.si], row = el.closest('.set');
    if (!s.done) { // rellena con lo sugerido si está vacío
      const [wi, ri] = row.querySelectorAll('input');
      if (s.weight === '' && wi.placeholder !== '') s.weight = wi.placeholder;
      if (s.reps === '' && ri.placeholder !== '') s.reps = ri.placeholder;
      if (!validSet(s)) { toast('Escribe kg y repeticiones.'); return; }
      s.done = true; if (!S.editing && !s.warmup) startRest();
    } else s.done = false;
    touch(); rerender();
  },
  'set-menu': el => { const { ei, si } = el.dataset, s = target().exercises[ei].sets[si];
    S.setRef = { ei, si };
    openSheet(`<h2>Serie ${+si + 1}</h2><div class="menu">
      <button data-action="set-warm">${s.warmup ? 'Marcar como serie efectiva' : 'Marcar como calentamiento'}</button>
      <button data-action="set-drop">Añadir dropset</button>
      <button data-action="set-dup">Duplicar serie</button>
      <button class="danger-t" data-action="set-del">Borrar serie</button></div>`); },
  'set-warm': () => { const s = target().exercises[S.setRef.ei].sets[S.setRef.si]; s.warmup = !s.warmup; touch(); closeSheet(); rerender(); },
  'set-drop': () => { const s = target().exercises[S.setRef.ei].sets[S.setRef.si]; (s.dropsets ||= []).push({ reps: '', weight: '' }); touch(); closeSheet(); rerender(); },
  'set-dup': () => { const e = target().exercises[S.setRef.ei], s = e.sets[S.setRef.si]; e.sets.splice(+S.setRef.si + 1, 0, { ...JSON.parse(JSON.stringify(s)), done: false }); touch(); closeSheet(); rerender(); },
  'set-del': () => { const e = target().exercises[S.setRef.ei]; e.sets.splice(S.setRef.si, 1); touch(); closeSheet(); rerender(); },
  'del-drop': el => { target().exercises[el.dataset.ei].sets[el.dataset.si].dropsets.splice(el.dataset.di, 1); touch(); rerender(); },
  'ex-fold': el => { const e = target().exercises[+el.dataset.ei]; if (S.compact) { S.compact = false; target().exercises.forEach(x => x !== e && FOLD.add(x)); FOLD.delete(e); } else FOLD.has(e) ? FOLD.delete(e) : FOLD.add(e); rerender(); },
  'wo-compact': () => { S.compact = !S.compact; if (!S.compact) target().exercises.forEach(x => FOLD.delete(x)); rerender(); },
  'routine-menu': el => { const id = el.dataset.id, r = D().routines.find(x => x.id === id);
    openSheet(`<h2>${esc(r.name)}</h2><div class="menu"><button data-action="start-routine" data-id="${id}">${ic('pulse')} Empezar</button><button data-action="edit-routine" data-id="${id}">${ic('edit')} Editar</button><button data-action="dup-routine" data-id="${id}">${ic('plus')} Duplicar</button><button class="danger-t" data-action="del-routine" data-id="${id}">${ic('trash')} Borrar</button></div>`); },
  'ex-menu': el => { const i = +el.dataset.ei, e = target().exercises[i]; S.exRef = i;
    openSheet(`<h2>${esc(e.name)}</h2><div class="menu">
      <button data-action="ex-swap">${ic('swap')} Cambiar por otro ejercicio <span class="muted small">(máquina ocupada)</span></button>
      <button data-action="ex-move" data-n="-1" ${i === 0 ? 'disabled' : ''}>${ic('up')} Subir</button>
      <button data-action="ex-move" data-n="1" ${i === target().exercises.length - 1 ? 'disabled' : ''}>${ic('down')} Bajar</button>
      <button data-action="ex-note">${ic('note')} ${e.note ? 'Editar nota' : 'Añadir nota'}</button>
      <button data-action="ex-history">${ic('progress')} Ver su progreso</button>
      <button class="danger-t" data-action="ex-remove">${ic('trash')} Quitar del entreno</button></div>`); },
  'ex-swap': () => pickExercise(id => { const e = target().exercises[S.exRef], n = exById(id); e.exerciseId = id; e.name = n.name; e.sets.forEach(s => { s.done = false; }); touch(); closeSheet(); rerender(); toast('Ejercicio cambiado. Las series se mantienen, revisa los kg.'); }, { title: 'Cambiar por…' }),
  'ex-move': el => { const xs = target().exercises, i = S.exRef, j = i + +el.dataset.n; if (j < 0 || j >= xs.length) return; [xs[i], xs[j]] = [xs[j], xs[i]]; touch(); closeSheet(); rerender(); },
  'ex-note': () => { const e = target().exercises[S.exRef]; openSheet(`<h2>Nota · ${esc(e.name)}</h2><label class="field"><textarea id="exNote" rows="3" placeholder="Ej. asiento en posición 4, agarre estrecho…">${esc(e.note || '')}</textarea></label><div class="sheet-actions"><button class="btn primary" data-action="ex-note-save">Guardar</button></div>`); $('#exNote').focus(); },
  'ex-note-save': () => { target().exercises[S.exRef].note = $('#exNote').value.trim(); touch(); closeSheet(); rerender(); },
  'ex-history': () => { S.progEx = target().exercises[S.exRef].exerciseId; closeSheet(); const h = exHistory(S.progEx).slice(-8).reverse();
    openSheet(`<h2>${esc(exName(S.progEx))}</h2>${h.length ? lineChart(h.slice().reverse()) + h.map(x => `<div class="row"><b>${dayLabel(x.date)}</b><span class="muted">${x.sets.map(s => `${fmtKg(num(s.weight))}×${s.reps}`).join(' · ')}</span></div>`).join('') : '<p class="muted">Sin historial todavía.</p>'}`); },
  'ex-remove': () => { const e = target().exercises[S.exRef]; const has = e.sets.some(validSet);
    const doIt = () => { target().exercises.splice(S.exRef, 1); touch(); closeSheet(); rerender(); };
    has ? confirmSheet('¿Quitar ejercicio?', `Se borrarán las series que has apuntado de ${esc(e.name)} en este entreno.`, 'Quitar', doIt) : doIt(); },
  'finish-workout': () => finishSheet(),
  'confirm-finish': () => confirmFinish(),
  'discard-workout': () => confirmSheet('¿Descartar entreno?', 'Se borrará el entreno en curso y no se guardará en el historial.', 'Descartar', () => { D().activeWorkout = null; S.rest = null; try { localStorage.removeItem(draftKey()); } catch {} save(0); go('home'); }),
  'open-workout': el => openWorkoutSheet(el.dataset.id),
  'open-cardio': el => go('cardio', { id: el.dataset.id }),
  'repeat-workout': el => { if (D().activeWorkout) { closeSheet(); return alertSheet('Ya tienes un entreno en curso', 'Termínalo o descártalo antes de empezar otro.'); }
    const w = D().workouts.find(x => x.id === el.dataset.id);
    D().activeWorkout = { id: uuid(), date: isoDate(), startedAt: new Date().toISOString(), routineId: w.routineId || null, routineName: w.routineName, exercises: w.exercises.map(e => ({ ...newExerciseEntry(e.exerciseId, e.sets.length, e.targetRepsMin, e.targetRepsMax), name: e.name })) };
    save(300); go('workout'); },
  'edit-workout': el => { S.editing = JSON.parse(JSON.stringify(D().workouts.find(x => x.id === el.dataset.id))); S.editing.exercises.forEach(e => e.sets.forEach(s => s.done = true)); go('workout'); },
  'cancel-edit': () => { S.editing = null; go('history'); },
  'save-edit': () => { const c = cleanWorkout(S.editing), i = D().workouts.findIndex(x => x.id === c.id); if (i < 0) return; if (!c.exercises.length) return alertSheet('Entreno vacío', 'Deja al menos una serie o borra el entreno desde el historial.'); D().workouts[i] = c; S.editing = null; save(0); toast('Cambios guardados.'); go('history'); },
  'delete-workout': el => confirmSheet('¿Borrar este entreno?', 'Desaparecerá del historial. (Si te equivocas, puedes recuperarlo desde Ajustes › Copias de seguridad.)', 'Borrar', async () => {
    await flush(); D().workouts = D().workouts.filter(w => w.id !== el.dataset.id); save(0); closeSheet(); rerender(); toast('Entreno borrado.'); }),
  'delete-cardio': el => confirmSheet('¿Borrar esta sesión de cardio?', '', 'Borrar', () => { D().cardio = D().cardio.filter(c => c.id !== el.dataset.id); save(0); go('history'); }),
  'cal-move': el => { const [y, m] = (S.histMonth || isoDate().slice(0, 7)).split('-').map(Number); const d = new Date(y, m - 1 + +el.dataset.n, 1); S.histMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; S.histDay = null; rerender(); },
  'cal-day': el => { S.histDay = S.histDay === el.dataset.d ? null : el.dataset.d; rerender(); },
  'hist-filter': el => { S.histFilter = el.dataset.k; rerender(); },
  'pick-progress': () => pickExercise(id => { S.progEx = id; closeSheet(); rerender(); }, { onlyUsed: true, title: 'Ver progreso de…' }),
  'prog-range': el => { S.progRange = el.dataset.k; rerender(); },
  'pick': el => S.pickerCb?.(el.dataset.id),
  'pick-create': () => { const name = $('#pickQ').value.trim(); if (!name) return; let cat = $('#pickCat').value;
    if (cat === '__new') { const n = prompt('Nombre del nuevo grupo muscular'); if (!n?.trim()) return; const c = { id: uuid(), name: n.trim() }; D().categories.push(c); cat = c.id; }
    const e = { id: uuid(), name, categoryId: cat }; D().exercises.push(e); save(); S.pickerCb?.(e.id); },
  'close-sheet': () => closeSheet(),
  'confirm-ok': async () => { const f = S.confirmCb; S.confirmCb = null; closeSheet(); await f?.(); },
  'rest-add': el => { if (S.rest) { S.rest.end += +el.dataset.s * 1000; S.rest.total = Math.max(S.rest.total, (S.rest.end - Date.now()) / 1000); } },
  'rest-stop': () => { S.rest = null; $('#restBar')?.remove(); },
  'logout': async () => { await flush(); await B.logout(); S.profile = null; S.loaded = false; S.doc = null; render(); },
  'reset-demo': () => B.resetDemo?.(), 'open-menu': () => openMenu(), 'close-menu': () => closeMenu(),
  'set-theme': el => { try { localStorage.setItem('phantom.theme', el.dataset.k); } catch {} applyTheme(); rerender(); },
  'new-exercise': () => exerciseSheet(), 'edit-exercise': el => exerciseSheet(exById(el.dataset.id)),
  'new-category': () => categorySheet(), 'edit-category': el => categorySheet(catById(el.dataset.id)),
  'new-routine': () => go('routine-edit', { draft: { id: uuid(), name: '', items: [], isNew: true } }),
  'edit-routine': el => go('routine-edit', { draft: JSON.parse(JSON.stringify(D().routines.find(r => r.id === el.dataset.id))) }),
  'dup-routine': el => { const r = JSON.parse(JSON.stringify(D().routines.find(x => x.id === el.dataset.id))); r.id = uuid(); r.name += ' (copia)'; D().routines.push(r); save(); rerender(); },
  'del-routine': el => confirmSheet('¿Borrar rutina?', 'Tus entrenos ya hechos con esta rutina se quedan en el historial.', 'Borrar', () => { D().routines = D().routines.filter(r => r.id !== el.dataset.id); save(); rerender(); }),
  'r-add': () => pickExercise(id => { S.params.draft.items.push({ exerciseId: id, sets: 3, reps: 12, repsMin: 10, repsMax: 12 }); closeSheet(); rerender(); }),
  'r-up': el => { const it = S.params.draft.items, k = +el.dataset.k; if (k > 0) [it[k - 1], it[k]] = [it[k], it[k - 1]]; rerender(); },
  'r-down': el => { const it = S.params.draft.items, k = +el.dataset.k; if (k < it.length - 1) [it[k + 1], it[k]] = [it[k], it[k + 1]]; rerender(); },
  'r-del': el => { S.params.draft.items.splice(+el.dataset.k, 1); rerender(); },
  'r-save': () => { const r = S.params.draft; r.name = $('#rName').value.trim(); if (!r.name) return toast('Ponle un nombre a la rutina.'); delete r.isNew;
    r.items.forEach(i => { i.sets = Math.min(30, Math.max(1, parseInt(i.sets) || 3)); i.repsMin = parseInt(i.repsMin) || parseInt(i.repsMax) || 10; i.repsMax = Math.max(i.repsMin, parseInt(i.repsMax) || i.repsMin); i.reps = i.repsMax; });
    const k = D().routines.findIndex(x => x.id === r.id); k < 0 ? D().routines.push(r) : D().routines[k] = r; save(); toast('Rutina guardada.'); go('routines'); },
  'export-json': () => download(`phantom-copia-${isoDate()}.json`, JSON.stringify(D(), null, 1), 'application/json'),
  'export-csv': () => { const rows = [['fecha', 'entreno', 'ejercicio', 'grupo', 'serie', 'kg', 'reps', 'calentamiento', 'dropsets', 'duracion_min']];
    sortedWorkouts().reverse().forEach(w => w.exercises.forEach(e => e.sets.filter(validSet).forEach((s, i) => rows.push([w.date, w.routineName, e.name, catById(exById(e.exerciseId)?.categoryId)?.name || '', i + 1, num(s.weight), num(s.reps), s.warmup ? 'sí' : '', (s.dropsets || []).map(d => `${d.weight}x${d.reps}`).join(' '), w.durationMin || '']))));
    download(`phantom-series-${isoDate()}.csv`, csv(rows), 'text/csv'); },
  'export-cardio': () => { const rows = [['fecha', 'tipo', 'minutos', 'km', 'intensidad', 'notas']]; D().cardio.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(c => rows.push([c.date, c.type, c.minutes, c.km ?? '', c.intensity, c.notes || ''])); download(`phantom-cardio-${isoDate()}.csv`, csv(rows), 'text/csv'); },
  'restore': el => confirmSheet('¿Restaurar esta copia?', `Tus datos volverán a como estaban en esa copia (${el.dataset.n} entrenos). La versión actual también se guarda como copia, así que puedes deshacerlo.`, 'Restaurar', async () => {
    try { await flush(); await B.restoreBackup(+el.dataset.id); await reloadFromServer(); toast('Copia restaurada.'); go('history'); } catch (e) { alertSheet('No se pudo restaurar', esc(e.message)); } }, false),
  'user-new': () => userSheet(null), 'user-edit': el => userSheet(JSON.parse(el.dataset.u)),
  'user-del': el => confirmSheet(`¿Eliminar a ${esc(el.dataset.name)}?`, 'Se borrará la cuenta y todos sus entrenamientos. No se puede deshacer.', 'Eliminar', async () => { try { await B.adminDelete(el.dataset.id); render(); } catch (e) { toast(e.message); } })
};
function exerciseSheet(e) {
  openSheet(`<h2>${e ? 'Editar ejercicio' : 'Nuevo ejercicio'}</h2><form id="exForm"><label class="field"><span>Nombre</span><input name="name" value="${esc(e?.name || '')}" required></label>
    <label class="field"><span>Grupo muscular</span><select name="cat">${D().categories.map(c => `<option value="${c.id}" ${e?.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <div class="sheet-actions">${e ? '<button type="button" class="btn ghost danger-t" id="exDel">Borrar</button>' : ''}<button class="btn primary">Guardar</button></div></form>`);
  $('#exForm').onsubmit = ev => { ev.preventDefault(); const f = new FormData(ev.target); if (!D().categories.length) return toast('Crea antes un grupo muscular.');
    if (e) { e.name = f.get('name').trim(); e.categoryId = f.get('cat'); } else D().exercises.push({ id: uuid(), name: f.get('name').trim(), categoryId: f.get('cat') });
    save(); closeSheet(); rerender(); };
  $('#exDel')?.addEventListener('click', () => confirmSheet('¿Borrar ejercicio?', 'Se quitará de tus rutinas. Los entrenos ya hechos lo conservan en el historial.', 'Borrar', () => {
    D().exercises = D().exercises.filter(x => x.id !== e.id); D().routines.forEach(r => r.items = r.items.filter(i => i.exerciseId !== e.id)); save(); rerender(); }));
}
function categorySheet(c) {
  openSheet(`<h2>${c ? 'Editar grupo' : 'Nuevo grupo muscular'}</h2><form id="catForm"><label class="field"><span>Nombre</span><input name="name" value="${esc(c?.name || '')}" required></label>
    <div class="sheet-actions">${c ? '<button type="button" class="btn ghost danger-t" id="catDel">Borrar</button>' : ''}<button class="btn primary">Guardar</button></div></form>`);
  $('#catForm').onsubmit = ev => { ev.preventDefault(); const n = new FormData(ev.target).get('name').trim(); c ? c.name = n : D().categories.push({ id: uuid(), name: n }); save(); closeSheet(); rerender(); };
  $('#catDel')?.addEventListener('click', () => { if (D().exercises.some(e => e.categoryId === c.id)) return alertSheet('No se puede borrar', 'Este grupo tiene ejercicios. Muévelos a otro grupo o bórralos primero.'); D().categories = D().categories.filter(x => x.id !== c.id); save(); closeSheet(); rerender(); });
}
const csv = rows => '﻿' + rows.map(r => r.map(v => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(';')).join('\n');
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); }

document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) { if (g.dataset.go === 'workout' && S.editing && S.view !== 'workout') S.editing = null; return go(g.dataset.go); }
  const a = e.target.closest('[data-action]'); if (a && !a.disabled && A[a.dataset.action]) { if (a.classList.contains('sheet-bg') && e.target !== a) return; A[a.dataset.action](a, e); }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.set) { const r = t.closest('.set'), s = target().exercises[r.dataset.ei].sets[r.dataset.si]; s[t.dataset.set] = t.value.replace(',', '.'); updateSummary(); touch(); }
  else if (t.dataset.drop) { const r = t.closest('.set'), d = target().exercises[r.dataset.ei].sets[r.dataset.si].dropsets[r.dataset.di]; d[t.dataset.drop] = t.value.replace(',', '.'); updateSummary(); touch(); }
  else if (t.dataset.wfield) { target()[t.dataset.wfield] = t.value; touch(); }
  else if (t.dataset.r) { S.params.draft.items[t.closest('.r-edit').dataset.k][t.dataset.r] = t.value; }
  else if (t.id === 'histQ') { S.histQuery = t.value; S.histDay = null; const pos = t.selectionStart; rerender(); const n = $('#histQ'); n.focus(); n.setSelectionRange(pos, pos); }
  else if (t.id === 'exQ') { S.params.q = t.value; const pos = t.selectionStart; rerender(); const n = $('#exQ'); n.focus(); n.setSelectionRange(pos, pos); }
  else if (t.id === 'restSec') { D().settings.restSeconds = Math.max(0, parseInt(t.value) || 0); save(); }
  else if (t.form?.id === 'cardioForm') { const f = new FormData(t.form); const p = pace({ minutes: f.get('minutes'), km: f.get('km') }); $('#paceOut').textContent = p ? 'Ritmo: ' + p : ''; }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.name === 'type' && t.form?.id === 'cardioForm') t.form.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.querySelector('input').checked));
  if (t.id === 'pickCat' && t.value === '__new') {}
});
document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.id === 'cardioForm') { e.preventDefault(); const d = new FormData(f), id = S.params.id;
    const c = { id: id || uuid(), date: d.get('date'), type: d.get('type') || 'Otro', minutes: parseInt(d.get('minutes')) || 0, km: num(d.get('km')) > 0 ? num(d.get('km')) : null, intensity: d.get('intensity'), notes: d.get('notes').trim() };
    if (!c.minutes) return toast('Indica los minutos.');
    const k = D().cardio.findIndex(x => x.id === id); k < 0 ? D().cardio.unshift(c) : D().cardio[k] = c; save(0); toast('Cardio guardado.'); go(id ? 'history' : 'home'); }
  if (f.id === 'nameForm') { e.preventDefault(); try { S.profile = { ...S.profile, ...(await B.updateUsername(new FormData(f).get('username'))) }; $('#accMsg').textContent = 'Nombre actualizado.'; } catch (err) { $('#accMsg').textContent = err.message; } }
  if (f.id === 'passForm') { e.preventDefault(); const d = new FormData(f); try { await B.changePassword(d.get('cur'), d.get('new')); f.reset(); $('#accMsg').textContent = 'Contraseña actualizada.'; } catch (err) { $('#accMsg').textContent = err.message; } }
});

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
init();
