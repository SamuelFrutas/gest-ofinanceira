// Guarda os dados neste aparelho e sincroniza com a nuvem.
// Mantém duas cópias locais: "data" (o que a pessoa vê) e "base" (a última versão igual à da nuvem).
// Comparando as duas dá para saber o que mudou aqui, mesmo depois de fechar o app sem internet.
import { db } from './firebase.js';
import { doc, getDoc, onSnapshot, runTransaction, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { clean, clone, emptyState, extendFixed, joinExpenses, merge, normalize, same, splitExpenses, uid } from './core.js';

const LEGACY_KEY = 'gf3_data';
const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };

export let st = normalize({});
let user = null, base = null, ref = null, stopListening = null, pushing = false, timer = null, failures = 0, online = false, parts = {}, received = 0;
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
// Despesas de anos antigos podem estar em documentos próprios. O principal guarda a revisão de cada um em "archive".
const partRef = (owner, year) => doc(db, 'users', owner.uid, 'data', `despesas-${year}`);
const assemble = (data, found) => clean({ ...data, expenses: joinExpenses(data.expenses, Object.fromEntries(Object.entries(found).map(([y, p]) => [y, p.expenses]))) });

async function push() {
  if (pushing || !online || !user || !navigator.onLine || !hasUnsynced()) return status();
  pushing = true;
  const owner = user, target = ref, sent = clone(st), from = base;
  try {
    const out = await runTransaction(db, async tx => {
      const snap = await tx.get(target);
      const data = snap.exists() ? snap.data() : {}, archive = { ...data.archive }, found = {};
      for (const y of Object.keys(archive)) { const p = await tx.get(partRef(owner, y)); found[y] = p.exists() ? p.data() : { expenses: [] }; }
      const merged = snap.exists() ? merge(from, sent, assemble(data, found)) : sent;
      // Primeira gravação desta versão: guarda uma cópia intacta dos dados como estavam antes.
      if (snap.exists() && !(+data.cardDueDateCorrectionVersion >= 3)) tx.set(doc(db, 'users', owner.uid, 'data', 'backup-antes-da-reforma'), data);
      const split = splitExpenses(merged, Object.keys(archive));
      for (const [y, expenses] of Object.entries(split.parts)) {
        if (found[y] && same(found[y].expenses, expenses)) continue;
        archive[y] = uid(); tx.set(partRef(owner, y), { rev: archive[y], expenses });
      }
      tx.set(target, { ...merged, expenses: split.main, archive, updatedAt: serverTimestamp() });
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
  const turn = ++received;
  if (snap.exists()) {
    const data = snap.data(), found = {};
    for (const [y, rev] of Object.entries(data.archive || {})) {
      if (parts[y]?.rev !== rev) {
        const p = await getDoc(partRef(owner, y));
        if (owner !== user || turn !== received) return;
        if (p.data()?.rev !== rev) throw new Error(`Arquivo de ${y} mudou durante a leitura`);
        parts[y] = p.data();
      }
      found[y] = parts[y];
    }
    const remote = assemble(data, found);
    st = normalize(base ? merge(base, st, remote) : remote);
    extendFixed(st.expenses, st.cards);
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

const retry = owner => setTimeout(() => { if (owner === user) listen(); }, Math.min(60000, 1500 * 2 ** Math.min(failures, 5)));
function listen() {
  const owner = user;
  stopListening?.();
  stopListening = onSnapshot(ref, { includeMetadataChanges: true },
    snap => receive(snap, owner).catch(error => { console.error(error); if (owner === user) { failures++; status(); retry(owner); } }),
    error => {
      console.error('Falha ao ler a nuvem:', error);
      if (owner !== user) return;
      online = false; failures++; status();
      retry(owner);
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
  user = null; base = null; online = false; failures = 0; timer = null; parts = {}; received++; st = normalize({});
}
/** Troca todos os dados pelos de uma cópia de segurança. */
export function replace(data) { st = normalize(data); commit(); }
/** Cópia que esta versão guardou na nuvem antes da primeira gravação. */
export async function oldBackup() { const snap = await getDoc(doc(db, 'users', user.uid, 'data', 'backup-antes-da-reforma')); return snap.exists() ? clean(snap.data()) : null; }
/** Ao sair da conta, não deixa dados financeiros neste aparelho. */
export function forget() {
  if (user) for (const k of ['data', 'base']) localStorage.removeItem(`gf4:${user.uid}:${k}`);
  localStorage.removeItem(LEGACY_KEY);
}
addEventListener('online', () => { failures = 0; status(); schedule(200); });
addEventListener('offline', status);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(200); });
