/* Modo DEMO: se activa abriendo la web con ?demo (por ejemplo .../index.html?demo).
   No se conecta a Supabase: todo se guarda en este navegador con datos de ejemplo.
   Sirve para probar cambios de código sin tocar nunca los datos reales. */
(() => {
  if (!new URLSearchParams(location.search).has('demo')) return;
  const KEY = 'phantom.demo.v2';
  const uuid = () => crypto.randomUUID();
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  function seed() {
    const cat = n => ({ id: uuid(), name: n });
    const cats = ['Pecho', 'Espalda', 'Pierna', 'Hombros', 'Bíceps', 'Tríceps', 'Abdominales'].map(cat);
    const C = Object.fromEntries(cats.map(c => [c.name, c.id]));
    const ex = (name, c) => ({ id: uuid(), name, categoryId: C[c] });
    const exs = [ex('Press banca', 'Pecho'), ex('Press inclinado con mancuernas', 'Pecho'), ex('Aperturas en polea', 'Pecho'),
      ex('Jalón al pecho', 'Espalda'), ex('Remo en máquina', 'Espalda'), ex('Remo con barra', 'Espalda'),
      ex('Sentadilla', 'Pierna'), ex('Prensa', 'Pierna'), ex('Curl femoral', 'Pierna'), ex('Peso muerto rumano', 'Pierna'),
      ex('Press militar', 'Hombros'), ex('Elevaciones laterales', 'Hombros'),
      ex('Curl con barra', 'Bíceps'), ex('Curl martillo', 'Bíceps'), ex('Extensión en polea', 'Tríceps'), ex('Fondos', 'Tríceps'), ex('Plancha', 'Abdominales')];
    const E = Object.fromEntries(exs.map(e => [e.name, e]));
    const item = (n, sets, min, max) => ({ exerciseId: E[n].id, sets, reps: max, repsMin: min, repsMax: max });
    const routines = [
      { id: uuid(), name: 'Pecho y espalda', items: [item('Press banca', 3, 8, 10), item('Jalón al pecho', 3, 8, 12), item('Press inclinado con mancuernas', 3, 10, 12), item('Remo en máquina', 3, 10, 12)] },
      { id: uuid(), name: 'Pierna', items: [item('Sentadilla', 4, 6, 8), item('Prensa', 3, 10, 12), item('Curl femoral', 3, 10, 12), item('Peso muerto rumano', 3, 8, 10)] },
      { id: uuid(), name: 'Brazos y hombros', items: [item('Press militar', 3, 8, 10), item('Elevaciones laterales', 3, 12, 15), item('Curl con barra', 3, 8, 12), item('Extensión en polea', 3, 10, 12)] }
    ];
    const base = { 'Press banca': 60, 'Jalón al pecho': 60, 'Press inclinado con mancuernas': 22.5, 'Remo en máquina': 50, 'Sentadilla': 70, 'Prensa': 140, 'Curl femoral': 40, 'Peso muerto rumano': 60, 'Press militar': 35, 'Elevaciones laterales': 8, 'Curl con barra': 25, 'Extensión en polea': 25 };
    const workouts = [], cardio = [];
    const today = new Date();
    for (let d = 42; d >= 1; d--) {
      const day = new Date(today); day.setDate(today.getDate() - d);
      const dow = day.getDay();
      const r = { 1: routines[0], 2: routines[1], 4: routines[2], 5: routines[0] }[dow];
      const prog = (42 - d) / 42;
      if (r) {
        workouts.unshift({
          id: uuid(), date: iso(day), routineId: r.id, routineName: r.name, durationMin: 55 + (d % 4) * 5,
          exercises: r.items.map(it => {
            const w = Math.round((base[E_name(it.exerciseId)] * (1 + prog * 0.08)) / 2.5) * 2.5;
            return { exerciseId: it.exerciseId, name: E_name(it.exerciseId), targetSets: it.sets, targetReps: it.reps, targetRepsMin: it.repsMin, targetRepsMax: it.repsMax,
              sets: Array.from({ length: it.sets }, (_, i) => ({ reps: String(it.repsMax - i - (d % 2)), weight: String(w), dropsets: [] })) };
          })
        });
      }
      if (dow === 3 || dow === 6) cardio.unshift({ id: uuid(), date: iso(day), type: dow === 3 ? 'Cinta' : 'Correr exterior', minutes: dow === 3 ? 25 : 30 + Math.round(prog * 10), km: dow === 3 ? 3.5 : +(4 + prog * 1.5).toFixed(1), intensity: 'Moderada', notes: '' });
      if (dow === 0 && d < 20) cardio.unshift({ id: uuid(), date: iso(day), type: 'Fútbol', minutes: 70, km: null, intensity: 'Intensa', notes: '' });
    }
    function E_name(id) { return exs.find(e => e.id === id).name; }
    return { categories: cats, exercises: exs, routines, workouts, cardio, activeWorkout: null, settings: { restSeconds: 90 } };
  }

  const read = () => JSON.parse(localStorage.getItem(KEY) || 'null');
  const write = st => localStorage.setItem(KEY, JSON.stringify(st));
  if (!read()) write({ doc: seed(), updatedAt: new Date().toISOString(), backups: [], logged: false });
  const wait = (v, ms = 120) => new Promise(r => setTimeout(() => r(structuredClone(v)), ms));
  const err = (m, code) => { const e = new Error(m); e.code = code; return e; };

  window.backend = {
    demo: true,
    hasSession: () => read().logged,
    async login() { const st = read(); st.logged = true; write(st); return wait({ id: 'demo', username: 'demo', role: 'Administrador' }); },
    async logout() { const st = read(); st.logged = false; write(st); },
    async me() { if (!read().logged) throw err('Sin sesión', 'AUTH'); return { id: 'demo', username: 'demo', role: 'Administrador' }; },
    async load() { const st = read(); return wait({ doc: st.doc, updatedAt: st.updatedAt }); },
    async save(doc, expected, allowShrink) {
      const st = read();
      if (expected && expected !== st.updatedAt) throw err('CONFLICT: los datos cambiaron en otro dispositivo', 'CONFLICT');
      if (!allowShrink && doc.workouts.length < st.doc.workouts.length - 1) throw err(`SAFETY: guardado bloqueado, borraría ${st.doc.workouts.length - doc.workouts.length} entrenamientos`, 'SAFETY');
      st.backups.unshift({ id: Date.now(), reason: 'auto', workouts_count: st.doc.workouts.length, created_at: st.updatedAt, document: st.doc });
      st.backups = st.backups.slice(0, 20);
      st.doc = doc; st.updatedAt = new Date().toISOString(); write(st);
      return wait(st.updatedAt);
    },
    async listBackups() { return wait(read().backups.map(({ document, ...b }) => b)); },
    async restoreBackup(id) { const st = read(); const b = st.backups.find(x => x.id === id); if (!b) throw new Error('Copia no encontrada'); return this.save(b.document, null, true); },
    async updateUsername(username) { return wait({ id: 'demo', username, role: 'Administrador' }); },
    async changePassword() { return wait({ ok: true }); },
    async adminList() { return wait([{ id: 'demo', username: 'demo', role: 'Administrador' }]); },
    async adminCreate() { throw new Error('No disponible en modo demo'); },
    async adminUpdate() { throw new Error('No disponible en modo demo'); },
    async adminDelete() { throw new Error('No disponible en modo demo'); },
    resetDemo() { localStorage.removeItem(KEY); location.reload(); }
  };
})();
