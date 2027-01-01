// Guarda os dados neste aparelho e sincroniza com a nuvem.
// Mantém duas cópias locais: "data" (o que a pessoa vê) e "base" (a última versão igual à da nuvem).
// Comparando as duas dá para saber o que mudou aqui, mesmo depois de fechar o app sem internet.
import { db } from './firebase.js';
import { doc, onSnapshot, runTransaction, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { clean, clone, emptyState, merge, normalize, same, uid } from './core.js';

const LEGACY_KEY = 'gf3_data';
const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };

export let st = normalize({});
let user = null, base = null, ref = null, stopListening = null, pushing = false, timer = null, failures = 0, online = false;
let hooks = { change() {}, status() {}, askLegacy: async () => false };
export const configure = h => { hooks = { ...hooks, ...h }; };
export const hasUnsynced = () => !!user && !same(st, base);

function saveLocal() {
  if (!user) return;
  try {
    localStorage.setItem(`gf4:${user.uid}:data`, JSON.stringify(st));
    localStorage.setItem(`gf4:${user.uid}:base`, JSON.stringify(base));
  } catch (error) { console.error('Armazenamento local cheio ou bloqueado:', error); }
}
function status() {
  if (!user) return;
  if (!navigator.onLine) hooks.status('offline', hasUnsynced() ? 'Sem internet. Salvo neste aparelho.' : 'Sem internet');
  else if (failures) hooks.status('error', 'Não sincronizou. Tentando de novo…');
  else if (!online) hooks.status('busy', 'Conectando…');
  else if (hasUnsynced()) hooks.status('busy', 'Salvando…');
  else hooks.status('ok', 'Tudo salvo');
}

/** Chamar depois de qualquer alteração em `st`. */
export function commit() {
  saveLocal(); status(); schedule(300);
  hooks.change('local');
}
export function log(action, e, details = '') {
  st.activityLog = [{
    id: uid(), timestamp: Date.now(), action, description: e.description || 'Despesa', amount: +e.amount || 0, type: e.type || '',
    category: e.category || '', payment: e.payment || '', cardName: st.cards.find(c => c.id === e.cardId)?.name || '', details,
  }, ...st.activityLog].slice(0, 300);
}

function schedule(delay) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; push(); }, delay);
}
async function push() {
  if (pushing || !online || !user || !navigator.onLine || !hasUnsynced()) return status();
  pushing = true;
  const owner = user, target = ref, sent = clone(st), from = base;
  try {
    const out = await runTransaction(db, async tx => {
      const snap = await tx.get(target);
      const merged = snap.exists() ? merge(from, sent, clean(snap.data())) : sent;
      // Primeira gravação desta versão: guarda uma cópia intacta dos dados como estavam antes.
      if (snap.exists() && !(+snap.data().cardDueDateCorrectionVersion >= 3)) tx.set(doc(db, 'users', owner.uid, 'data', 'backup-antes-da-reforma'), snap.data());
      tx.set(target, { ...merged, updatedAt: serverTimestamp() });
      return merged;
    });
    if (owner !== user) return;
    st = merge(sent, st, out); base = out; failures = 0;
    saveLocal();
  } catch (error) {
    if (owner !== user) return;
    failures++;
    console.error('Falha ao sincronizar:', error);
  } finally { pushing = false; }
  status();
  if (hasUnsynced()) schedule(failures ? Math.min(60000, 2000 * 2 ** Math.min(failures, 5)) : 300);
}

async function receive(snap, owner) {
  if (snap.metadata.fromCache || snap.metadata.hasPendingWrites || owner !== user) return;
  if (snap.exists()) {
    const remote = clean(snap.data());
    st = normalize(base ? merge(base, st, remote) : remote);
    base = remote;
  } else {
    if (!base) {
      const legacy = read(LEGACY_KEY);
      const keep = legacy?.expenses?.length && await hooks.askLegacy(legacy.expenses.length);
      if (owner !== user) return;
      st = normalize(keep ? legacy : {});
    }
    base = emptyState();
  }
  online = true; failures = 0;
  saveLocal(); status();
  hooks.change('remote');
  if (hasUnsynced()) schedule(50);
}

function listen() {
  const owner = user;
  stopListening?.();
  stopListening = onSnapshot(ref, { includeMetadataChanges: true },
    snap => receive(snap, owner).catch(error => { console.error(error); failures++; status(); }),
    error => {
      console.error('Falha ao ler a nuvem:', error);
      if (owner !== user) return;
      online = false; failures++; status();
      setTimeout(() => { if (owner === user) listen(); }, Math.min(60000, 3000 * 2 ** Math.min(failures, 4)));
    });
}

/** Abre os dados da conta. Retorna true se já havia uma cópia neste aparelho. */
export function open(account) {
  close();
  user = account; ref = doc(db, 'users', user.uid, 'data', 'main');
  const local = read(`gf4:${user.uid}:data`);
  base = read(`gf4:${user.uid}:base`);
  const cached = !!(local && base);
  if (!cached) base = null;
  st = normalize(cached ? local : {});
  status(); listen();
  return cached;
}
export function close() {
  stopListening?.(); stopListening = null;
  if (timer) clearTimeout(timer);
  user = null; base = null; online = false; failures = 0; timer = null; st = normalize({});
}
/** Ao sair da conta, não deixa dados financeiros neste aparelho. */
export function forget() {
  if (user) for (const k of ['data', 'base']) localStorage.removeItem(`gf4:${user.uid}:${k}`);
  localStorage.removeItem(LEGACY_KEY);
}
addEventListener('online', () => { failures = 0; status(); schedule(200); });
addEventListener('offline', status);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(200); });
