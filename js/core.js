// Regras financeiras puras: sem DOM, sem rede. Tudo aqui é coberto por tests/core.test.js.

export const EPS = 0.005;
export const CARD = 'Cartão de crédito';
export const BANK = 'Conta bancária';
export const RECURRENCE_MONTHS = 24; // despesa fixa: meses criados de cada vez; extendFixed cria os próximos

export const uid = () => crypto.randomUUID();
export const cents = n => Math.round((+n || 0) * 100) / 100;
const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const money = n => fmt.format(cents(n));
export const moneyInput = n => cents(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Lê valores digitados no padrão brasileiro: "1.500", "1.500,50", "1500.5", "R$ 12,00". */
export function parseMoney(value) {
  const s = String(value ?? '').replace(/R\$|\s/g, '');
  if (!/^-?[\d.,]+$/.test(s)) return 0;
  const thousandsOnly = /^-?\d{1,3}(\.\d{3})+$/.test(s);
  const n = Number(s.includes(',') || thousandsOnly ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) ? cents(n) : 0;
}

/* ---------- Datas (sempre texto AAAA-MM-DD no horário local) ---------- */
const pad = n => String(n).padStart(2, '0');
export const iso = x => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
export const today = () => iso(new Date());
export const toDate = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d || 1, 12); };
export const monthOf = s => String(s || '').slice(0, 7);
export const daysIn = (y, m) => new Date(y, m, 0).getDate();
export const isDate = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  return iso(toDate(s)) === s;
};
/** Soma meses sem "pular" fevereiro: 31/01 + 1 mês = último dia de fevereiro. */
export function addMonths(date, n, day) {
  const x = toDate(date), first = new Date(x.getFullYear(), x.getMonth() + n, 1, 12);
  const y = first.getFullYear(), m = first.getMonth();
  return iso(new Date(y, m, Math.min(day ?? x.getDate(), daysIn(y, m + 1)), 12));
}
export const addDays = (date, n) => { const x = toDate(date); x.setDate(x.getDate() + n); return iso(x); };
export const shiftMonth = (month, n) => monthOf(addMonths(month + '-01', n));
export const weekStart = (date, offset = 0) => addDays(date, -((toDate(date).getDay() + 6) % 7) + offset * 7);
const diffDays = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);
const diffMonths = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));

/* ---------- Pagamentos ---------- */
export const dueOf = e => e.dueDate || e.date;
// Estorno é um lançamento de valor negativo no cartão: "pago" quer dizer que o crédito já foi usado numa fatura.
export const isRefund = e => (+e.amount || 0) < 0;
export const paidOf = e => isRefund(e) ? (e.status === 'pago' ? +e.amount : 0) : Math.min(+e.amount || 0, e.paidAmount != null ? Math.max(0, +e.paidAmount || 0) : e.status === 'pago' ? +e.amount || 0 : 0);
export const remaining = e => cents((+e.amount || 0) - paidOf(e));
export const isOpen = e => Math.abs(remaining(e)) > EPS;
export const statusOf = e => !isOpen(e) ? 'pago' : paidOf(e) > EPS ? 'parcial' : 'pendente';
export const sum = (list, fn) => cents(list.reduce((n, e) => n + (+fn(e) || 0), 0));
const total = list => sum(list, e => e.amount);
export { total };

/** Lista de pagamentos com data, incluindo o que registros antigos guardaram só em paidAmount/paidDate. */
export function paymentsOf(e) {
  const list = (Array.isArray(e.partialPayments) ? e.partialPayments : [])
    .map(p => ({ amount: cents(p.amount), date: String(p.date || '').slice(0, 10) }));
  const rest = cents(paidOf(e) - sum(list, p => p.amount));
  const date = String(e.paidDate || (e.status === 'pago' ? e.date : '') || '').slice(0, 10);
  if (Math.abs(rest) > EPS) list.push({ amount: rest, date });
  return list;
}
export const paidDuring = (e, start, end) => {
  const n = sum(paymentsOf(e).filter(p => p.date && p.date >= start && p.date <= end), p => p.amount);
  return isRefund(e) ? n : Math.min(+e.amount || 0, n);
};

function setPayments(e, payments) {
  if (isRefund(e)) {
    Object.assign(e, { partialPayments: payments, paidAmount: payments.length ? e.amount : 0, status: payments.length ? 'pago' : 'pendente', paidDate: payments.at(-1)?.date || null });
    return;
  }
  e.partialPayments = payments;
  e.paidAmount = Math.min(+e.amount || 0, sum(payments, p => p.amount));
  e.status = statusOf(e);
  e.paidDate = e.status === 'pago' ? payments.map(p => p.date).sort().at(-1) || null : null;
}
/** Distribui um pagamento entre os lançamentos em aberto, do vencimento mais antigo para o mais novo. */
export function pay(items, amount, date) {
  let left = cents(amount);
  for (const e of items) if (isRefund(e) && isOpen(e)) { left = cents(left - e.amount); setPayments(e, [{ amount: e.amount, date }]); }
  const open = items.filter(isOpen).sort((a, b) => a.date.localeCompare(b.date));
  for (const e of open) {
    if (left <= EPS) break;
    const part = Math.min(left, remaining(e));
    setPayments(e, [...paymentsOf(e), { amount: cents(part), date }]);
    left = cents(left - part);
  }
  return left;
}
/** Juros e multa: numa conta, aumentam o valor dela; numa fatura, entram como um lançamento novo. */
export function addFees(items, fees, invoice) {
  if (!invoice) { const e = items[0]; e.amount = cents(e.amount + fees); e.fees = cents((e.fees || 0) + fees); setPayments(e, paymentsOf(e)); return null; }
  const buys = items.filter(e => !isRefund(e)), share = t => total(buys.filter(e => e.type === t)), ref = buys[0];
  const e = { id: uid(), createdAt: Date.now(), description: 'Juros e multa', category: 'Juros e multa', subcategory: '', type: share('Empresa') > share('Pessoal') ? 'Empresa' : 'Pessoal', payment: CARD, cardId: ref.cardId, note: '', amount: cents(fees), date: today(), dueDate: dueOf(ref), invoiceFee: true };
  setPayments(e, []);
  return e;
}
/** Desfaz os pagamentos e os juros que entraram com eles. Devolve os ids dos lançamentos de juros a remover. */
export function reopen(items) {
  for (const e of items) { if (e.fees) { e.amount = cents(e.amount - e.fees); delete e.fees; } setPayments(e, []); }
  return items.filter(e => e.invoiceFee).map(e => e.id);
}

/* ---------- Cartões ---------- */
/** Vencimento da fatura em que uma compra cai. */
export function cardDue(date, card) {
  const x = toDate(date), closing = +card?.closing || 10, due = +card?.due || 20;
  const offset = (due > closing ? 0 : 1) + (x.getDate() > closing ? 1 : 0);
  return addMonths(`${monthOf(date)}-01`, offset, due);
}
// Versão antiga do cálculo: compras nos dias 29, 30 e 31 pulavam um mês. Usada só para achar e corrigir esses registros.
function buggyCardDue(date, card) {
  const x = toDate(date), closing = +card.closing || 10, due = +card.due || 20;
  x.setMonth(x.getMonth() + (due > closing ? 0 : 1) + (x.getDate() > closing ? 1 : 0));
  return iso(new Date(x.getFullYear(), x.getMonth(), Math.min(due, daysIn(x.getFullYear(), x.getMonth() + 1)), 12));
}
/** Vencimento de uma compra, contando se a pessoa a mudou de fatura (invoiceShift: quantos meses). */
export const purchaseDue = (e, card) => e.invoiceShift ? addMonths(monthOf(cardDue(e.date, card)) + '-01', e.invoiceShift, +card.due || 20) : cardDue(e.date, card);
export function moveInvoice(items, card, months) {
  for (const e of items) { const n = (e.invoiceShift || 0) + months; if (n) e.invoiceShift = n; else delete e.invoiceShift; e.dueDate = purchaseDue(e, card); }
}
/** Estorno total ou parcial de uma compra no cartão. */
export function createRefund(e, amount, date, card) {
  const r = { id: uid(), createdAt: Date.now(), description: `Estorno: ${e.description}`, category: e.category, subcategory: e.subcategory || '', type: e.type, payment: CARD, cardId: e.cardId, note: '', amount: -cents(amount), date, dueDate: cardDue(date, card), refundOf: e.id };
  setPayments(r, []);
  return r;
}
export const refundable = (expenses, e) => cents((+e.amount || 0) + sum(expenses.filter(x => x.refundOf === e.id), x => x.amount));

/** Limite comprometido: parcelas futuras contam; assinaturas que ainda não foram cobradas, não. */
export const cardUsed = (expenses, cardId, ref = today()) =>
  sum(expenses.filter(e => e.cardId === cardId && !(e.fixed && e.date > ref)), remaining);

export function invoicesOf(expenses, cards) {
  const map = new Map();
  for (const e of expenses) {
    if (!e.cardId) continue;
    const month = monthOf(dueOf(e)), key = `${e.cardId}|${month}`;
    if (!map.has(key)) map.set(key, { key, cardId: e.cardId, month, card: cards.find(c => c.id === e.cardId), items: [] });
    map.get(key).items.push(e);
  }
  return [...map.values()].map(x => {
    const amount = total(x.items), open = sum(x.items, remaining), paid = cents(amount - open);
    return { ...x, due: x.items.map(dueOf).sort()[0], amount, open, paid, status: open <= EPS ? 'pago' : paid > EPS ? 'parcial' : 'pendente' };
  });
}
/** Contas como a pessoa paga: despesas avulsas + uma linha por fatura. */
export function billsOf(expenses, cards) {
  const single = expenses.filter(e => !e.cardId).map(e => ({
    kind: 'expense', key: e.id, due: dueOf(e), amount: +e.amount || 0, open: remaining(e), status: statusOf(e), items: [e], expense: e, title: e.description,
  }));
  return [...single, ...invoicesOf(expenses, cards).map(x => ({ ...x, kind: 'invoice', title: `Fatura ${x.card?.name || 'de cartão removido'}` }))]
    .sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
}
/** Depois de mudar fechamento/vencimento, move só as compras ainda não pagas de faturas que não venceram. */
export function moveOpenPurchases(expenses, card, ref = today()) {
  let n = 0;
  for (const e of expenses) {
    if (e.cardId !== card.id || Math.abs(paidOf(e)) > EPS || e.invoiceFee || dueOf(e) < ref) continue;
    const due = purchaseDue(e, card);
    if (due !== e.dueDate) { e.dueDate = due; n++; }
  }
  return n;
}

/* ---------- Criar e editar lançamentos ---------- */
export function validateExpense(f, cards) {
  const amount = parseMoney(f.amount);
  if (!String(f.description || '').trim()) return 'Informe a descrição.';
  if (!(amount > 0)) return 'Informe um valor maior que zero.';
  if (!isDate(f.date)) return 'Informe uma data válida.';
  if (!f.category) return 'Escolha uma categoria.';
  if (f.payment === CARD && !cards.some(c => c.id === f.cardId)) return 'Escolha um cartão. Se ainda não tiver, cadastre em Cartões.';
  if (f.payment !== CARD && !isDate(f.dueDate)) return 'Informe uma data de vencimento válida.';
  if (f.status !== 'pendente' && !isDate(f.paidDate)) return 'Informe a data do pagamento.';
  if (f.status !== 'pendente' && f.paidDate > today()) return 'A data do pagamento não pode ser no futuro.';
  if (f.repeat === 'installment') {
    const n = +f.installments, start = +f.installmentStart;
    if (!Number.isInteger(n) || n < 2 || n > 480) return 'O total de parcelas precisa ser de 2 a 480.';
    if (!Number.isInteger(start) || start < 1 || start > n) return 'A parcela atual precisa estar entre 1 e o total de parcelas.';
  }
  if (f.status === 'parcial') {
    const part = parseMoney(f.paidPart), first = f.repeat === 'installment' ? installmentAmount(f, +f.installmentStart) : amount;
    if (!(part > 0) || part >= first - EPS) return `O valor já pago precisa ser maior que zero e menor que ${money(first)}.`;
  }
  return '';
}
function installmentAmount(f, number) {
  const amount = parseMoney(f.amount), n = +f.installments;
  if (f.installmentValueMode === 'each') return amount;
  const all = Math.round(amount * 100), part = Math.floor(all / n);
  return (part + (number === n ? all - part * n : 0)) / 100;
}
const common = f => ({
  description: f.description.trim(), category: f.category, subcategory: f.subcategory || '', type: f.type,
  payment: f.payment === CARD ? CARD : BANK, cardId: f.payment === CARD ? f.cardId : null, note: (f.note || '').trim(),
});
const initialPayments = (f, amount) =>
  f.status === 'pago' ? [{ amount, date: f.paidDate }] : f.status === 'parcial' ? [{ amount: parseMoney(f.paidPart), date: f.paidDate }] : [];

export function createExpenses(f, cards) {
  const card = f.payment === CARD ? cards.find(c => c.id === f.cardId) : null;
  const amount = parseMoney(f.amount), due = card ? f.date : f.dueDate, createdAt = Date.now(), list = [];
  const push = (value, date, dueDate, extra = {}) => {
    const e = { id: uid(), createdAt, ...common(f), amount: value, date, dueDate: card ? cardDue(date, card) : dueDate, ...extra };
    setPayments(e, list.length ? [] : initialPayments(f, value));
    list.push(e);
  };
  if (f.repeat === 'fixed') {
    const seriesId = uid(), fixedDay = toDate(due).getDate();
    for (let i = 0; i < RECURRENCE_MONTHS; i++) { const z = addMonths(due, i, fixedDay); push(amount, z, z, { seriesId, fixed: true, fixedDay, endless: true }); }
  } else if (f.repeat === 'installment') {
    const seriesId = uid(), n = +f.installments, start = +f.installmentStart, interval = f.interval === 'week' ? 'week' : 'month';
    const move = (x, i) => interval === 'week' ? addDays(x, i * 7) : addMonths(x, i);
    for (let k = start; k <= n; k++) push(installmentAmount(f, k), move(f.date, k - start), move(due, k - start), { seriesId, interval, installmentNumber: k, installmentTotal: n });
  } else push(amount, f.date, due);
  return list;
}

/**
 * Mantém as despesas fixas sempre criadas para os próximos meses, até a pessoa encerrar (endless: false).
 * Séries antigas não têm essa marca: só continuam se ainda tiverem os 60 meses com que foram criadas.
 * O id é previsível para dois aparelhos não criarem o mesmo mês em dobro.
 */
export function extendFixed(expenses, cards, ref = today()) {
  const series = new Map(), ids = new Set(expenses.map(e => e.id)), added = [];
  for (const e of expenses) if (e.fixed && e.seriesId) series.set(e.seriesId, [...(series.get(e.seriesId) || []), e]);
  const anchor = e => e.cardId ? e.date : dueOf(e);
  for (const [seriesId, items] of series) {
    items.sort((a, b) => anchor(a).localeCompare(anchor(b)));
    const last = items.at(-1), ended = items.some(e => e.endless === false);
    if (ended || (!items.some(e => e.endless) && diffMonths(anchor(items[0]), anchor(last)) < 59)) continue;
    if (monthOf(anchor(last)) >= shiftMonth(monthOf(ref), 12)) continue;
    const card = last.cardId && cards.find(c => c.id === last.cardId), day = last.fixedDay || toDate(anchor(last)).getDate();
    const { partialPayments, paidAmount, paidDate, status, fees, invoiceShift, ...model } = last;
    if (fees) model.amount = cents(model.amount - fees);
    for (let i = 1, date; monthOf(date = addMonths(anchor(last), i, day)) <= shiftMonth(monthOf(ref), RECURRENCE_MONTHS); i++) {
      const id = `${seriesId}:${monthOf(date)}`; if (ids.has(id)) continue;
      const e = { ...model, id, createdAt: Date.now(), date, dueDate: card ? cardDue(date, card) : date, endless: true };
      setPayments(e, []); added.push(e);
    }
  }
  expenses.push(...added);
  return added.length;
}

export const seriesOf = (expenses, e) => e.seriesId ? expenses.filter(x => x.seriesId === e.seriesId) : [e];
export const followingOf = (expenses, e) => seriesOf(expenses, e).filter(x =>
  e.installmentTotal && !e.fixed ? (+x.installmentNumber || 0) >= (+e.installmentNumber || 0) : dueOf(x) >= dueOf(e));

export function updateExpense(expenses, id, f, scope, cards) {
  const e = expenses.find(x => x.id === id);
  if (!e) return null;
  const others = scope === 'following' ? followingOf(expenses, e).filter(x => x !== e && isOpen(x)) : [];
  const card = f.payment === CARD ? cards.find(c => c.id === f.cardId) : null;
  const amount = parseMoney(f.amount), anchor = card ? 'date' : 'dueDate';
  const from = card ? e.date : dueOf(e), to = card ? f.date : f.dueDate;
  const gaps = seriesOf(expenses, e).map(dueOf).sort(), weekly = e.interval === 'week' || (!e.interval && !e.fixed && gaps.length > 1 && diffDays(gaps[0], gaps[1]) < 20);

  // Juros de um mês não passam para os próximos.
  const regular = e.fees && Math.abs(amount - e.amount) < EPS ? cents(amount - e.fees) : amount;
  for (const x of others) {
    if (x.cardId !== (card?.id ?? null)) delete x.invoiceShift;
    const before = x[anchor] || x.date;
    Object.assign(x, common(f), { amount: Math.max(regular, paidOf(x)) });
    if (from !== to) {
      const moved = weekly ? addDays(before, diffDays(from, to)) : addMonths(before, diffMonths(from, to), toDate(to).getDate());
      if (card || x.fixed) x.date = moved;
      x.dueDate = moved;
      if (x.fixed) x.fixedDay = toDate(to).getDate();
    }
    if (card) x.dueDate = purchaseDue(x, card);
  }

  const old = paymentsOf(e);
  if (!card || e.cardId !== card.id || e.date !== f.date) delete e.invoiceShift;
  if (Math.abs(amount - e.amount) > EPS) delete e.fees;
  Object.assign(e, common(f), { amount, date: f.date }, e.invoiceFee ? {} : { dueDate: f.dueDate });
  if (card && !e.invoiceFee) e.dueDate = purchaseDue(e, card);
  if (e.fixed && from !== to) e.fixedDay = toDate(to).getDate();
  const target = f.status === 'pago' ? amount : f.status === 'parcial' ? parseMoney(f.paidPart) : 0;
  const had = sum(old, p => p.amount);
  let next = [];
  if (target > 0) {
    if (!had || target < had - EPS) next = [{ amount: target, date: f.paidDate }];
    else if (target > had + EPS) next = [...old, { amount: cents(target - had), date: f.paidDate }];
    else next = old.map((p, i) => i === old.length - 1 ? { ...p, date: f.paidDate } : p);
  }
  setPayments(e, next);
  return e;
}

/* ---------- Categorias ---------- */
export const PALETTE = [['sage', 'Verde', '#238653'], ['ocean', 'Azul', '#2876a8'], ['plum', 'Roxo', '#8060a6'], ['sand', 'Areia', '#b17a32'], ['graphite', 'Grafite', '#53616a'], ['rose', 'Rosa', '#c65375'], ['orange', 'Laranja', '#d47732'], ['gold', 'Dourado', '#b58b25'], ['teal', 'Turquesa', '#268c91'], ['wine', 'Vinho', '#963f60'], ['olive', 'Oliva', '#72964a'], ['steel', 'Aço', '#5275a8'], ['yellow', 'Amarelo', '#f2c400'], ['caramel', 'Caramelo', '#a58b6b'], ['coral', 'Coral', '#d65f4a'], ['red', 'Vermelho', '#d62828']]
  .map(([key, name, hex]) => ({ key, name, hex }));
const CATALOG = {
  Pessoal: { 'Veículo pessoal': ['Parcela do carro', 'Gasolina', 'Manutenção'], Moradia: ['Energia', 'Água', 'Supermercado'], Alimentação: ['Lanches'], Saúde: ['Exame', 'Consulta', 'Remédio'], Vestuário: ['Roupas', 'Calçados'], Família: ['Esposa', 'Filha'], Empréstimos: ['Empréstimos pessoais'], 'Renegociação de dívidas': ['Acordos', 'Parcelamentos de dívidas'], Lazer: ['Passeios', 'Entretenimento'] },
  Empresa: { 'Veículo da empresa': ['Parcela do carro', 'Combustível', 'Manutenção'], 'Taxas e impostos': ['Impostos', 'Licenças', 'Contadora'], 'Alimentação da empresa': ['Refeições'], 'Empréstimos empresariais': ['Parcelas de empréstimos', 'Renegociações'] },
};
export const typeOfCategory = (st, name) => st.categoryTypes[name] || 'Pessoal';
export const colorOf = (st, name) => st.categoryColors[name] || PALETTE[Math.max(0, st.categories.indexOf(name)) % PALETTE.length].hex;

/** Cria ou altera uma categoria. subs = [{ from: nome antigo ou null, name }]. */
export function saveCategory(st, old, { name, type, color, subs }) {
  const list = subs.map(s => s.name);
  if (old && old !== name) {
    st.categories = st.categories.map(c => c === old ? name : c);
    for (const key of ['categoryTypes', 'categoryColors', 'subcategories']) delete st[key][old];
  } else if (!old) st.categories = [...st.categories, name];
  st.categoryTypes[name] = type; st.categoryColors[name] = color; st.subcategories[name] = list;
  if (!old) return;
  const renamed = new Map(subs.filter(s => s.from && s.from !== s.name).map(s => [s.from, s.name]));
  for (const e of st.expenses) if (e.category === old) {
    e.category = name;
    if (renamed.has(e.subcategory)) e.subcategory = renamed.get(e.subcategory);
  }
}
export function removeCategory(st, name) {
  st.categories = st.categories.filter(c => c !== name);
  for (const key of ['categoryTypes', 'categoryColors', 'subcategories']) delete st[key][name];
}

/* ---------- Estado e sincronização ---------- */
const MAPS = ['subcategories', 'categoryTypes', 'categoryColors', 'settings'];
// Campos que a versão antiga gravava na nuvem, mas que são só posição de tela deste aparelho.
const VIEW_ONLY = ['month', 'expensesMonth', 'cardsMonth', 'editing', 'editScope', 'activeCard', 'activeInvoice', 'updatedAt', 'archive'];
export const clone = x => JSON.parse(JSON.stringify(x));
export const emptyState = () => ({ expenses: [], cards: [], categories: [], subcategories: {}, categoryTypes: {}, categoryColors: {}, settings: {}, activityLog: [] });

export function clean(data) {
  const { ...x } = data || {};
  VIEW_ONLY.forEach(k => delete x[k]);
  return clone(x);
}
export function normalize(data) {
  const st = { ...emptyState(), ...clean(data) };
  for (const k of ['expenses', 'cards', 'categories', 'activityLog']) if (!Array.isArray(st[k])) st[k] = [];
  for (const k of MAPS) if (!st[k] || typeof st[k] !== 'object' || Array.isArray(st[k])) st[k] = {};
  if (!Number.isFinite(+st.settings.tithe)) st.settings.tithe = 10;
  st.expenses = st.expenses.filter(e => e && !e.synthetic && !e.adjustment).map(e => {
    const date = isDate(e.date) ? e.date : isDate(e.dueDate) ? e.dueDate : today();
    return { ...e, id: e.id || uid(), description: e.description || 'Despesa sem descrição', amount: typeof e.amount === 'number' ? e.amount : parseMoney(e.amount), date, dueDate: isDate(e.dueDate) ? e.dueDate : date, category: e.category || 'Sem categoria' };
  });
  if ((+st.categoryCatalogVersion || 0) < 2) {
    for (const [type, cats] of Object.entries(CATALOG)) for (const [name, subs] of Object.entries(cats)) {
      if (!st.categories.includes(name)) st.categories.push(name);
      st.subcategories[name] = [...new Set([...(st.subcategories[name] || []), ...subs])];
      st.categoryTypes[name] ||= type;
    }
    st.categoryCatalogVersion = 2;
  }
  for (const c of st.categories) if (!['Pessoal', 'Empresa'].includes(st.categoryTypes[c])) st.categoryTypes[c] = CATALOG.Empresa[c] ? 'Empresa' : 'Pessoal';
  for (const e of st.expenses) if (!['Pessoal', 'Empresa'].includes(e.type)) e.type = typeOfCategory(st, e.category);
  if ((+st.cardDueDateCorrectionVersion || 0) < 3) {
    for (const e of st.expenses) {
      const card = e.cardId && st.cards.find(c => c.id === e.cardId);
      if (card && (e.dueDate === buggyCardDue(e.date, card) || (e.fixed && e.dueDate === e.date))) e.dueDate = cardDue(e.date, card);
    }
    st.cardDueDateCorrectionVersion = 3;
  }
  return st;
}

export function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => k in b && same(a[k], b[k]));
}
const PAYMENT_KEYS = ['amount', 'fees', 'paidAmount', 'paidDate', 'partialPayments', 'status'];
function mergeMap(base = {}, local = {}, remote = {}) {
  const out = {};
  for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const source = same(local[k], base[k]) ? remote : local;
    if (k in source) out[k] = source[k];
  }
  return out;
}
function mergeRecord(base, local, remote) {
  const out = mergeMap(base, local, remote);
  // Valor e pagamento só fazem sentido juntos: nunca misturar metade de cada aparelho.
  const source = PAYMENT_KEYS.every(k => same(local[k], base?.[k])) ? remote : local;
  for (const k of PAYMENT_KEYS) if (k in source) out[k] = source[k]; else delete out[k];
  return out;
}
function mergeList(base = [], local = [], remote = []) {
  const index = l => new Map(l.map(x => [x.id, x])), b = index(base), l = index(local), r = index(remote), out = [];
  for (const id of new Set([...r.keys(), ...l.keys()])) {
    const inB = b.get(id), inL = l.get(id), inR = r.get(id);
    if (inL && inR) out.push(same(inL, inB) ? inR : same(inR, inB) ? inL : mergeRecord(inB, inL, inR));
    else if (inL && (!inB || !same(inL, inB))) out.push(inL);   // criado ou alterado aqui
    else if (inR && !inB) out.push(inR);                        // criado em outro aparelho
  }
  return out;
}
/** Junta as mudanças deste aparelho com as da nuvem, a partir da última versão em comum. */
export function merge(base, local, remote) {
  const out = mergeMap(base, local, remote);
  for (const k of ['expenses', 'cards', 'activityLog']) out[k] = mergeList(base[k], local[k], remote[k]);
  out.activityLog = out.activityLog.sort((a, b) => (+b.timestamp || 0) - (+a.timestamp || 0)).slice(0, 300);
  for (const k of MAPS) out[k] = mergeMap(base[k], local[k], remote[k]);
  if (!same(local.categories, base.categories)) {
    const b = base.categories || [], l = local.categories || [], r = remote.categories || [];
    out.categories = [...l.filter(c => r.includes(c) || !b.includes(c)), ...r.filter(c => !l.includes(c) && !b.includes(c))];
  }
  return clone(out);
}

/* ---------- Divisão em arquivos ---------- */
// Um documento do Firestore aceita até 1 MiB. Antes de chegar perto, os anos mais antigos vão para documentos próprios.
export const SPLIT_BYTES = 600_000;
const bytes = x => new TextEncoder().encode(JSON.stringify(x)).length;
/** Separa as despesas em { main: as que ficam no documento principal, parts: { ano: [...] } }. Ano já separado continua separado. */
export function splitExpenses(state, years = [], limit = SPLIT_BYTES) {
  const groups = {}, parts = Object.fromEntries(years.map(y => [y, []]));
  for (const e of state.expenses) (parts[dueOf(e).slice(0, 4)] || (groups[dueOf(e).slice(0, 4)] ??= [])).push(e);
  let size = bytes({ ...state, expenses: [] }) + bytes(Object.values(groups).flat());
  for (const y of Object.keys(groups).sort()) {
    if (size <= limit) break;
    parts[y] = groups[y]; size -= bytes(groups[y]); delete groups[y];
  }
  const kept = new Set(Object.values(groups).flat());
  return { main: state.expenses.filter(e => kept.has(e)), parts };
}
/** Junta de novo. Se o mesmo lançamento estiver nos dois lugares, vale o do documento principal. */
export function joinExpenses(main = [], parts = {}) {
  const ids = new Set(main.map(e => e.id));
  return [...Object.keys(parts).sort().flatMap(y => parts[y]).filter(e => !ids.has(e.id)), ...main];
}

/* ---------- Importar e exportar CSV ---------- */
export const CSV_HEADERS = ['descricao', 'valor', 'data', 'tipo', 'categoria', 'subcategoria', 'pagamento', 'cartao', 'vencimento', 'status', 'data_pagamento', 'observacao', 'valor_pago'];
export const fold = s => String(s ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function parseDate(value) {
  const raw = String(value ?? '').trim(), m = raw.match(/^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/);
  const out = m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : raw;
  return isDate(out) ? out : '';
}
/** Leitor de CSV que aceita aspas, separador e quebra de linha dentro do campo. */
export function parseCSV(source) {
  const text = String(source || '').replace(/^\uFEFF/, ''), first = text.split(/\r?\n/)[0];
  const sep = first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  const rows = []; let row = [], value = '', quoted = false, line = 1, start = 1;
  const endRow = () => { row.push(value.trim()); if (row.some(Boolean)) rows.push({ line: start, cells: row }); row = []; value = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (c === '"') { if (quoted && text[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
    else if (c === sep && !quoted) { row.push(value.trim()); value = ''; }
    else if (c === '\n' && !quoted) { endRow(); start = line; }
    else if (c !== '\r') value += c;
  }
  endRow();
  return rows;
}
const ALIASES = { descricao: ['descricao', 'description'], valor: ['valor', 'amount'], data: ['data', 'date'], tipo: ['tipo', 'type'], categoria: ['categoria', 'category'], subcategoria: ['subcategoria', 'subcategory'], pagamento: ['pagamento', 'forma de pagamento', 'payment'], cartao: ['cartao', 'cartao de credito', 'card'], vencimento: ['vencimento', 'data de vencimento', 'due date'], status: ['status', 'situacao'], data_pagamento: ['data_pagamento', 'data pagamento', 'data de pagamento', 'paid date'], observacao: ['observacao', 'nota', 'note'], valor_pago: ['valor_pago', 'valor pago'] };
const duplicateKey = e => [fold(e.description), Math.round(e.amount * 100), e.date, fold(e.category), fold(e.type), fold(e.payment), e.cardId || ''].join('|');

export function analyzeImport(source, st) {
  const [head, ...rows] = parseCSV(source);
  if (!head || !rows.length) throw new Error('O arquivo precisa ter a linha de cabeçalho e pelo menos um lançamento.');
  const names = head.cells.map(fold), pos = {};
  for (const [k, list] of Object.entries(ALIASES)) pos[k] = names.findIndex(n => list.includes(n));
  for (const k of ['descricao', 'valor', 'data', 'tipo', 'categoria', 'pagamento']) if (pos[k] < 0) throw new Error(`Falta a coluna “${k}”. Baixe o modelo para usar os nomes corretos.`);
  const seen = new Set(st.expenses.map(duplicateKey));
  return rows.map(({ line, cells }) => {
    const get = k => (pos[k] < 0 ? '' : cells[pos[k]] || '').replace(/^'(?=[=+@-])/, '');
    const pick = (list, v) => list.find(x => fold(x) === fold(v));
    const category = pick(st.categories, get('categoria')), subcategory = get('subcategoria') ? pick(st.subcategories[category] || [], get('subcategoria')) : '';
    const type = pick(['Pessoal', 'Empresa'], get('tipo')), payment = pick([BANK, CARD], get('pagamento')), status = fold(get('status') || 'pendente');
    const date = parseDate(get('data')), dueInput = parseDate(get('vencimento')), paidInput = parseDate(get('data_pagamento')), amount = parseMoney(get('valor')), part = parseMoney(get('valor_pago'));
    const matches = payment === CARD ? st.cards.filter(c => fold(c.name) === fold(get('cartao'))) : [];
    const error = !get('descricao') ? 'Sem descrição' : !(amount > 0 || (amount < 0 && payment === CARD)) ? 'Valor inválido' : !date ? 'Data inválida (use DD/MM/AAAA)'
      : get('vencimento') && !dueInput ? 'Vencimento inválido' : !type ? 'Tipo deve ser Pessoal ou Empresa' : !category ? `Categoria “${get('categoria')}” não existe`
      : subcategory === undefined ? `Subcategoria “${get('subcategoria')}” não existe em ${category}` : !payment ? 'Pagamento deve ser Conta bancária ou Cartão de crédito'
      : !['pendente', 'pago', 'parcial'].includes(status) ? 'Status deve ser Pendente, Parcial ou Pago' : get('data_pagamento') && !paidInput ? 'Data de pagamento inválida'
      : status !== 'pendente' && paidInput > today() ? 'Data de pagamento no futuro' : status === 'parcial' && !(part > 0 && part < amount) ? 'No status Parcial, informe valor_pago menor que o valor'
      : payment === CARD && matches.length !== 1 ? (matches.length ? 'Há mais de um cartão com esse nome' : `Cartão “${get('cartao')}” não existe`) : '';
    const row = { line, error, duplicate: false, description: get('descricao'), amount, date, category: category || get('categoria'), type: type || get('tipo') };
    if (error) return row;
    const card = matches[0];
    row.expense = { id: uid(), createdAt: Date.now(), description: row.description, amount, date, dueDate: card ? cardDue(date, card) : dueInput || date, category, subcategory, type, payment, cardId: card?.id || null, note: get('observacao') };
    setPayments(row.expense, status === 'pago' ? [{ amount, date: paidInput || date }] : status === 'parcial' ? [{ amount: part, date: paidInput || date }] : []);
    const key = duplicateKey(row.expense);
    row.duplicate = seen.has(key); seen.add(key);
    return row;
  });
}
export function toCSV(expenses, cards) {
  // Apóstrofo impede que planilhas executem textos que começam como fórmula.
  const cell = v => { let s = String(v ?? ''); if (/^[=+@-]/.test(s)) s = `'${s}`; return `"${s.replaceAll('"', '""')}"`; };
  const br = s => s ? s.split('-').reverse().join('/') : '';
  const rows = expenses.map(e => [e.description, moneyInput(e.amount), br(e.date), e.type, e.category, e.subcategory, e.payment, cards.find(c => c.id === e.cardId)?.name || '', br(dueOf(e)), statusOf(e), br(paymentsOf(e).at(-1)?.date), e.note, statusOf(e) === 'parcial' ? moneyInput(paidOf(e)) : '']);
  return '\uFEFF' + [CSV_HEADERS, ...rows].map(r => r.map(cell).join(';')).join('\r\n');
}

/* ---------- Calculadora (sem eval) ---------- */
export function calculate(source) {
  const s = String(source).replace(/×/g, '*').replace(/[÷]/g, '/').replace(/−/g, '-').replace(/,/g, '.').replace(/\s/g, '');
  let i = 0;
  const fail = () => { throw new Error('Conta inválida'); };
  const factor = () => {
    if (s[i] === '+') { i++; return factor(); }
    if (s[i] === '-') { i++; return -factor(); }
    if (s[i] === '(') { i++; const v = expr(); if (s[i++] !== ')') fail(); return v; }
    const m = s.slice(i).match(/^(\d+\.?\d*|\.\d+)/); if (!m) fail();
    i += m[0].length; return Number(m[0]);
  };
  const term = () => { let v = factor(); while (s[i] === '*' || s[i] === '/') { const op = s[i++], n = factor(); if (op === '/' && n === 0) fail(); v = op === '*' ? v * n : v / n; } return v; };
  const expr = () => { let v = term(); while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + term() : v - term(); return v; };
  const out = expr();
  if (i !== s.length || !Number.isFinite(out)) fail();
  return cents(out + Number.EPSILON);
}
