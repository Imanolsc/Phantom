/* Phantom · conexión con Supabase.
   Los datos viven en Postgres. localStorage solo guarda la sesión y un borrador
   del entrenamiento en curso (por si se corta la conexión).
   El servidor bloquea guardados que borren muchos entrenamientos de golpe y
   guarda una copia de la versión anterior en cada cambio (tabla workspace_backups). */
(() => {
  const cfg = window.FUERZA_SUPABASE || {};
  const sessionKey = 'fuerza.supabase.session.v1';
  const base = () => cfg.url.replace(/\/$/, '');
  const fnBase = () => cfg.functionsUrl || `${base()}/functions/v1`;
  const getSession = () => { try { return JSON.parse(localStorage.getItem(sessionKey) || 'null'); } catch { return null; } };
  const putSession = s => s ? localStorage.setItem(sessionKey, JSON.stringify(s)) : localStorage.removeItem(sessionKey);
  const usernameEmail = u => `u-${btoa(u.toLowerCase()).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}@accounts.fuerza.app`;

  function tagError(message, status) {
    const e = new Error(message); e.status = status;
    if (/^SAFETY/.test(message)) e.code = 'SAFETY';
    else if (/^CONFLICT/.test(message)) e.code = 'CONFLICT';
    return e;
  }

  async function request(url, { method = 'GET', body, auth = true, keepalive = false } = {}) {
    if (!cfg.url || !cfg.publicKey) throw new Error('Falta configurar supabase-config.js');
    const s = getSession();
    const headers = { apikey: cfg.publicKey };
    if (auth && s?.access_token) headers.Authorization = `Bearer ${s.access_token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, { method, headers, keepalive, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw tagError(data?.msg || data?.message || data?.error_description || data?.error || `Error ${res.status}`, res.status);
    return data;
  }

  async function refresh() {
    const s = getSession(); if (!s?.refresh_token) return false;
    try { putSession(await request(`${base()}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', body: { refresh_token: s.refresh_token }, auth: false })); return true; }
    catch { putSession(null); return false; }
  }

  // Reintenta una vez si el token caducó
  async function call(url, opts) {
    try { return await request(url, opts); }
    catch (e) {
      if (e.status === 401 && await refresh()) return request(url, opts);
      if (e.status === 401) { putSession(null); e.code = 'AUTH'; }
      throw e;
    }
  }
  const rest = (path, opts) => call(`${base()}/rest/v1/${path}`, opts);
  const fn = (name, opts) => call(`${fnBase()}/${name}`, opts);

  window.backend = {
    demo: false,
    hasSession: () => !!getSession(),
    async login(username, password) {
      putSession(await request(`${base()}/auth/v1/token?grant_type=password`, { method: 'POST', body: { email: usernameEmail(username), password }, auth: false }));
      return this.me();
    },
    async logout() { try { await request(`${base()}/auth/v1/logout`, { method: 'POST' }); } catch {} putSession(null); },
    async me() { const r = await rest('profiles?select=id,username,role&limit=1'); if (!r?.[0]) throw tagError('Perfil no encontrado', 401); return r[0]; },
    // Devuelve { doc, updatedAt }. Lanza error si no puede leer: nunca devuelve un espacio vacío inventado.
    async load() {
      const r = await rest('user_workspaces?select=document,updated_at&limit=1');
      if (!Array.isArray(r)) throw new Error('Respuesta no válida del servidor');
      if (!r[0]) return { doc: null, updatedAt: null };
      return { doc: r[0].document, updatedAt: r[0].updated_at };
    },
    async save(doc, expectedUpdatedAt, allowShrink = false, keepalive = false) {
      return rest('rpc/save_workspace', { method: 'POST', keepalive, body: { p_document: doc, p_expected_updated_at: expectedUpdatedAt || null, p_allow_shrink: allowShrink } });
    },
    listBackups: () => rest('rpc/list_workspace_backups', { method: 'POST', body: {} }),
    restoreBackup: id => rest('rpc/restore_workspace_backup', { method: 'POST', body: { p_backup_id: id } }),
    updateUsername: username => fn('manage-users', { method: 'PUT', body: { action: 'update-self', username } }),
    changePassword: (currentPassword, newPassword) => fn('manage-users', { method: 'PUT', body: { action: 'change-own-password', currentPassword, newPassword } }),
    adminList: () => fn('manage-users', { method: 'GET' }),
    adminCreate: b => fn('manage-users', { method: 'POST', body: { action: 'create-user', ...b } }),
    adminUpdate: (id, b) => fn('manage-users', { method: 'PUT', body: { action: 'update-user', id, ...b } }),
    adminDelete: id => fn(`manage-users?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
  };
})();
