// ============================================================================
// 0. CONFIGURAZIONE SUPABASE (INSERISCI QUI LE TUE CHIAVI PUBBLICHE PER GITHUB)
// ============================================================================
const DEFAULT_SUPABASE_URL = '';
const DEFAULT_SUPABASE_ANON_KEY = '';
const SA_CFG_STORAGE_KEY = 'iltuocatalogo_sa_supabase_cfg_v1';

let sbClient = null;
let currentSuperAdminSession = null;
let isLoggingInSuperAdmin = false;

// Stato locale popolato da Supabase
const state = {
  agencies: [],
  catalogs: [],
  products: [],
  profiles: [],
  orders: [],
  events: []
};

let activeTab = 'agencies';
let agencySearchQuery = '';
let selectedAgencyIdForEdit = null;
let selectedCatalogIdForEdit = null;
let staffSearchQuery = '';
let pendingDeleteTarget = null;
let editingAccountId = null;

// ============================================================================
// 1. HELPER UI, SICUREZZA DOPPIO INVIO & TRADUZIONE ERRORI
// ============================================================================
function showToast(message) {
  const toast = document.getElementById('toast-box');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add('hidden'), 2800);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function runGuardedAction(buttonEl, asyncFn, loadingLabel = 'Salvataggio...') {
  if (buttonEl && buttonEl.dataset.submitting === 'true') return null;

  const originalText = buttonEl ? buttonEl.textContent : '';
  if (buttonEl) {
    buttonEl.dataset.submitting = 'true';
    buttonEl.disabled = true;
    buttonEl.textContent = loadingLabel;
  }

  try {
    return await asyncFn();
  } finally {
    if (buttonEl) {
      buttonEl.dataset.submitting = 'false';
      buttonEl.disabled = false;
      buttonEl.textContent = originalText;
    }
  }
}

function mapSupabaseErrorToItalian(error) {
  if (!error) return 'Errore imprevisto.';
  const msg = (error.message || '').toLowerCase();
  if (msg.includes('invalid login credentials')) return 'Email o password non corretti.';
  if (msg.includes('too many requests')) return 'Troppi tentativi ravvicinati. Attendi qualche minuto.';
  if (error.code === '42501') return 'Permesso negato dalle policy RLS (verifica permessi super_admin).';
  if (error.code === '23505') return 'Esiste già un record con questi dati univoci.';
  if (error.code === '23503') return 'Impossibile completare: esistono record collegati a questo elemento.';
  return `Errore database: ${error.message}`;
}

// ============================================================================
// 2. INIZIALIZZAZIONE SUPABASE & AUTH RISERVATO SUPER_ADMIN
// ============================================================================
function getSupabaseCredentials() {
  if (DEFAULT_SUPABASE_URL && DEFAULT_SUPABASE_ANON_KEY) {
    return { url: DEFAULT_SUPABASE_URL.trim(), anonKey: DEFAULT_SUPABASE_ANON_KEY.trim() };
  }
  try {
    const raw = localStorage.getItem(SA_CFG_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return { url: '', anonKey: '' };
}

function initSupabaseClient() {
  const { url, anonKey } = getSupabaseCredentials();
  const urlInput = document.getElementById('cfg-supabase-url');
  const anonInput = document.getElementById('cfg-supabase-anon');
  if (urlInput && url) urlInput.value = url;
  if (anonInput && anonKey) anonInput.value = anonKey;

  if (!url || !anonKey || !window.supabase) {
    const details = document.getElementById('sa-supabase-config-box');
    if (details) details.open = true;
    sbClient = null;
    return null;
  }
  sbClient = window.supabase.createClient(url, anonKey);
  return sbClient;
}

function saveSupabaseRuntimeConfig() {
  const url = document.getElementById('cfg-supabase-url').value.trim();
  const anonKey = document.getElementById('cfg-supabase-anon').value.trim();
  if (!url || !anonKey) {
    showToast('Inserisci sia Project URL che Public Anon Key');
    return;
  }
  localStorage.setItem(SA_CFG_STORAGE_KEY, JSON.stringify({ url, anonKey }));
  initSupabaseClient();
  showToast('Configurazione Supabase salvata');
}

async function verifySuperAdminProfile(user) {
  if (!user || !sbClient) return null;

  const { data: profile, error } = await sbClient
    .from('profiles')
    .select('id, agency_id, full_name, email, role, is_active')
    .eq('id', user.id)
    .single();

  if (error || !profile) {
    await sbClient.auth.signOut();
    throw new Error('Profilo non trovato in public.profiles.');
  }

  if (profile.role !== 'super_admin') {
    await sbClient.auth.signOut();
    throw new Error('Accesso negato: questo link privato è riservato esclusivamente al ruolo super_admin.');
  }

  if (!profile.is_active) {
    await sbClient.auth.signOut();
    throw new Error('Account super_admin disattivato (is_active = false).');
  }

  return profile;
}

async function handleSuperAdminLogin(event) {
  event.preventDefault();
  if (isLoggingInSuperAdmin) return;

  const errBox = document.getElementById('sa-login-error');
  errBox.classList.add('hidden');

  if (!sbClient && !initSupabaseClient()) {
    errBox.textContent = 'Configura prima Project URL e Public Anon Key di Supabase qui sotto.';
    errBox.classList.remove('hidden');
    return;
  }

  const email = document.getElementById('sa-login-email').value.trim();
  const password = document.getElementById('sa-login-password').value;
  const btn = document.getElementById('btn-sa-login');

  isLoggingInSuperAdmin = true;
  btn.disabled = true;
  btn.textContent = 'Verifica credenziali e profilo...';

  try {
    const { data, error } = await sbClient.auth.signInWithPassword({ email, password });
    if (error) throw new Error(mapSupabaseErrorToItalian(error));

    const profile = await verifySuperAdminProfile(data.user);
    currentSuperAdminSession = profile;

    document.getElementById('sa-session-email-badge').textContent = `Link Privato • ${profile.email}`;
    document.getElementById('sa-auth-gate').classList.add('hidden');
    document.getElementById('sa-console-shell').classList.remove('hidden');

    await refreshAllFromSupabase();
    switchTab('agencies');
    showToast('Accesso eseguito nella console privata Super Admin');
  } catch (err) {
    errBox.textContent = err.message || 'Errore durante l’accesso.';
    errBox.classList.remove('hidden');
  } finally {
    isLoggingInSuperAdmin = false;
    btn.disabled = false;
    btn.textContent = 'Accedi alla Console Privata';
  }
}

async function logoutSuperAdminConsole() {
  if (sbClient) {
    await sbClient.auth.signOut().catch(() => {});
  }
  currentSuperAdminSession = null;
  selectedAgencyIdForEdit = null;
  selectedCatalogIdForEdit = null;
  document.getElementById('sa-login-password').value = '';
  document.getElementById('sa-login-error').classList.add('hidden');
  document.getElementById('sa-console-shell').classList.add('hidden');
  document.getElementById('sa-auth-gate').classList.remove('hidden');
  showToast('Console privata disconnessa');
}

// ============================================================================
// 3. LETTURA DATI GLOBALI DA SUPABASE
// ============================================================================
async function refreshAllFromSupabase(btnEl = null) {
  if (!sbClient) return;

  await runGuardedAction(btnEl, async () => {
    const [resAg, resCat, resProd, resProf, resOrd, resLogs] = await Promise.all([
      sbClient.from('agencies').select('*').order('created_at', { ascending: false }),
      sbClient.from('catalogs').select('*').order('created_at', { ascending: false }),
      sbClient.from('products').select('*').order('sort_order', { ascending: true }),
      sbClient.from('profiles').select('*').order('created_at', { ascending: false }),
      sbClient.from('orders').select('*').order('created_at', { ascending: false }),
      sbClient.from('system_logs').select('*').order('created_at', { ascending: false }).limit(1000)
    ]);

    const firstErr = resAg.error || resCat.error || resProd.error || resProf.error || resOrd.error || resLogs.error;
    if (firstErr) {
      showToast(mapSupabaseErrorToItalian(firstErr));
      return;
    }

    state.agencies = resAg.data || [];
    state.catalogs = resCat.data || [];
    state.products = resProd.data || [];
    state.profiles = resProf.data || [];
    state.orders = resOrd.data || [];
    state.events = (resLogs.data || []).map((l) => ({
      id: l.id,
      type: l.event_type,
      agency_id: l.agency_id,
      anonymous: !l.user_id,
      created_at: l.created_at
    }));

    renderActiveTab();
  }, 'Caricamento...');
}

// ============================================================================
// 4. NAVIGAZIONE TAB
// ============================================================================
function switchTab(tabName) {
  activeTab = tabName;
  if (tabName !== 'agencies') {
    selectedAgencyIdForEdit = null;
    selectedCatalogIdForEdit = null;
  }
  ['agencies', 'staff', 'stats'].forEach((t) => {
    document.getElementById(`panel-${t}`).classList.toggle('hidden', t !== tabName);
  });
  document.querySelectorAll('.sa-tab-btn').forEach((btn) => {
    const isCurrent = btn.dataset.tab === tabName;
    btn.className = isCurrent
      ? 'sa-tab-btn py-2.5 px-3 rounded-xl text-xs font-extrabold transition bg-white text-ios-ink shadow-2xs'
      : 'sa-tab-btn py-2.5 px-3 rounded-xl text-xs font-extrabold transition text-ios-muted hover:text-ios-ink';
  });
  renderActiveTab();
}

function renderActiveTab() {
  if (activeTab === 'agencies') renderAgenciesSection();
  if (activeTab === 'staff') renderStaffSection();
  if (activeTab === 'stats') renderStatsSection();
}

// ============================================================================
// 5. SEZIONE AGENZIE (CERCA + MODIFICA / BLOCCA / CANCELLA -> CATALOGHI -> PRODOTTI)
// ============================================================================
function renderAgenciesSection() {
  const container = document.getElementById('panel-agencies');

  if (selectedAgencyIdForEdit && selectedCatalogIdForEdit) {
    renderCatalogProductsDrilldown(container);
    return;
  }
  if (selectedAgencyIdForEdit) {
    renderAgencyEditDrilldown(container);
    return;
  }

  const q = agencySearchQuery.trim().toLowerCase();
  const filtered = state.agencies.filter(
    (ag) =>
      !q ||
      (ag.name || '').toLowerCase().includes(q) ||
      (ag.contact_email || '').toLowerCase().includes(q)
  );

  container.innerHTML = `
    <div class="bg-white rounded-3xl border border-ios-sep p-4 space-y-3 shadow-2xs">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 class="text-base font-black text-ios-ink">Account Agenzia</h2>
          <p class="text-xs text-ios-muted">Cerca un'agenzia e gestisci profilo, cataloghi, blocco o cancellazione</p>
        </div>
        <span class="text-xs font-extrabold bg-ios-bg px-3 py-1 rounded-full text-ios-ink self-start sm:self-auto">
          ${filtered.length} ${filtered.length === 1 ? 'agenzia' : 'agenzie'}
        </span>
      </div>

      <input
        type="text"
        value="${escapeHtml(agencySearchQuery)}"
        oninput="agencySearchQuery = this.value; renderAgenciesSection()"
        placeholder="Cerca agenzia per nome o email..."
        class="w-full text-xs bg-ios-bg border border-ios-hairline rounded-2xl px-3.5 py-2.5 focus:outline-none focus:border-ios-blue"
      />
    </div>

    <div class="space-y-2.5">
      ${filtered.length ? filtered.map((ag) => {
        const isBlocked = ag.status === 'suspended';
        const agCatalogsCount = state.catalogs.filter((c) => c.agency_id === ag.id).length;
        const statusBadge = isBlocked
          ? '<span class="text-[11px] font-extrabold bg-red-50 text-ios-red px-2.5 py-0.5 rounded-full border border-red-200">Bloccata (suspended)</span>'
          : ag.status === 'trial'
            ? '<span class="text-[11px] font-extrabold bg-amber-50 text-amber-900 px-2.5 py-0.5 rounded-full border border-amber-200">Prova (trial)</span>'
            : '<span class="text-[11px] font-extrabold bg-emerald-50 text-ios-greenDark px-2.5 py-0.5 rounded-full border border-emerald-200">Attiva (active)</span>';

        return `
          <div class="bg-white rounded-3xl border border-ios-sep p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <h3 class="text-sm font-black text-ios-ink truncate">${escapeHtml(ag.name)}</h3>
                ${statusBadge}
              </div>
              <div class="text-xs text-ios-muted truncate">
                ${escapeHtml(ag.contact_email || '—')} • ${agCatalogsCount} cataloghi creati • Max agenti: ${ag.max_agents ?? 0}
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onclick="openAgencyEditView('${ag.id}')"
                class="px-3.5 py-2 rounded-xl bg-ios-blue hover:bg-ios-blueDark text-white text-xs font-extrabold transition"
              >
                Modifica
              </button>
              <button
                type="button"
                onclick="toggleAgencyBlock('${ag.id}', this)"
                class="px-3.5 py-2 rounded-xl text-xs font-extrabold border transition ${
                  isBlocked
                    ? 'bg-emerald-50 text-ios-greenDark border-emerald-200 hover:bg-emerald-100'
                    : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                }"
              >
                ${isBlocked ? 'Sblocca' : 'Blocca'}
              </button>
              <button
                type="button"
                onclick="openDeleteConfirmModal('agency', '${ag.id}', '${escapeHtml(ag.name)}')"
                class="px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-ios-red border border-red-200 text-xs font-extrabold transition"
              >
                Cancella
              </button>
            </div>
          </div>
        `;
      }).join('') : '<div class="bg-white rounded-3xl border border-ios-sep p-6 text-center text-xs text-ios-muted">Nessuna agenzia trovata con questo filtro.</div>'}
    </div>
  `;
}

function openAgencyEditView(agencyId) {
  selectedAgencyIdForEdit = agencyId;
  selectedCatalogIdForEdit = null;
  renderAgenciesSection();
}

function renderAgencyEditDrilldown(container) {
  const ag = state.agencies.find((a) => a.id === selectedAgencyIdForEdit);
  if (!ag) {
    selectedAgencyIdForEdit = null;
    renderAgenciesSection();
    return;
  }

  const agCatalogs = state.catalogs.filter((c) => c.agency_id === ag.id);

  container.innerHTML = `
    <div class="flex items-center justify-between gap-2">
      <button
        type="button"
        onclick="selectedAgencyIdForEdit = null; renderAgenciesSection()"
        class="text-xs font-extrabold text-ios-blue bg-white border border-ios-sep px-3.5 py-2 rounded-2xl"
      >
        ← Torna all'elenco Agenzie
      </button>
      <span class="text-xs font-bold text-ios-muted">Modifica Agenzia &amp; Cataloghi</span>
    </div>

    <!-- Dati Base Agenzia -->
    <form onsubmit="saveAgencyBasicForm(event, '${ag.id}')" class="bg-white rounded-3xl border border-ios-sep p-4 sm:p-5 space-y-3 shadow-2xs">
      <div class="flex items-center justify-between">
        <h2 class="text-base font-black text-ios-ink">Dati Base: ${escapeHtml(ag.name)}</h2>
        <span class="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-ios-bg">Stato: ${ag.status}</span>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div>
          <label class="block font-bold text-ios-ink mb-1">Nome Agenzia *</label>
          <input id="edit-ag-name" type="text" required value="${escapeHtml(ag.name)}" class="w-full bg-ios-bg border border-ios-hairline rounded-xl px-3 py-2" />
        </div>
        <div>
          <label class="block font-bold text-ios-ink mb-1">Email Contatto *</label>
          <input id="edit-ag-email" type="email" required value="${escapeHtml(ag.contact_email || '')}" class="w-full bg-ios-bg border border-ios-hairline rounded-xl px-3 py-2" />
        </div>
        <div>
          <label class="block font-bold text-ios-ink mb-1">Stato Account</label>
          <select id="edit-ag-status" class="w-full bg-ios-bg border border-ios-hairline rounded-xl px-3 py-2 font-bold">
            <option value="active" ${ag.status === 'active' ? 'selected' : ''}>active</option>
            <option value="trial" ${ag.status === 'trial' ? 'selected' : ''}>trial</option>
            <option value="suspended" ${ag.status === 'suspended' ? 'selected' : ''}>suspended (bloccata)</option>
          </select>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="block font-bold text-ios-ink mb-1">Max Agenti</label>
            <input id="edit-ag-max-agents" type="number" min="0" value="${ag.max_agents ?? 0}" class="w-full bg-ios-bg border border-ios-hairline rounded-xl px-3 py-2" />
          </div>
          <div>
            <label class="block font-bold text-ios-ink mb-1">Max Cataloghi</label>
            <input id="edit-ag-max-catalogs" type="number" min="0" value="${ag.max_catalogs ?? 0}" class="w-full bg-ios-bg border border-ios-hairline rounded-xl px-3 py-2" />
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <label class="inline-flex items-center gap-2 text-xs font-bold text-ios-ink cursor-pointer">
          <input id="edit-ag-can-order" type="checkbox" ${ag.can_order_default ? 'checked' : ''} class="w-4 h-4 accent-ios-blue" />
          <span>Ordini abilitati di default</span>
        </label>
        <button id="btn-save-agency" type="submit" class="px-4 py-2 rounded-xl bg-ios-blue hover:bg-ios-blueDark text-white text-xs font-extrabold">
          Salva Dati Agenzia
        </button>
      </div>
    </form>

    <!-- Cataloghi Creati dall'Agenzia -->
    <div class="bg-white rounded-3xl border border-ios-sep p-4 sm:p-5 space-y-3 shadow-2xs">
      <div class="flex items-center justify-between">
        <div>
          <h3 class="text-sm font-black text-ios-ink">Cataloghi Creati dall'Agenzia</h3>
          <p class="text-[11px] text-ios-muted">Premi Modifica su un catalogo per gestire, bloccare o cancellare i singoli prodotti</p>
        </div>
        <span class="text-xs font-extrabold bg-blue-50 text-ios-blue px-2.5 py-1 rounded-full">${agCatalogs.length} cataloghi</span>
      </div>

      <div class="space-y-2">
        ${agCatalogs.length ? agCatalogs.map((cat) => {
          const prodsCount = state.products.filter((p) => p.catalog_id === cat.id).length;
          return `
            <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-ios-bg border border-ios-sep text-xs">
              <div class="min-w-0">
                <div class="font-black text-ios-ink truncate">${escapeHtml(cat.title)}</div>
                <div class="text-[11px] text-ios-muted">
                  Settore: <strong>${escapeHtml(cat.sector_category || '—')}</strong> • ${prodsCount} prodotti • ${cat.is_published ? 'Pubblicato' : 'Bozza'}
                </div>
              </div>
              <button
                type="button"
                onclick="openCatalogProductsView('${cat.id}')"
                class="px-3.5 py-2 rounded-xl bg-white hover:bg-blue-50 text-ios-blue font-extrabold text-xs border border-ios-hairline shrink-0"
              >
                Modifica
              </button>
            </div>
          `;
        }).join('') : '<div class="text-xs text-ios-muted py-3 text-center">Questa agenzia non ha ancora creato cataloghi.</div>'}
      </div>
    </div>
  `;
}

async function saveAgencyBasicForm(event, agencyId) {
  event.preventDefault();
  if (!sbClient) return;

  const btn = document.getElementById('btn-save-agency');
  const patch = {
    name: document.getElementById('edit-ag-name').value.trim(),
    contact_email: document.getElementById('edit-ag-email').value.trim(),
    status: document.getElementById('edit-ag-status').value,
    max_agents: Number(document.getElementById('edit-ag-max-agents').value || 0),
    max_catalogs: Number(document.getElementById('edit-ag-max-catalogs').value || 0),
    can_order_default: document.getElementById('edit-ag-can-order').checked
  };

  await runGuardedAction(btn, async () => {
    const { error } = await sbClient.from('agencies').update(patch).eq('id', agencyId);
    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }
    await refreshAllFromSupabase();
    showToast('Dati agenzia aggiornati su Supabase');
  });
}

async function toggleAgencyBlock(agencyId, btnEl) {
  const ag = state.agencies.find((a) => a.id === agencyId);
  if (!ag || !sbClient) return;
  const nextStatus = ag.status === 'suspended' ? 'active' : 'suspended';

  await runGuardedAction(btnEl, async () => {
    const { error } = await sbClient.from('agencies').update({ status: nextStatus }).eq('id', agencyId);
    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }
    await refreshAllFromSupabase();
    showToast(nextStatus === 'suspended' ? 'Agenzia bloccata' : 'Agenzia sbloccata');
  }, 'Attendere...');
}

function openCatalogProductsView(catalogId) {
  selectedCatalogIdForEdit = catalogId;
  renderAgenciesSection();
}

function renderCatalogProductsDrilldown(container) {
  const ag = state.agencies.find((a) => a.id === selectedAgencyIdForEdit);
  const cat = state.catalogs.find((c) => c.id === selectedCatalogIdForEdit);
  if (!ag || !cat) {
    selectedCatalogIdForEdit = null;
    renderAgenciesSection();
    return;
  }

  const catProducts = state.products.filter((p) => p.catalog_id === cat.id);

  container.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <button
        type="button"
        onclick="selectedCatalogIdForEdit = null; renderAgenciesSection()"
        class="text-xs font-extrabold text-ios-blue bg-white border border-ios-sep px-3.5 py-2 rounded-2xl"
      >
        ← Torna ai Cataloghi di ${escapeHtml(ag.name)}
      </button>
      <span class="text-xs font-bold text-ios-muted">Catalogo: <strong class="text-ios-ink">${escapeHtml(cat.title)}</strong></span>
    </div>

    <div class="bg-white rounded-3xl border border-ios-sep p-4 sm:p-5 space-y-3 shadow-2xs">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-base font-black text-ios-ink">Prodotti in "${escapeHtml(cat.title)}"</h2>
          <p class="text-xs text-ios-muted">Modifica i dettagli del singolo prodotto, bloccalo o cancellalo</p>
        </div>
        <span class="text-xs font-extrabold bg-ios-bg px-3 py-1 rounded-full">${catProducts.length} prodotti</span>
      </div>

      <div class="space-y-3">
        ${catProducts.length ? catProducts.map((prod) => {
          const isBlocked = !prod.order_enabled;
          return `
            <form onsubmit="saveProductEditForm(event, '${prod.id}')" class="p-3.5 rounded-2xl bg-ios-bg border border-ios-sep space-y-2.5 text-xs">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class="font-black text-ios-ink text-sm">${escapeHtml(prod.title)}</span>
                  <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                    isBlocked ? 'bg-red-50 text-ios-red border border-red-200' : 'bg-emerald-50 text-ios-greenDark border border-emerald-200'
                  }">
                    ${isBlocked ? 'Bloccato' : 'Attivo'}
                  </span>
                </div>

                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    onclick="toggleProductBlock('${prod.id}', this)"
                    class="px-3 py-1.5 rounded-xl font-extrabold border transition ${
                      isBlocked
                        ? 'bg-emerald-50 text-ios-greenDark border-emerald-200'
                        : 'bg-amber-50 text-amber-900 border-amber-200'
                    }"
                  >
                    ${isBlocked ? 'Sblocca' : 'Blocca'}
                  </button>
                  <button
                    type="button"
                    onclick="openDeleteConfirmModal('product', '${prod.id}', '${escapeHtml(prod.title)}')"
                    class="px-3 py-1.5 rounded-xl bg-red-50 text-ios-red border border-red-200 font-extrabold"
                  >
                    Cancella
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label class="block text-[11px] font-bold text-ios-muted mb-0.5">Titolo Prodotto *</label>
                  <input id="edit-prod-title-${prod.id}" type="text" required value="${escapeHtml(prod.title)}" class="w-full bg-white border border-ios-hairline rounded-xl px-2.5 py-2" />
                </div>
                <div>
                  <label class="block text-[11px] font-bold text-ios-muted mb-0.5">Tipologia Prodotto *</label>
                  <input id="edit-prod-type-${prod.id}" type="text" required value="${escapeHtml(prod.product_type || '')}" class="w-full bg-white border border-ios-hairline rounded-xl px-2.5 py-2" />
                </div>
                <div>
                  <label class="block text-[11px] font-bold text-ios-muted mb-0.5">Posizione (sort_order)</label>
                  <input id="edit-prod-sort-${prod.id}" type="number" value="${prod.sort_order ?? 0}" class="w-full bg-white border border-ios-hairline rounded-xl px-2.5 py-2" />
                </div>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label class="inline-flex items-center gap-2 font-bold text-ios-ink cursor-pointer">
                  <input id="edit-prod-order-${prod.id}" type="checkbox" ${prod.order_enabled ? 'checked' : ''} class="w-4 h-4 accent-ios-blue" />
                  <span>Ordini / richiesta copie abilitati</span>
                </label>
                <button type="submit" class="px-3.5 py-1.5 rounded-xl bg-ios-blue text-white font-extrabold">
                  Salva Prodotto
                </button>
              </div>
            </form>
          `;
        }).join('') : '<div class="text-xs text-ios-muted py-4 text-center">Nessun prodotto presente in questo catalogo.</div>'}
      </div>
    </div>
  `;
}

async function saveProductEditForm(event, productId) {
  event.preventDefault();
  if (!sbClient) return;

  const submitBtn = event.currentTarget.querySelector('button[type="submit"]');
  const patch = {
    title: document.getElementById(`edit-prod-title-${productId}`).value.trim(),
    product_type: document.getElementById(`edit-prod-type-${productId}`).value.trim(),
    sort_order: Number(document.getElementById(`edit-prod-sort-${productId}`).value || 0),
    order_enabled: document.getElementById(`edit-prod-order-${productId}`).checked
  };

  await runGuardedAction(submitBtn, async () => {
    const { error } = await sbClient.from('products').update(patch).eq('id', productId);
    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }
    await refreshAllFromSupabase();
    showToast('Prodotto aggiornato su Supabase');
  });
}

async function toggleProductBlock(productId, btnEl) {
  const prod = state.products.find((p) => p.id === productId);
  if (!prod || !sbClient) return;
  const nextOrderEnabled = !prod.order_enabled;

  await runGuardedAction(btnEl, async () => {
    const { error } = await sbClient
      .from('products')
      .update({ order_enabled: nextOrderEnabled })
      .eq('id', productId);

    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }
    await refreshAllFromSupabase();
    showToast(nextOrderEnabled ? 'Prodotto sbloccato / ordinabile' : 'Prodotto bloccato');
  }, 'Attendere...');
}

// ============================================================================
// 6. SEZIONE AGENTI & MAGAZZINO (ATTIVO/NON ATTIVO, MODIFICA, BLOCCA, CANCELLA)
// ============================================================================
function renderStaffSection() {
  const container = document.getElementById('panel-staff');
  const agencyNameMap = new Map(state.agencies.map((a) => [a.id, a.name]));
  const q = staffSearchQuery.trim().toLowerCase();

  const filterUser = (u) => {
    const agName = (agencyNameMap.get(u.agency_id) || '').toLowerCase();
    return (
      !q ||
      (u.full_name || '').toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q) ||
      agName.includes(q)
    );
  };

  const agents = state.profiles.filter((u) => u.role === 'agent' && filterUser(u));
  const warehouses = state.profiles.filter((u) => u.role === 'warehouse' && filterUser(u));

  const renderAccountBlock = (title, list, badgeClass) => `
    <div class="bg-white rounded-3xl border border-ios-sep p-4 sm:p-5 space-y-3 shadow-2xs">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-black text-ios-ink">${title}</h3>
        <span class="text-xs font-extrabold px-2.5 py-0.5 rounded-full ${badgeClass}">${list.length}</span>
      </div>

      <div class="space-y-2.5">
        ${list.length ? list.map((u) => {
          const isActive = Boolean(u.is_active);
          return `
            <div class="p-3.5 rounded-2xl bg-ios-bg border border-ios-sep flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-black text-ios-ink text-sm truncate">${escapeHtml(u.full_name || u.email || u.id)}</span>
                  <span class="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${
                    isActive
                      ? 'bg-emerald-50 text-ios-greenDark border border-emerald-200'
                      : 'bg-red-50 text-ios-red border border-red-200'
                  }">
                    ${isActive ? 'Attivo' : 'Non attivo'}
                  </span>
                </div>
                <div class="text-[11px] text-ios-muted truncate">
                  Email: <strong class="text-ios-ink">${escapeHtml(u.email || '—')}</strong> • Agenzia: <strong class="text-ios-ink">${escapeHtml(agencyNameMap.get(u.agency_id) || u.agency_id || '—')}</strong>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onclick="openAccountEditModal('${u.id}')"
                  class="px-3 py-1.5 rounded-xl bg-ios-blue hover:bg-ios-blueDark text-white font-extrabold"
                >
                  Modifica account
                </button>
                <button
                  type="button"
                  onclick="toggleAccountBlock('${u.id}', this)"
                  class="px-3 py-1.5 rounded-xl font-extrabold border ${
                    isActive
                      ? 'bg-amber-50 text-amber-900 border-amber-200'
                      : 'bg-emerald-50 text-ios-greenDark border-emerald-200'
                  }"
                >
                  ${isActive ? 'Blocca' : 'Sblocca'}
                </button>
                <button
                  type="button"
                  onclick="openDeleteConfirmModal('account', '${u.id}', '${escapeHtml(u.full_name || u.email || u.id)}')"
                  class="px-3 py-1.5 rounded-xl bg-red-50 text-ios-red border border-red-200 font-extrabold"
                >
                  Cancella
                </button>
              </div>
            </div>
          `;
        }).join('') : '<div class="text-xs text-ios-muted py-3 text-center">Nessun account trovato.</div>'}
      </div>
    </div>
  `;

  container.innerHTML = `
    <div class="bg-white rounded-3xl border border-ios-sep p-4 shadow-2xs">
      <input
        type="text"
        value="${escapeHtml(staffSearchQuery)}"
        oninput="staffSearchQuery = this.value; renderStaffSection()"
        placeholder="Cerca agente o magazzino per nome, email o agenzia..."
        class="w-full text-xs bg-ios-bg border border-ios-hairline rounded-2xl px-3.5 py-2.5 focus:outline-none focus:border-ios-blue"
      />
    </div>
    ${renderAccountBlock('Account Agenti', agents, 'bg-blue-50 text-ios-blue')}
    ${renderAccountBlock('Account Magazzino', warehouses, 'bg-amber-100 text-amber-900')}
  `;
}

async function toggleAccountBlock(profileId, btnEl) {
  const user = state.profiles.find((u) => u.id === profileId);
  if (!user || !sbClient) return;
  const nextActive = !user.is_active;

  await runGuardedAction(btnEl, async () => {
    const { error } = await sbClient
      .from('profiles')
      .update({ is_active: nextActive })
      .eq('id', profileId);

    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }
    await refreshAllFromSupabase();
    showToast(nextActive ? 'Account attivato' : 'Account bloccato');
  }, 'Attendere...');
}

function openAccountEditModal(profileId) {
  const user = state.profiles.find((u) => u.id === profileId);
  if (!user) return;
  editingAccountId = profileId;
  document.getElementById('edit-acc-fullname').value = user.full_name || '';
  document.getElementById('edit-acc-email').value = user.email || '';
  document.getElementById('edit-acc-password').value = '';
  document.getElementById('edit-acc-active').checked = Boolean(user.is_active);
  document.getElementById('modal-account-edit').classList.remove('hidden');
}

function closeAccountEditModal() {
  editingAccountId = null;
  document.getElementById('modal-account-edit').classList.add('hidden');
}

async function submitAccountEditModal(event) {
  event.preventDefault();
  if (!editingAccountId || !sbClient) return;

  const btn = document.getElementById('btn-save-account');
  const newPassword = document.getElementById('edit-acc-password').value;
  const patch = {
    full_name: document.getElementById('edit-acc-fullname').value.trim(),
    email: document.getElementById('edit-acc-email').value.trim(),
    is_active: document.getElementById('edit-acc-active').checked
  };

  await runGuardedAction(btn, async () => {
    const { error } = await sbClient.from('profiles').update(patch).eq('id', editingAccountId);
    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }

    closeAccountEditModal();
    await refreshAllFromSupabase();
    if (newPassword) {
      showToast('Dati profilo aggiornati (per la password Auth collegare Edge Function dedicata)');
    } else {
      showToast('Account aggiornato su Supabase');
    }
  });
}

// ============================================================================
// 7. MODALE DI SICUREZZA PER CANCELLAZIONE
// ============================================================================
function openDeleteConfirmModal(entityType, entityId, label) {
  pendingDeleteTarget = { entityType, entityId };
  const typeNames = {
    agency: "l'agenzia",
    product: 'il prodotto',
    account: "l'account"
  };
  document.getElementById('delete-confirm-message').textContent =
    `Stai per eliminare definitivamente ${typeNames[entityType] || 'questo elemento'}: "${label}". L'operazione non è reversibile.`;
  document.getElementById('modal-delete-confirm').classList.remove('hidden');
}

function closeDeleteConfirmModal() {
  pendingDeleteTarget = null;
  document.getElementById('modal-delete-confirm').classList.add('hidden');
}

async function executeConfirmedDelete() {
  if (!pendingDeleteTarget || !sbClient) return;
  const { entityType, entityId } = pendingDeleteTarget;
  const btn = document.getElementById('btn-confirm-delete');

  let tableName = '';
  if (entityType === 'agency') tableName = 'agencies';
  if (entityType === 'product') tableName = 'products';
  if (entityType === 'account') tableName = 'profiles';

  await runGuardedAction(btn, async () => {
    const { error } = await sbClient.from(tableName).delete().eq('id', entityId);
    if (error) {
      showToast(mapSupabaseErrorToItalian(error));
      return;
    }

    if (entityType === 'agency' && selectedAgencyIdForEdit === entityId) {
      selectedAgencyIdForEdit = null;
      selectedCatalogIdForEdit = null;
    }

    closeDeleteConfirmModal();
    await refreshAllFromSupabase();
    showToast('Elemento eliminato definitivamente');
  }, 'Eliminazione...');
}

// ============================================================================
// 8. STATISTICHE GLOBALI & ORDINI PER TITOLO E TOTALE COPIE
// ============================================================================
function renderStatsSection() {
  const container = document.getElementById('panel-stats');
  const agentsCount = state.profiles.filter((u) => u.role === 'agent').length;
  const warehouseCount = state.profiles.filter((u) => u.role === 'warehouse').length;

  const catalogShares = state.events.filter((e) => e.type === 'catalog_shared');
  const productShares = state.events.filter((e) => e.type === 'product_shared');
  const phoneContacts = state.events.filter((e) => e.type === 'phone_contact');

  const sectorCounts = {};
  const typeCounts = {};
  state.products.forEach((p) => {
    const cat = state.catalogs.find((c) => c.id === p.catalog_id);
    const sector = cat?.sector_category || 'Non assegnata';
    const pType = p.product_type || 'Non assegnata';
    sectorCounts[sector] = (sectorCounts[sector] || 0) + 1;
    typeCounts[pType] = (typeCounts[pType] || 0) + 1;
  });

  const productById = new Map(state.products.map((p) => [p.id, p]));
  const ordersSummaryMap = new Map();
  state.orders.forEach((ord) => {
    const prod = productById.get(ord.product_id);
    const title = prod?.title || `Prodotto #${ord.product_id}`;
    const key = ord.product_id || title;
    const entry = ordersSummaryMap.get(key) || { title, ordersCount: 0, totalCopies: 0 };
    entry.ordersCount += 1;
    entry.totalCopies += Number(ord.quantity || 0);
    ordersSummaryMap.set(key, entry);
  });
  const ordersSummary = Array.from(ordersSummaryMap.values()).sort((a, b) => b.totalCopies - a.totalCopies);
  const grandTotalCopies = ordersSummary.reduce((sum, r) => sum + r.totalCopies, 0);

  container.innerHTML = `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
      <div class="bg-white rounded-3xl border border-ios-sep p-4 shadow-2xs">
        <div class="text-[11px] font-bold uppercase text-ios-muted">Cataloghi Creati</div>
        <div class="text-2xl font-black text-ios-ink mt-1">${state.catalogs.length}</div>
        <div class="text-[11px] text-ios-muted mt-0.5">${state.products.length} prodotti totali</div>
      </div>

      <div class="bg-white rounded-3xl border border-ios-sep p-4 shadow-2xs">
        <div class="text-[11px] font-bold uppercase text-ios-muted">Agenti / Magazzino</div>
        <div class="text-2xl font-black text-ios-blue mt-1">${agentsCount} <span class="text-ios-muted font-bold">/</span> ${warehouseCount}</div>
        <div class="text-[11px] text-ios-muted mt-0.5">Account operativi creati</div>
      </div>

      <div class="bg-white rounded-3xl border border-ios-sep p-4 shadow-2xs">
        <div class="text-[11px] font-bold uppercase text-ios-muted">Condivisioni Cat. / Prod.</div>
        <div class="text-2xl font-black text-ios-ink mt-1">${catalogShares.length} <span class="text-ios-muted font-bold">/</span> ${productShares.length}</div>
        <div class="text-[11px] text-ios-muted mt-0.5">
          Pubbliche/anonime: ${catalogShares.filter((x) => x.anonymous).length + productShares.filter((x) => x.anonymous).length}
        </div>
      </div>

      <div class="bg-white rounded-3xl border border-ios-sep p-4 shadow-2xs">
        <div class="text-[11px] font-bold uppercase text-ios-muted">Contatti Telefonici</div>
        <div class="text-2xl font-black text-ios-greenDark mt-1">${phoneContacts.length}</div>
        <div class="text-[11px] text-ios-muted mt-0.5">Chiamate avviate lato agenzia</div>
      </div>
    </div>

    <div class="bg-white rounded-3xl border border-ios-sep p-4 sm:p-5 space-y-3 shadow-2xs">
      <h3 class="text-sm font-black text-ios-ink">Ripartizione Categorie Settore &amp; Tipologie Prodotto</h3>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div class="bg-ios-bg rounded-2xl p-3.5 border border-ios-sep space-y-2">
          <div class="text-[11px] font-extrabold uppercase text-ios-muted">Categorie di Settore</div>
          <div class="flex flex-wrap gap-1.5">
            ${Object.entries(sectorCounts).length
              ? Object.entries(sectorCounts).map(([k, v]) => `<span class="text-xs font-bold bg-white border border-ios-hairline px-2.5 py-1 rounded-full">${escapeHtml(k)}: <strong class="text-ios-blue">${v}</strong></span>`).join('')
              : '<span class="text-xs text-ios-muted">Nessun dato</span>'}
          </div>
        </div>
        <div class="bg-ios-bg rounded-2xl p-3.5 border border-ios-sep space-y-2">
          <div class="text-[11px] font-extrabold uppercase text-ios-muted">Tipologie di Prodotto</div>
          <div class="flex flex-wrap gap-1.5">
            ${Object.entries(typeCounts).length
              ? Object.entries(typeCounts).map(([k, v]) => `<span class="text-xs font-bold bg-white border border-ios-hairline px-2.5 py-1 rounded-full">${escapeHtml(k)}: <strong class="text-amber-900">${v}</strong></span>`).join('')
              : '<span class="text-xs text-ios-muted">Nessun dato</span>'}
          </div>
        </div>
      </div>
    </div>

    <div class="bg-white rounded-3xl border border-ios-sep p-4 sm:p-5 space-y-3 shadow-2xs tabular-nums">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-black text-ios-ink">Ordini / Richieste Copie per Titolo</h3>
          <p class="text-[11px] text-ios-muted">Riepilogo ordini inviati e somma totale delle copie richieste</p>
        </div>
        <span class="text-xs font-extrabold bg-blue-50 text-ios-blue px-3 py-1 rounded-full border border-blue-200">
          ${state.orders.length} ordini • ${grandTotalCopies} copie totali
        </span>
      </div>

      <div class="space-y-2">
        ${ordersSummary.length
          ? ordersSummary.map((row) => `
            <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-ios-bg border border-ios-sep text-xs">
              <span class="font-extrabold text-ios-ink truncate">${escapeHtml(row.title)}</span>
              <div class="flex items-center gap-2 shrink-0">
                <span class="px-2.5 py-1 rounded-full bg-white border border-ios-hairline font-bold text-ios-muted">
                  ${row.ordersCount} ${row.ordersCount === 1 ? 'ordine' : 'ordini'}
                </span>
                <span class="px-2.5 py-1 rounded-full bg-blue-50 text-ios-blue font-black">
                  ${row.totalCopies} copie
                </span>
              </div>
            </div>
          `).join('')
          : '<div class="text-xs text-ios-muted py-4 text-center">Nessun ordine registrato.</div>'}
      </div>
    </div>
  `;
}

// ============================================================================
// 9. AVVIO INIZIALE & RIPRISTINO SESSIONE
// ============================================================================
window.addEventListener('DOMContentLoaded', async () => {
  initSupabaseClient();
  if (!sbClient) return;

  const { data: { session } } = await sbClient.auth.getSession();
  if (!session?.user) return;

  try {
    const profile = await verifySuperAdminProfile(session.user);
    currentSuperAdminSession = profile;
    document.getElementById('sa-session-email-badge').textContent = `Link Privato • ${profile.email}`;
    document.getElementById('sa-auth-gate').classList.add('hidden');
    document.getElementById('sa-console-shell').classList.remove('hidden');
    await refreshAllFromSupabase();
    switchTab('agencies');
  } catch (_) {
    // Sessione non super_admin: resta sulla schermata di blocco
  }
});