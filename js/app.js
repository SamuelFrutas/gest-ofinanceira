import { auth } from './firebase.js';
import { onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import * as c from './core.js';
import * as store from './store.js';
import { st, commit, log } from './store.js';
import { $, applyPrefs, ask, bindMoney, closeAll, closeDialog, esc, formError, icon, openDialog, plural, prefs, setupCalculator, setupDialogs, setupInstall, setupVoice, hideToast, toast } from './ui.js';

const { money, today, monthOf, sum, remaining, dueOf, isOpen } = c;
const view = { month: monthOf(today()), day: today(), status: '', categoryType: 'Pessoal', reportPeriod: 'month', type: '' };
let account = null, importRows = [], loading = false;

/* ---------- Textos de data ---------- */
const br = s => s ? c.toDate(s).toLocaleDateString('pt-BR') : '—';
const dayMonth = s => c.toDate(s).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '').replace(' de ', ' ');
const monthName = m => c.toDate(m + '-01').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const ranges = m => [m + '-01', `${m}-${String(c.daysIn(+m.slice(0, 4), +m.slice(5))).padStart(2, '0')}`];
const inRange = (from, to) => e => dueOf(e) >= from && dueOf(e) <= to;

/* ---------- Pedaços comuns das telas ---------- */
const head = (title, action = '', month = '') => `<header class="page-head"><h1>${title}</h1>${month}${action}</header>`;
const monthNav = (month = view.month) => `<div class="month-nav"><button type="button" class="icon-btn" data-act="month" data-id="-1" aria-label="Mês anterior">${icon('left')}</button><strong>${cap(monthName(month)).replace(' de ', ' ')}</strong><button type="button" class="icon-btn" data-act="month" data-id="1" aria-label="Próximo mês">${icon('right')}</button>${month !== monthOf(today()) ? '<button type="button" class="link" data-act="month" data-id="0" aria-label="Voltar ao mês atual">Hoje</button>' : ''}</div>`;
// Separação entre gastos pessoais e da empresa. Vale ao mesmo tempo para Início, Despesas, Calendário e Relatórios.
const inType = e => !view.type || e.type === view.type;
const ofType = () => view.type === 'Empresa' ? 'da empresa' : 'pessoal';
const scopeNav = () => `<div class="segments scope" role="group" aria-label="Mostrar gastos">${[['', 'Tudo'], ['Pessoal', 'Pessoal'], ['Empresa', 'Empresa']].map(([id, name]) => `<button type="button" data-act="scope" data-id="${id}" aria-pressed="${id === view.type}">${name}</button>`).join('')}</div>`;
// Uma fatura em que o estorno cobre as compras não tem nada a pagar.
const openBillsOf = list => c.billsOf(list.filter(isOpen), st.cards).filter(b => b.open > c.EPS);
const empty = (text, action = '') => `<div class="empty"><p>${text}</p>${action}</div>`;
const dot = color => `<i class="dot" style="background:${esc(color)}"></i>`;
const cardColor = card => c.PALETTE.find(p => p.key === card?.color)?.hex || c.PALETTE[[...String(card?.id || '')].reduce((n, x) => n + x.charCodeAt(0), 0) % c.PALETTE.length].hex;
const meter = (part, whole, label) => `<div class="meter" role="img" aria-label="${esc(label)}"><span style="width:${whole > 0 ? Math.min(100, part / whole * 100) : 0}%"></span></div>`;

function stateOf(b) {
  const now = today();
  if (b.status === 'pago') return ['ok', 'Paga'];
  if (b.due < now) { const n = Math.round((c.toDate(now) - c.toDate(b.due)) / 864e5); return ['late', `Atrasada há ${plural(n, 'dia', 'dias')}`]; }
  if (b.due === now) return ['now', 'Vence hoje'];
  return ['', b.status === 'parcial' ? 'Paga em parte' : ''];
}
function billRow(b, grouped = false) {
  const e = b.expense, [kind, text] = stateOf(b), label = grouped && b.status !== 'parcial' ? '' : text, open = b.status !== 'pago';
  const meta = e
    ? [e.category, !view.type && e.type, e.installmentTotal && !e.fixed && `Parcela ${e.installmentNumber}/${e.installmentTotal}`]
    : [view.type && `Parte ${ofType()}`, plural(b.items.length, 'lançamento', 'lançamentos')];
  return `<li class="bill ${kind}">
    <button type="button" class="bill-main" data-act="${e ? 'expense' : 'invoice'}" data-id="${esc(e ? e.id : b.cardId)}" data-month="${b.month || ''}">
      <span class="bill-date">${dayMonth(b.due)}</span>
      <span class="bill-text"><b>${esc(b.title)}</b><small><span class="when">${dayMonth(b.due)} · </span>${e ? dot(c.colorOf(st, e.category)) : dot(cardColor(b.card))}${label && kind !== 'ok' ? `<em class="state">${label}</em> · ` : ''}${esc(meta.filter(Boolean).join(' · '))}</small></span>
      <span class="bill-value"><b>${money(open ? b.open : b.amount)}</b>${b.status === 'parcial' ? `<small>de ${money(b.amount)}</small>` : ''}</span>
    </button>
    ${open ? `<button type="button" class="btn small" data-act="pay" data-id="${esc(e ? e.id : b.cardId)}" data-month="${b.month || ''}" aria-label="Pagar ${esc(b.title)}" title="Registrar pagamento">Pagar</button>` : `<span class="paid-mark">${icon('check')}<span>Paga</span></span>`}
  </li>`;
}
const billList = (bills, grouped) => `<ul class="bills">${bills.map(b => billRow(b, grouped)).join('')}</ul>`;
/** Compras soltas (sem agrupar em fatura), usadas dentro da fatura e dos relatórios. */
const purchaseRow = e => `<li class="bill"><button type="button" class="bill-main" data-act="expense" data-id="${esc(e.id)}"><span class="bill-date">${dayMonth(e.date)}</span><span class="bill-text"><b>${esc(e.description)}</b><small>${dot(c.colorOf(st, e.category))}${esc([e.category, e.type, e.fixed ? 'Fixa' : e.installmentTotal ? `Parcela ${e.installmentNumber}/${e.installmentTotal}` : ''].filter(Boolean).join(' · '))}</small></span><span class="bill-value"><b>${money(e.amount)}</b><small>${c.isRefund(e) ? 'Crédito' : { pago: 'Paga', parcial: `falta ${money(remaining(e))}`, pendente: '' }[c.statusOf(e)]}</small></span></button></li>`;

function bars(entries, act, colored = false) {
  const max = Math.max(...entries.map(x => x[1]), 1);
  return `<div class="bars">${entries.map(([name, value]) => {
    const inner = `<span class="bar-label"><span>${colored ? dot(c.colorOf(st, name)) : ''}${esc(name)}</span><b>${money(value)}</b></span><span class="bar"><i style="width:${Math.max(0, value / max * 100)}%"></i></span>`;
    return act ? `<button type="button" data-act="${act}" data-id="${esc(name)}">${inner}</button>` : `<div>${inner}</div>`;
  }).join('')}</div>`;
}
function groupByCategory(list) {
  const map = {};
  for (const e of list) map[e.category] = (map[e.category] || 0) + (+e.amount || 0);
  return Object.entries(map).sort((a, b) => b[1] - a[1]);
}

/* ---------- Início ---------- */
function dashboard() {
  const now = today(), m = view.month, current = m === monthOf(now), [from, to] = ranges(m), mine = st.expenses.filter(inType);
  const list = mine.filter(inRange(from, to)), amount = c.total(list), open = sum(list, remaining);
  const openBills = openBillsOf(mine), late = openBills.filter(b => b.due < now), due = openBills.filter(b => b.due === now);
  const next = current ? openBills.filter(b => b.due >= now && b.due <= c.addDays(now, 6)) : openBills.filter(b => monthOf(b.due) === m);
  const invoices = c.invoicesOf(list, st.cards), categories = groupByCategory(list);
  const side = t => { const l = list.filter(e => e.type === t); return `<button type="button" class="panel side" data-act="scope" data-id="${t}"><span class="side-name">${t} a pagar${icon('right')}</span><strong>${money(sum(l, remaining))}</strong><small>Total ${money(c.total(l))}</small></button>`; };
  const more = (page, text) => `<button type="button" class="link more" data-act="page" data-id="${page}">${text}</button>`;

  return head('Início', `<button type="button" class="btn primary wide-only" data-act="new">${icon('plus')}Nova despesa</button>`, monthNav()) + scopeNav() + `
  <section class="hero">
    <p>${{ Pessoal: 'Pessoal: falta pagar', Empresa: 'Empresa: falta pagar' }[view.type] || 'Falta pagar'} em ${monthName(m)}</p>
    <strong class="hero-value">${money(open)}</strong>
    ${meter(amount - open, amount, `${money(amount - open)} pagos de ${money(amount)}`)}
    <p class="hero-foot"><span>Pagos ${money(amount - open)}</span><span>Total ${money(amount)}</span></p>
  </section>
  ${view.type ? '' : `<div class="sides">${side('Pessoal')}${side('Empresa')}</div>`}
  ${late.length || due.length ? `<div class="alerts">
    ${late.length ? `<button type="button" class="alert late" data-act="show-late">${icon('alert')}<span><b>${plural(late.length, 'conta atrasada', 'contas atrasadas')}</b><small>${money(sum(late, b => b.open))}</small></span>${icon('right')}</button>` : ''}
    ${due.length ? `<button type="button" class="alert now" data-act="show-today">${icon('clock')}<span><b>${plural(due.length, 'conta vence hoje', 'contas vencem hoje')}</b><small>${money(sum(due, b => b.open))}</small></span>${icon('right')}</button>` : ''}
  </div>` : ''}
  <div class="columns"><div>
    <section class="panel"><div class="panel-head"><h2>${current ? 'Próximos 7 dias' : 'Contas em aberto'}</h2></div>
      ${next.length ? billList(next.slice(0, 6)) : empty(current ? 'Nada vence nos próximos 7 dias.' : 'Nada em aberto neste mês.')}
      ${more('expenses', next.length > 6 ? `Ver todas (mais ${next.length - 6})` : 'Ver todas as despesas')}</section>
  </div><div>
    <section class="panel"><div class="panel-head"><h2>Onde mais gastou</h2></div>${list.length ? bars(categories.slice(0, 5), 'category', true) + more('reports', 'Ver relatórios') : empty('Nenhuma despesa neste mês.')}</section>
    ${invoices.length ? `<section class="panel"><div class="panel-head"><h2>Faturas do mês</h2></div><ul class="bills">${invoices.map(x => `<li class="bill"><button type="button" class="bill-main invoice-line" data-act="invoice" data-id="${esc(x.cardId)}" data-month="${x.month}"><span class="chip" style="background:${cardColor(x.card)}"></span><span class="bill-text"><b>${esc(x.card?.name || 'Cartão removido')}</b><small>${view.type ? `Parte ${ofType()} · ` : ''}Vence ${dayMonth(x.due)}</small></span><span class="bill-value"><b>${money(x.amount)}</b><small>${x.status === 'pago' ? 'Paga' : x.status === 'parcial' ? `falta ${money(x.open)}` : 'Em aberto'}</small></span></button></li>`).join('')}</ul></section>` : ''}
  </div></div>`;
}
/** Compromissos já lançados para os meses seguintes. */
function upcoming() {
  const start = c.shiftMonth(monthOf(today()), 1), future = {};
  for (const b of openBillsOf(st.expenses.filter(inType))) if (monthOf(b.due) >= start) { const f = future[monthOf(b.due)] ??= { n: 0, v: 0 }; f.n++; f.v += b.open; }
  const list = Object.entries(future).sort().slice(0, 6);
  return `<section class="panel"><div class="panel-head"><h2>Próximos meses</h2></div>${list.length ? `<ul class="bills">${list.map(([k, f]) => `<li class="bill"><button type="button" class="bill-main" data-act="go-month" data-id="${k}"><span class="bill-text"><b>${cap(monthName(k))}</b><small>${plural(f.n, 'conta', 'contas')}</small></span><span class="bill-value"><b>${money(f.v)}</b></span></button></li>`).join('')}</ul>` : empty('Nenhum compromisso programado.')}</section>`;
}

/* ---------- Despesas ---------- */
function expenses() {
  const now = today(), q = c.fold($('fSearch').value), payment = $('fPayment').value, category = $('fCategory').value, from = $('fFrom').value, to = $('fTo').value;
  const select = $('fCategory'), names = [...new Set([...st.categories, ...st.expenses.map(e => e.category)])].sort((a, b) => a.localeCompare(b));
  select.innerHTML = '<option value="">Todas</option>' + names.map(n => `<option${n === category ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const period = from || to, [start, end] = ranges(view.month), current = view.month === monthOf(now);
  $('expensesMonth').innerHTML = period ? `<p class="period-note">Mostrando ${from ? `de ${br(from)}` : 'tudo'} ${to ? `até ${br(to)}` : 'em diante'}, em qualquer mês.</p>` : monthNav();

  $('expensesScope').innerHTML = scopeNav();
  const inPeriod = e => period ? (!from || dueOf(e) >= from) && (!to || dueOf(e) <= to) : inRange(start, end)(e) || (current && isOpen(e) && dueOf(e) < start);
  // Filtra as compras antes de agrupar: a fatura aparece com o valor só do que foi encontrado.
  const filtered = q || category;
  const match = e => inType(e) && (!category || e.category === category) && (!payment || (e.cardId ? c.CARD : c.BANK) === payment)
    && (!q || c.fold([e.description, e.category, e.subcategory, e.note, st.cards.find(x => x.id === e.cardId)?.name].join(' ')).includes(q));
  const bills = c.billsOf(st.expenses.filter(e => inPeriod(e) && match(e)), st.cards).filter(b => !view.status || (b.status === 'pago') === (view.status === 'pago'));
  const groups = [['Atrasadas', b => b.status !== 'pago' && b.due < now], ['Vencem hoje', b => b.status !== 'pago' && b.due === now], ['A vencer', b => b.status !== 'pago' && b.due > now], ['Pagas', b => b.status === 'pago']];
  document.querySelectorAll('[data-act="status"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === view.status)));
  const active = [payment, category, period].filter(Boolean).length;
  $('filterCount').textContent = active ? ` (${active})` : '';
  $('expensesList').innerHTML = bills.length ? `
    ${filtered || active ? `<p class="inline-figures"><span>Encontrado: <b>${money(sum(bills, b => b.amount))}</b></span><span>Em aberto: <b>${money(sum(bills, b => b.open))}</b></span></p>` : ''}
    ${filtered && bills.some(b => b.kind === 'invoice') ? '<p class="muted">As faturas mostram só as compras que combinam com a busca.</p>' : ''}
    ${groups.map(([name, test]) => { const g = bills.filter(test); return g.length ? `<section class="panel"><div class="panel-head"><h2>${name}</h2><b class="group-total">${money(sum(g, b => name === 'Pagas' ? b.amount : b.open))}</b></div>${billList(g, true)}</section>` : ''; }).join('')}`
    : `<section class="panel">${empty(filtered || payment || view.status || period ? 'Nada encontrado com esses filtros.' : 'Nenhuma despesa neste mês.', filtered || payment || view.status || period ? '<button type="button" class="btn" data-act="clear-filters">Limpar filtros</button>' : '<button type="button" class="btn" data-act="new">Adicionar despesa</button>')}</section>`;
}

/* ---------- Cartões e fatura ---------- */
function cards() {
  return head('Cartões', `<button type="button" class="btn primary" data-act="new-card">${icon('plus')}Novo cartão</button>`, monthNav()) + (st.cards.length ? `<div class="card-grid">${st.cards.map(card => {
    const inv = c.invoicesOf(st.expenses.filter(e => e.cardId === card.id && monthOf(dueOf(e)) === view.month), st.cards)[0];
    const used = c.cardUsed(st.expenses, card.id), limit = Math.max(0, +card.limit || 0), hex = cardColor(card);
    const [kind, label] = inv ? stateOf(inv) : ['', 'Sem compras'];
    return `<article class="panel card-item" style="--c:${hex}"><button type="button" class="plastic" data-act="invoice" data-id="${esc(card.id)}" data-month="${view.month}">
      <span class="plastic-top"><span class="chip"></span><span><b>${esc(card.name)}</b><small>${esc([card.bank, `fecha dia ${card.closing}`, `vence dia ${card.due}`].filter(Boolean).join(' · '))}</small></span></span>
      <span><small>Fatura do mês</small><strong>${money(inv?.amount || 0)}</strong></span></button>
      <div class="card-body"><p class="state-line ${kind}">${label || 'Em aberto'}${inv?.status === 'parcial' ? `, falta ${money(inv.open)}` : ''}</p>
      ${limit ? `${meter(used, limit, `${money(used)} usados de ${money(limit)}`)}<p class="split ${used > limit ? 'over' : ''}"><span>${money(used)} usados</span><span>${used > limit ? `${money(used - limit)} acima do limite` : `${money(limit - used)} livres`}</span></p>` : `<p class="muted">Limite não informado. ${money(used)} usados.</p>`}
      <div class="row"><button type="button" class="btn" data-act="invoice" data-id="${esc(card.id)}" data-month="${view.month}">Ver fatura</button><button type="button" class="btn ghost" data-act="edit-card" data-id="${esc(card.id)}">Editar</button></div></div></article>`;
  }).join('')}</div>` : `<section class="panel">${empty('Cadastre seus cartões para acompanhar limite e faturas.', '<button type="button" class="btn primary" data-act="new-card">Cadastrar cartão</button>')}</section>`);
}
const invoiceItems = (cardId, month) => st.expenses.filter(e => e.cardId === cardId && monthOf(dueOf(e)) === month);
function invoice(cardId) {
  const card = st.cards.find(x => x.id === cardId), items = invoiceItems(cardId, view.month), inv = c.invoicesOf(items, st.cards)[0];
  const title = card?.name || 'Cartão removido';
  return `<button type="button" class="link back" data-act="page" data-id="cards">${icon('left')}Cartões</button>` + head(esc(title), '', monthNav()) + (inv ? `
  <section class="panel invoice-head"><p>Fatura com vencimento em ${br(inv.due)}</p><strong class="big">${money(inv.amount)}</strong>
    ${meter(inv.paid, inv.amount, `${money(inv.paid)} pagos de ${money(inv.amount)}`)}<p class="split"><span>${money(inv.paid)} pagos</span><span>${money(inv.open)} em aberto</span></p>
    ${new Set(items.map(e => e.type)).size > 1 ? `<dl class="figures inside">${['Pessoal', 'Empresa'].map(t => `<div><dt>${t}</dt><dd>${money(c.total(items.filter(e => e.type === t)))}</dd></div>`).join('')}</dl>` : ''}
    <div class="row">${inv.status !== 'pago' ? `<button type="button" class="btn primary" data-act="pay" data-id="${esc(cardId)}" data-month="${view.month}">Pagar fatura</button>` : ''}${inv.paid > c.EPS ? `<button type="button" class="btn ghost" data-act="reopen-invoice" data-id="${esc(cardId)}">Desfazer pagamento</button>` : ''}</div></section>
  <section class="panel"><div class="panel-head"><h2>${plural(items.length, 'lançamento', 'lançamentos')}</h2></div><ul class="bills">${[...items].sort((a, b) => b.date.localeCompare(a.date)).map(purchaseRow).join('')}</ul></section>`
    : `<section class="panel">${empty('Nenhuma compra nesta fatura.')}</section>`);
}

/* ---------- Calendário ---------- */
function calendar() {
  const now = today(), m = view.month, first = m + '-01', byDay = {};
  const bills = c.billsOf(st.expenses.filter(e => inType(e) && monthOf(dueOf(e)) === m), st.cards);
  for (const b of bills) (byDay[b.due] ??= []).push(b);
  if (monthOf(view.day) !== m) view.day = m === monthOf(now) ? now : Object.keys(byDay).sort()[0] || first;
  const cells = '<span></span>'.repeat(c.toDate(first).getDay()) + Array.from({ length: c.daysIn(+m.slice(0, 4), +m.slice(5)) }, (_, i) => {
    const day = c.addDays(first, i), list = byDay[day] || [], open = sum(list, b => b.open);
    const kind = !list.length ? '' : open <= c.EPS ? 'ok' : day < now ? 'late' : day === now ? 'now' : 'next';
    const text = { ok: 'tudo pago', late: 'em atraso', now: 'vence hoje', next: 'a vencer' }[kind];
    return `<button type="button" class="day ${kind} ${day === now ? 'is-today' : ''}" data-act="day" data-id="${day}" aria-pressed="${day === view.day}" aria-label="${br(day)}${text ? `, ${text}, ${money(open)}` : ''}"><span>${i + 1}</span>${list.length ? `<small>${open > c.EPS ? Math.round(open).toLocaleString('pt-BR') : icon('check')}</small>` : ''}</button>`;
  }).join('');
  const chosen = byDay[view.day] || [];
  return head('Calendário', '', monthNav()) + scopeNav() + `<div class="columns"><div><section class="panel"><div class="weekdays">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(x => `<span>${x}</span>`).join('')}</div><div class="days">${cells}</div>
    <p class="legend"><span class="late">Atrasado</span><span class="now">Vence hoje</span><span class="next">A vencer</span><span class="ok">Pago</span></p></section></div>
    <div><section class="panel"><div class="panel-head"><div><h2>${cap(c.toDate(view.day).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }))}</h2></div></div>${chosen.length ? billList(chosen) : empty('Nenhum vencimento neste dia.')}</section></div></div>`;
}

/* ---------- Relatórios ---------- */
function reportRange() {
  if (view.reportPeriod === 'month') return { range: ranges(view.month), before: ranges(c.shiftMonth(view.month, -1)), name: 'mês anterior' };
  const s = c.weekStart(today(), view.reportPeriod === 'week' ? 0 : -1);
  return { range: [s, c.addDays(s, 6)], before: [c.addDays(s, -7), c.addDays(s, -1)], name: 'semana anterior' };
}
const reportList = range => st.expenses.filter(e => inRange(...range)(e) && inType(e));
function reports() {
  const { range, before, name } = reportRange(), list = reportList(range), prev = c.total(reportList(before)), amount = c.total(list), now = today();
  const diff = c.cents(amount - prev), months = Array.from({ length: 6 }, (_, i) => c.shiftMonth(view.month, i - 5)).map(m => [m, c.total(reportList(ranges(m)))]), max = Math.max(...months.map(x => x[1]), 1);
  const paidIn = sum(st.expenses.filter(inType), e => c.paidDuring(e, ...range));
  const short = m => c.toDate(m + '-01').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  const option = (v, t, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${t}</option>`;
  return head('Relatórios', `<button type="button" class="btn" data-act="export">${icon('download')}Exportar</button>`) + scopeNav() + `
  <div class="report-bar"><label>Período<select id="rPeriod">${option('month', 'Por mês', view.reportPeriod)}${option('week', 'Semana atual', view.reportPeriod)}${option('prevweek', 'Semana passada', view.reportPeriod)}</select></label>
  ${view.reportPeriod === 'month' ? monthNav() : `<p class="period-note">${br(range[0])} a ${br(range[1])}</p>`}</div>
  <section class="panel"><p class="muted">Total de despesas com vencimento no período</p><strong class="big">${money(amount)}</strong>
    <p>${prev > 0 ? (diff === 0 ? `Igual ao ${name}.`.replace('ao semana', 'à semana') : `${money(Math.abs(diff))} a ${diff > 0 ? 'mais' : 'menos'} que ${name === 'mês anterior' ? 'o' : 'a'} ${name} (${Math.abs(diff / prev * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%).`) : `Sem despesas ${name === 'mês anterior' ? 'no' : 'na'} ${name} para comparar.`}</p>
    <dl class="figures inside"><div><dt>Em aberto</dt><dd>${money(sum(list, remaining))}</dd></div><div><dt>Já venceu</dt><dd>${money(sum(list.filter(e => dueOf(e) < now), remaining))}</dd></div><div><dt>Saiu da conta</dt><dd>${money(paidIn)}</dd></div><div><dt>Despesas fixas</dt><dd>${money(c.total(list.filter(e => e.fixed)))}</dd></div></dl></section>
  <div class="columns"><div>
    <section class="panel"><div class="panel-head"><div><h2>Seis meses até ${short(view.month)}</h2><p>Despesas por mês de vencimento</p></div></div>
      <div class="chart">${months.map(([m, v], i) => `<button type="button" class="col ${i === 5 ? 'is-current' : ''}" data-act="report-month" data-id="${m}" data-tip="${cap(monthName(m))}: ${money(v)}" aria-label="${cap(monthName(m))}: ${money(v)}"><span class="col-plot">${i === 5 || (v === max && v > 0) ? `<b>${v >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : Math.round(v)}</b>` : ''}<i style="height:${Math.max(0, v / max * 100)}%"></i></span><small>${short(m)}</small></button>`).join('')}</div>
      <details><summary>Ver em tabela</summary><table><thead><tr><th>Mês</th><th>Total</th></tr></thead><tbody>${months.map(([m, v]) => `<tr><td>${cap(monthName(m))}</td><td>${money(v)}</td></tr>`).join('')}</tbody></table></details></section>
    <section class="panel"><div class="panel-head"><h2>Por categoria</h2></div>${list.length ? bars(groupByCategory(list), 'report-category', true) : empty('Nenhuma despesa neste período.')}</section>
  </div><div>
    ${view.type ? '' : `<section class="panel"><div class="panel-head"><h2>Pessoal e empresa</h2></div>${bars(['Pessoal', 'Empresa'].map(t => [t, c.total(list.filter(e => e.type === t))]))}</section>`}
    ${view.reportPeriod === 'month' ? upcoming() : ''}
    <section class="panel"><div class="panel-head"><h2>Forma de pagamento</h2></div>${bars([['Conta bancária', c.total(list.filter(e => !e.cardId))], ['Cartão de crédito', c.total(list.filter(e => e.cardId))]])}</section>
    <section class="panel"><div class="panel-head"><h2>Maiores despesas</h2></div>${list.length ? `<ul class="bills">${[...list].sort((a, b) => b.amount - a.amount).slice(0, 5).map(purchaseRow).join('')}</ul>` : empty('Nenhuma despesa neste período.')}</section>
  </div></div>`;
}
function showCategory(name, range) {
  const items = st.expenses.filter(e => inRange(...range)(e) && e.category === name && inType(e)).sort((a, b) => dueOf(b).localeCompare(dueOf(a)));
  $('listTitle').textContent = name;
  $('listText').textContent = `${br(range[0])} a ${br(range[1])} · ${plural(items.length, 'despesa', 'despesas')} · ${money(c.total(items))}`;
  $('listBody').innerHTML = `<ul class="bills">${items.map(purchaseRow).join('')}</ul>`;
  openDialog('listDialog');
}

/* ---------- Dízimo, categorias, histórico ---------- */
function tithe() {
  const [from, to] = ranges(view.month), paid = sum(st.expenses.filter(e => e.type === 'Pessoal'), e => c.paidDuring(e, from, to)), rate = +st.settings.tithe || 0;
  return head('Dízimo', '', monthNav()) + `<section class="hero"><p>Dízimo de ${monthName(view.month)}</p><strong class="hero-value">${money(paid * rate / 100)}</strong><p class="hero-note">${rate.toLocaleString('pt-BR')}% de ${money(paid)}, o total de despesas pessoais pagas no mês.</p></section><p><button type="button" class="link" data-act="page" data-id="settings">Mudar o percentual</button></p>`;
}
function categories() {
  const list = st.categories.filter(n => c.typeOfCategory(st, n) === view.categoryType);
  return head('Categorias', `<button type="button" class="btn primary" data-act="new-category">${icon('plus')}Nova categoria</button>`) + `
  <div class="segments" role="group" aria-label="Tipo de categoria">${['Pessoal', 'Empresa'].map(t => `<button type="button" data-act="category-type" data-id="${t}" aria-pressed="${t === view.categoryType}">${t}</button>`).join('')}</div>
  <section class="panel">${list.length ? `<ul class="bills">${list.map(n => `<li class="bill"><button type="button" class="bill-main" data-act="edit-category" data-id="${esc(n)}"><span class="chip round" style="background:${c.colorOf(st, n)}"></span><span class="bill-text"><b>${esc(n)}</b><small>${esc((st.subcategories[n] || []).join(', ') || 'Sem subcategorias')}</small></span><span class="bill-value">${icon('right')}</span></button></li>`).join('')}</ul>` : empty('Nenhuma categoria deste tipo.')}</section>`;
}
function activity() {
  const list = st.activityLog.slice(0, 100);
  return head('Histórico') + `<section class="panel">${list.length ? `<ul class="bills">${list.map(x => { const t = new Date(+x.timestamp || 0); return `<li class="bill"><div class="bill-main"><span class="bill-date">${dayMonth(c.iso(t))}<small>${t.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small></span><span class="bill-text"><b>${esc(x.description)}</b><small>${esc([x.action, x.details].filter(Boolean).join(' · '))}</small><small>${esc([x.type, x.cardName || x.payment].filter(Boolean).join(' · '))}</small></span><span class="bill-value"><b>${money(x.amount)}</b></span></div></li>`; }).join('')}</ul>` : empty('Lançamentos, pagamentos e exclusões aparecem aqui.')}</section>`;
}

/* ---------- Importação e configurações ---------- */
function imports() {
  const ready = importRows.filter(r => !r.error && !r.duplicate), bad = importRows.filter(r => r.error), dup = importRows.filter(r => r.duplicate);
  $('importPreview').hidden = !importRows.length;
  if (!importRows.length) return;
  $('importSummary').textContent = [plural(ready.length, 'despesa pronta', 'despesas prontas'), bad.length && `${bad.length} com erro`, dup.length && `${dup.length} já ${dup.length === 1 ? 'existe' : 'existem'}`].filter(Boolean).join(' · ');
  $('importTable').innerHTML = importRows.map(r => `<tr class="${r.error ? 'late' : r.duplicate ? 'now' : ''}"><td>${r.line}</td><td>${esc(r.description || '—')}</td><td>${money(r.amount)}</td><td>${br(r.date)}</td><td>${esc(r.category || '—')}</td><td>${esc(r.error || (r.duplicate ? 'Já existe, não será importada' : 'Pronta'))}</td></tr>`).join('');
  $('importConfirm').disabled = !ready.length;
  $('importConfirm').textContent = ready.length ? `Importar ${plural(ready.length, 'despesa', 'despesas')}` : 'Nada para importar';
}
function settings() {
  $('sTheme').value = prefs.theme; $('sContrast').checked = prefs.highContrast; $('sEasy').checked = prefs.easyTouch; $('sTithe').value = st.settings.tithe;
}

/* ---------- Navegação ---------- */
const PAGES = { dashboard, expenses, cards, invoice, calendar, reports, tithe, categories, activity, imports, settings };
const STATIC = ['expenses', 'imports', 'settings'];
const TITLES = { dashboard: 'Início', expenses: 'Despesas', cards: 'Cartões', invoice: 'Fatura', calendar: 'Calendário', reports: 'Relatórios', tithe: 'Dízimo', categories: 'Categorias', activity: 'Histórico', imports: 'Importar', settings: 'Configurações' };
const route = () => { const [page, id = ''] = location.hash.slice(1).split('/'); return PAGES[page] ? { page, id: decodeURIComponent(id) } : { page: 'dashboard', id: '' }; };
let shown = '';
function render() {
  if (!account || loading) return;
  const { page, id } = route(), key = page + id, focus = document.activeElement?.dataset?.act && !document.activeElement.closest('dialog') ? { ...document.activeElement.dataset } : null;
  document.querySelectorAll('.page').forEach(p => { p.hidden = p.id !== `page-${STATIC.includes(page) ? page : 'view'}`; });
  const html = PAGES[page](id);
  if (!STATIC.includes(page)) $('page-view').innerHTML = html;
  document.querySelectorAll('[data-nav]').forEach(b => { if (b.dataset.nav === (page === 'invoice' ? 'cards' : page)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  document.title = `${TITLES[page]} · Gestão Financeira`;
  if (shown !== key) { scrollTo(0, 0); shown = key; }
  else if (focus) [...document.querySelectorAll(`main [data-act="${focus.act}"]`)].find(b => b.dataset.id === focus.id)?.focus({ preventScroll: true });
}
function go(page, id = '') {
  const hash = `#${page}${id ? `/${encodeURIComponent(id)}` : ''}`;
  if (history.state?.dialog) { history.replaceState(null, '', hash); closeAll(); }
  else if (location.hash !== hash) history.pushState(null, '', hash);
  render();
}
addEventListener('popstate', () => { if (shown !== route().page + route().id) render(); });

/* ---------- Janela de uma despesa ---------- */
const find = id => st.expenses.find(e => e.id === id);
function showExpense(id) {
  const e = find(id); if (!e) return;
  const card = st.cards.find(x => x.id === e.cardId), status = c.statusOf(e), pays = c.paymentsOf(e);
  const refund = c.isRefund(e), series = e.installmentTotal && !e.fixed;
  const facts = [[refund ? 'Entra na fatura de' : 'Vencimento', br(dueOf(e))], e.cardId && [refund ? 'Data do estorno' : 'Data da compra', br(e.date)], e.fees && ['Juros e multa', `${money(e.fees)}, já no valor`], e.invoiceShift && ['Fatura', 'Mudada por você'], ['Categoria', e.category + (e.subcategory ? `, ${e.subcategory}` : '')], ['Tipo', e.type], e.cardId ? ['Cartão', card?.name || 'Removido'] : ['Pagamento', 'Conta bancária'],
    e.installmentTotal && ['Parcela', `${e.installmentNumber} de ${e.installmentTotal}`], e.fixed && ['Repetição', `Todo dia ${e.fixedDay || c.toDate(dueOf(e)).getDate()}${c.seriesOf(st.expenses, e).some(x => x.endless === false) ? ', encerrada' : ''}`], e.note && ['Observação', e.note]].filter(Boolean);
  $('detailTitle').textContent = e.description;
  $('detailBody').innerHTML = `<strong class="big">${money(e.amount)}</strong><p class="state-line ${refund ? 'ok' : stateOf({ status, due: dueOf(e) })[0]}">${refund ? (status === 'pago' ? 'Crédito usado na fatura' : 'Crédito na fatura') : status === 'parcial' ? `Falta pagar ${money(remaining(e))}` : stateOf({ status, due: dueOf(e) })[1] || 'Em aberto'}</p>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    ${pays.length && !refund ? `<h3>Pagamentos</h3><dl class="facts">${pays.map(p => `<div><dt>${br(p.date)}</dt><dd>${money(p.amount)}</dd></div>`).join('')}</dl>` : ''}
    <div class="row">${status !== 'pago' && !refund ? `<button type="button" class="btn primary" data-act="pay" data-id="${esc(e.id)}">Registrar pagamento</button>` : ''}${refund ? '' : `<button type="button" class="btn" data-act="edit" data-id="${esc(e.id)}">Editar</button>`}${card && !pays.length && !e.invoiceFee ? `<button type="button" class="btn" data-act="move" data-id="${esc(e.id)}">Mudar de fatura</button>` : ''}${card && !refund && !e.invoiceFee && c.refundable(st.expenses, e) > c.EPS ? `<button type="button" class="btn" data-act="refund" data-id="${esc(e.id)}">Lançar estorno</button>` : ''}${pays.length && !refund ? `<button type="button" class="btn" data-act="reopen" data-id="${esc(e.id)}">Desfazer pagamento</button>` : ''}<button type="button" class="btn danger" data-act="delete" data-id="${esc(e.id)}">Excluir</button></div>`;
  openDialog('detailDialog');
}

/* ---------- Pagamento ---------- */
let paying = null;
function openPay(id, month) {
  const items = month ? invoiceItems(id, month) : [find(id)].filter(Boolean);
  const open = sum(items, remaining); if (open <= c.EPS) return;
  const card = st.cards.find(x => x.id === id), title = month ? `Fatura ${card?.name || 'do cartão'}` : items[0].description, split = month && view.type && new Set(items.map(e => e.type)).size > 1;
  paying = { ids: items.map(e => e.id), title, month };
  $('payText').textContent = split ? `${title} inteira, com gastos pessoais e da empresa: ${money(open)} em aberto` : `${title} · ${money(open)} em aberto`;
  const f = $('payForm'); f.amount.value = c.moneyInput(open); f.date.value = today(); formError(f, ''); feeHint();
  openDialog('payDialog');
}
/** Quanto foi pago além do valor da conta. */
const payOpen = () => sum(st.expenses.filter(e => paying.ids.includes(e.id)), remaining);
function feeHint() {
  const open = payOpen(), amount = c.parseMoney($('payForm').amount.value), extra = c.cents(amount - open);
  $('payHint').textContent = extra > c.EPS ? `${money(extra)} a mais que a conta: entra como juros e multa.` : amount > 0 && extra < -c.EPS ? `Pagamento de uma parte. Continuam em aberto ${money(-extra)}.` : 'Pagou só uma parte, ou pagou com juros? Mude o valor.';
}
$('payForm').amount.addEventListener('input', feeHint);
$('payForm').onsubmit = async ev => {
  ev.preventDefault();
  const f = ev.target, items = st.expenses.filter(e => paying.ids.includes(e.id)), open = sum(items, remaining), amount = c.parseMoney(f.amount.value);
  if (!(amount > 0)) return formError(f, 'Informe o valor pago.');
  if (open <= c.EPS) return formError(f, 'Esta conta já foi paga em outro aparelho.');
  if (!c.isDate(f.date.value)) return formError(f, 'Informe a data do pagamento.');
  if (f.date.value > today()) return formError(f, 'A data do pagamento não pode ser no futuro.');
  const { title, month, ids } = paying, date = f.date.value, fees = c.cents(Math.max(0, amount - open));
  if (fees > open * .3 && !await ask({ title: 'O valor está certo?', text: `São ${money(fees)} de juros e multa em uma conta de ${money(open)}.`, options: [{ label: `Sim, paguei ${money(amount)}`, value: 1, kind: 'primary' }] })) return;
  // Depois da pergunta os dados podem ter sido atualizados por outro aparelho.
  const now = st.expenses.filter(e => ids.includes(e.id)), before = c.clone(now), full = amount >= open - c.EPS;
  if (Math.abs(sum(now, remaining) - open) > c.EPS) return formError(f, 'Esta conta mudou em outro aparelho. Confira o valor.');
  const fee = fees > c.EPS ? c.addFees(now, fees, !!month) : null;
  if (fee) { st.expenses.push(fee); now.push(fee); }
  c.pay(now, amount, date);
  log(full ? (month ? 'Fatura quitada' : 'Despesa quitada') : 'Pagamento parcial', { ...now[0], description: title, amount, ...(month ? { type: 'Cartão de crédito', category: 'Fatura' } : {}) }, fees > c.EPS ? `Com ${money(fees)} de juros e multa` : '');
  closeAll(); commit();
  toast(full ? 'Pagamento registrado.' : `Pagamento registrado. Faltam ${money(open - amount)}.`, () => { if (fee) st.expenses = st.expenses.filter(e => e.id !== fee.id); restore(before, 'Pagamento desfeito'); });
};
function restore(before, action) {
  const map = new Map(before.map(e => [e.id, e]));
  st.expenses = st.expenses.map(e => map.get(e.id) || e);
  log(action, before[0]); commit();
}
async function reopenItems(items, title) {
  const paid = sum(items, c.paidOf);
  if (!await ask({ title: 'Desfazer pagamento?', text: `${title}: ${money(paid)} voltam a ficar em aberto.`, options: [{ label: 'Desfazer pagamento', value: 1, kind: 'danger' }] })) return;
  const drop = c.reopen(items); st.expenses = st.expenses.filter(e => !drop.includes(e.id)); log('Pagamento desfeito', { ...items[0], description: title, amount: paid }); commit(); closeAll(); toast('Pagamento desfeito.');
}

/* ---------- Estorno e mudança de fatura ---------- */
let refunding = null;
function openRefund(id) {
  const e = find(id), f = $('refundForm'); if (!e) return;
  refunding = id; formError(f, '');
  $('refundText').textContent = `${e.description} · ${money(e.amount)}${e.installmentTotal ? ` · parcela ${e.installmentNumber} de ${e.installmentTotal}` : ''}`;
  f.amount.value = c.moneyInput(c.refundable(st.expenses, e)); f.date.value = today(); refundHint(); openDialog('refundDialog');
}
function refundHint() {
  const e = find(refunding), card = e && st.cards.find(x => x.id === e.cardId), date = $('refundForm').date.value;
  $('refundHint').textContent = card && c.isDate(date) ? `O valor será descontado da fatura que vence em ${br(c.cardDue(date, card))}.` : '';
}
$('refundForm').addEventListener('input', refundHint);
$('refundForm').onsubmit = ev => {
  ev.preventDefault();
  const f = ev.target, e = find(refunding), card = e && st.cards.find(x => x.id === e.cardId), amount = c.parseMoney(f.amount.value);
  if (!card) return formError(f, 'Esta compra foi mudada em outro aparelho.');
  const max = c.refundable(st.expenses, e);
  if (!(amount > 0) || amount > max + c.EPS) return formError(f, `Informe um valor entre R$ 0,01 e ${money(max)}.`);
  if (!c.isDate(f.date.value)) return formError(f, 'Informe a data do estorno.');
  const r = c.createRefund(e, amount, f.date.value, card);
  st.expenses.push(r); log('Estorno lançado', r); closeAll(); commit();
  toast(`Estorno na fatura de ${monthName(monthOf(r.dueDate))}.`, () => { st.expenses = st.expenses.filter(x => x.id !== r.id); log('Estorno desfeito', r); commit(); });
};
async function moveExpense(id) {
  const e = find(id), card = e && st.cards.find(x => x.id === e.cardId); if (!card) return;
  const due = n => br(c.addMonths(monthOf(dueOf(e)) + '-01', n, card.due)), next = e.installmentTotal && !e.fixed ? c.followingOf(st.expenses, e).filter(x => x.cardId === card.id && !c.paymentsOf(x).length) : [e];
  const pick = await ask({ title: 'Mudar para qual fatura?', text: `${e.description}, ${money(e.amount)}. Hoje está na que vence em ${br(dueOf(e))}.`, options: [
    { label: `Próxima, vence em ${due(1)}`, value: [1, [e]] }, next.length > 1 && { label: `Próxima, junto com as parcelas seguintes (${next.length})`, value: [1, next] },
    { label: `Anterior, vence em ${due(-1)}`, value: [-1, [e]] }, next.length > 1 && { label: `Anterior, junto com as parcelas seguintes (${next.length})`, value: [-1, next] }].filter(Boolean) });
  if (!pick) return;
  const ids = pick[1].map(x => x.id), items = st.expenses.filter(x => ids.includes(x.id)), before = c.clone(items);
  if (!items.length) return;
  c.moveInvoice(items, card, pick[0]); log('Mudou de fatura', items[0], `Vence em ${br(items[0].dueDate)}`); closeAll(); commit();
  toast(`Agora está na fatura que vence em ${br(items[0].dueDate)}.`, () => restore(before, 'Mudança de fatura desfeita'));
}

/* ---------- Formulário de despesa ---------- */
const form = $('expenseForm');
let editing = null;
function fillCategories(selected = form.category.value, sub = form.subcategory.value) {
  const names = st.categories.filter(n => c.typeOfCategory(st, n) === form.type.value);
  if (selected && !names.includes(selected) && editing && find(editing.id)?.category === selected && find(editing.id).type === form.type.value) names.push(selected);
  form.category.innerHTML = '<option value="">Escolha</option>' + names.map(n => `<option${n === selected ? ' selected' : ''}>${esc(n)}</option>`).join('');
  fillSubcategories(sub);
}
function fillSubcategories(selected = '') {
  const list = [...(st.subcategories[form.category.value] || [])];
  if (selected && !list.includes(selected) && editing && find(editing.id)?.category === form.category.value) list.push(selected);
  form.subcategory.innerHTML = '<option value="">Nenhuma</option>' + list.map(n => `<option${n === selected ? ' selected' : ''}>${esc(n)}</option>`).join('');
}
/** Ao editar uma compra que a pessoa mudou de fatura, mostra a fatura escolhida. */
const shifted = card => { const e = editing && find(editing.id); return e && (e.invoiceShift || e.invoiceFee) && e.cardId === card.id && e.date === form.date.value && dueOf(e); };
function syncForm() {
  const card = form.payment.value === c.CARD, status = form.status.value, repeat = form.repeat.value;
  const show = (id, on) => { $(id).hidden = !on; };
  show('xCard', card); show('xDue', !card); show('xDate', card); show('xPart', status === 'parcial'); show('xPaidDate', status !== 'pendente');
  show('xRepeat', !editing); show('xInstallment', !editing && repeat === 'installment'); show('xFixed', !editing && repeat === 'fixed');
  const chosen = st.cards.find(x => x.id === form.cardId.value);
  $('cardHint').textContent = !card ? '' : !st.cards.length ? 'Cadastre um cartão em Cartões.' : chosen && c.isDate(form.date.value) ? `Entra na fatura que vence em ${br(shifted(chosen) || c.cardDue(form.date.value, chosen))}.` : '';
  const anchor = card ? form.date.value : form.dueDate.value;
  $('fixedHint').textContent = c.isDate(anchor) ? `Repete todo dia ${c.toDate(anchor).getDate()} até você encerrar.` : '';
  const n = +form.installments.value, start = +form.installmentStart.value, amount = c.parseMoney(form.amount.value), each = form.installmentValueMode.value === 'each';
  $('installmentHint').textContent = amount && n >= 2 && start >= 1 && start <= n ? `Cria ${plural(n - start + 1, 'parcela', 'parcelas')} de ${money(each ? amount : amount / n)}${start > 1 ? `, da ${start}ª à ${n}ª` : ''}.` : '';
}
function openForm(e = null, scope = 'one') {
  editing = e ? { id: e.id, scope } : null;
  form.reset(); formError(form, ''); $('voiceNote').textContent = '';
  $('formTitle').textContent = !e ? 'Nova despesa' : scope === 'following' ? 'Editar esta e as próximas' : 'Editar despesa';
  form.cardId.innerHTML = st.cards.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('') || '<option value="">Nenhum cartão</option>';
  if (e) {
    form.type.value = e.type === 'Empresa' ? 'Empresa' : 'Pessoal';
    form.description.value = e.description; form.amount.value = c.moneyInput(e.amount); form.date.value = e.date; form.dueDate.value = dueOf(e); form.note.value = e.note || '';
    form.payment.value = e.cardId ? c.CARD : c.BANK;
    if (e.cardId) form.cardId.value = e.cardId;
    form.status.value = c.statusOf(e);
    form.paidDate.value = c.paymentsOf(e).at(-1)?.date || today();
    form.paidPart.value = c.statusOf(e) === 'parcial' ? c.moneyInput(c.paidOf(e)) : '';
    fillCategories(e.category, e.subcategory);
  } else {
    form.date.value = form.dueDate.value = form.paidDate.value = today();
    form.type.value = view.type || 'Pessoal'; fillCategories('', '');
  }
  syncForm(); openDialog('expenseDialog');
  if (!e) form.description.focus();
}
form.addEventListener('input', syncForm);
form.addEventListener('change', e => {
  if (e.target.name === 'type') fillCategories();
  if (e.target.name === 'category') fillSubcategories();
  // Numa despesa nova há uma data só: trocar a forma de pagamento leva junto o que já foi digitado.
  if (e.target.name === 'payment' && !editing) { if (form.payment.value === c.CARD) form.date.value = form.dueDate.value; else form.dueDate.value = form.date.value; }
  syncForm();
});
form.onsubmit = ev => {
  ev.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const was = editing && find(editing.id);
  if (editing) f.repeat = 'none';
  if (f.payment !== c.CARD && (!was || (!was.cardId && was.date === dueOf(was)))) f.date = f.dueDate;
  const error = c.validateExpense(f, st.cards);
  if (error) return formError(form, error);
  if (editing) {
    const e = c.updateExpense(st.expenses, editing.id, f, editing.scope, st.cards);
    if (!e) return formError(form, 'Esta despesa foi excluída em outro aparelho.');
    log('Despesa editada', e, editing.scope === 'following' ? 'Esta e as próximas' : '');
    closeAll(); commit(); toast('Alterações salvas.');
  } else {
    const list = c.createExpenses(f, st.cards);
    st.expenses.push(...list); log('Despesa lançada', list[0], f.repeat === 'fixed' ? 'Despesa fixa' : f.repeat === 'installment' ? plural(list.length, 'parcela', 'parcelas') : '');
    closeAll(); commit();
    const ids = new Set(list.map(e => e.id));
    toast(`Despesa salva em ${monthName(monthOf(dueOf(list[0])))}.`, () => { st.expenses = st.expenses.filter(e => !ids.has(e.id)); log('Lançamento desfeito', list[0]); commit(); });
  }
};
async function editExpense(id) {
  const e = find(id); if (!e) return;
  const next = c.followingOf(st.expenses, e).length;
  const scope = next > 1 ? await ask({ title: 'O que você quer editar?', text: e.description, options: [{ label: 'Só esta', value: 'one' }, { label: `Esta e as próximas (${next})`, value: 'following' }] }) : 'one';
  if (scope) { closeDialog('detailDialog'); openForm(e, scope); }
}
async function deleteExpense(id) {
  const e = find(id); if (!e) return;
  const all = c.seriesOf(st.expenses, e), next = c.followingOf(st.expenses, e);
  const mode = await ask({
    title: 'Excluir despesa?', text: `${e.description}, ${money(e.amount)}`,
    options: all.length > 1 ? [{ label: 'Só esta', value: 'one', kind: 'danger' }, (next.length > 1 || e.fixed) && { label: e.fixed ? 'Encerrar: esta e todas as próximas' : `Esta e as próximas (${next.length})`, value: 'next', kind: 'danger' }, all.length > next.length && { label: `Todas, inclusive as anteriores (${all.length})`, value: 'all', kind: 'danger' }].filter(Boolean) : [{ label: 'Excluir', value: 'one', kind: 'danger' }],
  });
  if (!mode) return;
  const gone = mode === 'one' ? [e] : mode === 'next' ? next : all, ids = new Set(gone.map(x => x.id));
  const kept = mode === 'next' && e.fixed ? all.filter(x => !ids.has(x.id)) : [], marks = kept.map(x => [x.id, x.endless]);
  kept.forEach(x => { x.endless = false; }); // não criar os próximos meses de novo
  st.expenses = st.expenses.filter(x => !ids.has(x.id));
  log('Despesa excluída', e, gone.length > 1 ? plural(gone.length, 'lançamento', 'lançamentos') : '');
  closeAll(); commit();
  toast(gone.length > 1 ? `${gone.length} lançamentos excluídos.` : 'Despesa excluída.', () => { st.expenses.push(...gone); for (const [x, v] of marks) { const k = find(x); if (k) { if (v === undefined) delete k.endless; else k.endless = v; } } log('Exclusão desfeita', e); commit(); });
}

/* ---------- Cartão e categoria ---------- */
const swatches = (box, list, chosen) => { $(box).innerHTML = list.map(p => `<label class="swatch" title="${p.name}"><input type="radio" name="color" value="${p.value}"${p.value === chosen ? ' checked' : ''}><span style="background:${p.hex}"></span><em class="sr">${p.name}</em></label>`).join(''); };
let editingCard = null, editingCategory = null, subs = [];
function openCard(id = null) {
  const card = st.cards.find(x => x.id === id), f = $('cardForm');
  editingCard = card?.id || null; f.reset(); formError(f, '');
  $('cardTitle').textContent = card ? 'Editar cartão' : 'Novo cartão'; $('deleteCard').hidden = !card;
  if (card) { f.name.value = card.name; f.bank.value = card.bank || ''; f.limit.value = +card.limit ? c.moneyInput(card.limit) : ''; f.closing.value = card.closing; f.due.value = card.due; }
  const free = c.PALETTE.find(p => !st.cards.some(x => x.color === p.key)) || c.PALETTE[0];
  swatches('cardColors', c.PALETTE.map(p => ({ ...p, value: p.key })), card ? c.PALETTE.find(p => p.hex === cardColor(card)).key : free.key);
  openDialog('cardDialog');
}
$('cardForm').onsubmit = ev => {
  ev.preventDefault();
  const f = Object.fromEntries(new FormData(ev.target)), name = f.name.trim(), day = v => Number.isInteger(+v) && +v >= 1 && +v <= 31;
  if (!name) return formError(ev.target, 'Informe o nome do cartão.');
  if (!day(f.closing) || !day(f.due)) return formError(ev.target, 'Fechamento e vencimento precisam ser dias de 1 a 31.');
  if (f.limit.trim() && !(c.parseMoney(f.limit) > 0)) return formError(ev.target, 'Informe um limite válido ou deixe em branco.');
  if (st.cards.some(x => x.id !== editingCard && c.fold(x.name) === c.fold(name))) return formError(ev.target, 'Já existe um cartão com esse nome.');
  const values = { name, bank: f.bank.trim(), limit: c.parseMoney(f.limit), closing: +f.closing, due: +f.due, color: f.color };
  const card = st.cards.find(x => x.id === editingCard);
  let moved = 0;
  if (card) { const dates = card.closing !== values.closing || card.due !== values.due; Object.assign(card, values); if (dates) moved = c.moveOpenPurchases(st.expenses, card); }
  else st.cards.push({ id: c.uid(), ...values });
  closeAll(); commit(); toast(moved ? `Cartão salvo. ${plural(moved, 'compra em aberto mudou', 'compras em aberto mudaram')} de vencimento.` : 'Cartão salvo.');
};
$('deleteCard').onclick = async () => {
  const id = editingCard, n = st.expenses.filter(e => e.cardId === id).length, card = st.cards.find(x => x.id === id);
  if (n) return formError($('cardForm'), `Este cartão tem ${plural(n, 'compra registrada', 'compras registradas')}. Exclua ou mude essas compras antes de remover o cartão.`);
  if (await ask({ title: 'Excluir cartão?', text: card.name, options: [{ label: 'Excluir', value: 1, kind: 'danger' }] })) { st.cards = st.cards.filter(x => x.id !== id); closeAll(); commit(); toast('Cartão excluído.'); }
};
function drawSubs() {
  $('subList').innerHTML = subs.map((s, i) => `<li><input aria-label="Nome da subcategoria" maxlength="40" value="${esc(s.name)}" data-sub="${i}"><button type="button" class="icon-btn" data-sub-del="${i}" aria-label="Remover ${esc(s.name || 'subcategoria')}">${icon('x')}</button></li>`).join('');
}
function openCategory(name = null) {
  const f = $('categoryForm'); editingCategory = name; f.reset(); formError(f, '');
  $('categoryTitle').textContent = name ? 'Editar categoria' : 'Nova categoria'; $('deleteCategory').hidden = !name;
  f.name.value = name || ''; f.type.value = name ? c.typeOfCategory(st, name) : view.categoryType;
  subs = name ? (st.subcategories[name] || []).map(s => ({ from: s, name: s })) : []; drawSubs();
  const current = name ? c.colorOf(st, name) : (c.PALETTE.find(p => !st.categories.some(n => c.colorOf(st, n) === p.hex)) || c.PALETTE[0]).hex;
  swatches('categoryColors', c.PALETTE.map(p => ({ ...p, value: p.hex })), current);
  openDialog('categoryDialog');
}
$('subList').oninput = e => { if (e.target.dataset.sub) subs[e.target.dataset.sub].name = e.target.value; };
$('subList').onclick = e => { const b = e.target.closest('[data-sub-del]'); if (b) { subs.splice(+b.dataset.subDel, 1); drawSubs(); } };
$('addSub').onclick = () => { subs.push({ from: null, name: '' }); drawSubs(); $('subList').lastElementChild.querySelector('input').focus(); };
$('categoryForm').onsubmit = ev => {
  ev.preventDefault();
  const f = Object.fromEntries(new FormData(ev.target)), name = f.name.trim(), list = subs.map(s => ({ ...s, name: s.name.trim() })).filter(s => s.name);
  if (!name) return formError(ev.target, 'Informe o nome da categoria.');
  if (st.categories.some(n => n !== editingCategory && c.fold(n) === c.fold(name))) return formError(ev.target, 'Já existe uma categoria com esse nome.');
  if (new Set(list.map(s => c.fold(s.name))).size !== list.length) return formError(ev.target, 'Há subcategorias repetidas.');
  c.saveCategory(st, editingCategory, { name, type: f.type, color: f.color || (editingCategory ? c.colorOf(st, editingCategory) : c.PALETTE[0].hex), subs: list });
  view.categoryType = f.type; closeAll(); commit(); toast('Categoria salva.');
};
$('deleteCategory').onclick = async () => {
  const name = editingCategory, n = st.expenses.filter(e => e.category === name).length;
  if (await ask({ title: `Excluir ${name}?`, text: n ? `${plural(n, 'despesa continua', 'despesas continuam')} com esse nome. Só não dá mais para escolher a categoria em novas despesas.` : '', options: [{ label: 'Excluir', value: 1, kind: 'danger' }] })) { c.removeCategory(st, name); closeAll(); commit(); toast('Categoria excluída.'); }
};

/* ---------- Ações dos botões ---------- */
const showBills = (title, test) => {
  const bills = openBillsOf(st.expenses.filter(inType)).filter(test);
  $('listTitle').textContent = title; $('listText').textContent = `${plural(bills.length, 'conta', 'contas')} · ${money(sum(bills, b => b.open))} em aberto`; $('listBody').innerHTML = billList(bills); openDialog('listDialog');
};
const ACTIONS = {
  page: id => go(id),
  month: id => { view.month = +id ? c.shiftMonth(view.month, +id) : monthOf(today()); render(); },
  'go-month': id => { view.month = id; go('expenses'); },
  'report-month': id => { view.month = id; view.reportPeriod = 'month'; render(); },
  scope: id => { view.type = id; render(); },
  day: id => { view.day = id; render(); },
  status: id => { view.status = id; render(); },
  new: () => openForm(), expense: showExpense, refund: openRefund, move: moveExpense, edit: editExpense, delete: deleteExpense,
  pay: (id, b) => openPay(id, b.dataset.month),
  reopen: id => { const e = find(id); if (e) return reopenItems([e], e.description); },
  'reopen-invoice': id => reopenItems(invoiceItems(id, view.month), `Fatura ${st.cards.find(x => x.id === id)?.name || ''}`),
  invoice: (id, b) => { if (b.dataset.month) view.month = b.dataset.month; go('invoice', id); },
  'show-late': () => showBills('Contas atrasadas', b => b.due < today()),
  'show-today': () => showBills('Vencem hoje', b => b.due === today()),
  category: id => showCategory(id, ranges(view.month)),
  'report-category': id => showCategory(id, reportRange().range),
  'new-card': () => openCard(), 'edit-card': openCard, 'new-category': () => openCategory(), 'edit-category': openCategory,
  'category-type': id => { view.categoryType = id; render(); },
  'clear-filters': () => { ['fSearch', 'fPayment', 'fCategory', 'fFrom', 'fTo'].forEach(x => { $(x).value = ''; }); view.status = ''; render(); },
  export: () => download(`despesas-${reportRange().range.join('-a-')}.csv`, c.toCSV(reportList(reportRange().range), st.cards)),
  'import-template': () => download('modelo-importacao.csv', c.toCSV([], [])),
  backup: () => saveBackup(st, `copia-gestao-financeira-${today()}.json`),
  'old-backup': async () => {
    try { const old = await store.oldBackup(); if (old) saveBackup(old, 'copia-antes-da-reforma.json'); else toast('Não há cópia antiga nesta conta.'); }
    catch { toast('Não foi possível baixar. Confira sua internet.'); }
  },
  more: () => openDialog('moreDialog'),
  logout,
};
document.addEventListener('click', e => {
  const nav = e.target.closest('[data-nav]'); if (nav) return go(nav.dataset.nav);
  const b = e.target.closest('[data-act]'); if (b) ACTIONS[b.dataset.act]?.(b.dataset.id, b);
});
function download(name, text, type = 'text/csv') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
['fSearch', 'fPayment', 'fCategory', 'fFrom', 'fTo'].forEach(id => $(id).addEventListener('input', render));
document.addEventListener('change', e => {
  if (e.target.id === 'rPeriod') { view.reportPeriod = e.target.value; render(); $('rPeriod').focus(); }
});
$('sTheme').onchange = () => applyPrefs({ theme: $('sTheme').value });
$('sContrast').onchange = () => applyPrefs({ highContrast: $('sContrast').checked });
$('sEasy').onchange = () => applyPrefs({ easyTouch: $('sEasy').checked });
$('titheForm').onsubmit = e => {
  e.preventDefault(); const n = Number($('sTithe').value);
  if ($('sTithe').value === '' || !(n >= 0 && n <= 100)) return formError(e.target, 'Informe um percentual de 0 a 100.');
  formError(e.target, ''); st.settings.tithe = n; commit(); toast('Percentual salvo.');
};
$('importFile').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  $('importError').hidden = true; importRows = [];
  try {
    const bytes = await file.arrayBuffer(); let text;
    // O Excel em português costuma salvar CSV em Windows-1252, não em UTF-8.
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
    importRows = c.analyzeImport(text, st);
  } catch (error) { $('importError').textContent = error.message; $('importError').hidden = false; }
  e.target.value = ''; imports();
};
$('importCancel').onclick = () => { importRows = []; imports(); };
$('importConfirm').onclick = () => {
  const list = importRows.filter(r => !r.error && !r.duplicate).map(r => r.expense), ids = new Set(list.map(e => e.id));
  st.expenses.push(...list); log('Importação', { description: plural(list.length, 'despesa importada', 'despesas importadas'), amount: c.total(list) });
  importRows = []; imports(); commit();
  toast(`${plural(list.length, 'despesa importada', 'despesas importadas')}.`, () => { st.expenses = st.expenses.filter(e => !ids.has(e.id)); log('Importação desfeita', { description: plural(list.length, 'despesa', 'despesas'), amount: c.total(list) }); commit(); });
};

/* ---------- Cópia de segurança ---------- */
const saveBackup = (data, name) => download(name, JSON.stringify({ app: 'gestao-financeira', savedAt: new Date().toISOString(), data }), 'application/json');
$('restoreFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  let data;
  try { const x = JSON.parse(await file.text()); if (x.app !== 'gestao-financeira' || !Array.isArray(x.data?.expenses) || !Array.isArray(x.data?.cards)) throw 0; data = x.data; }
  catch { return toast('Este arquivo não é uma cópia de segurança deste sistema.'); }
  if (!await ask({ title: 'Restaurar esta cópia?', text: `A cópia tem ${plural(data.expenses.length, 'lançamento', 'lançamentos')}. Ela substitui os ${st.expenses.length} que estão no sistema agora, em todos os aparelhos.`, options: [{ label: 'Substituir pelos dados da cópia', value: 1, kind: 'danger' }] })) return;
  const before = c.clone(st);
  store.replace(data); toast('Cópia restaurada.', () => store.replace(before));
};

/* ---------- Conta ---------- */
store.configure({
  change(source) { if (source === 'remote') loading = false; setLoading(); if (source === 'local' || !['settings', 'imports'].includes(route().page) || shown === '') render(); },
  status(kind, text) { document.querySelectorAll('.sync').forEach(x => { x.dataset.kind = kind; x.querySelector('span').textContent = text; }); setLoading(); },
  askLegacy: n => ask({ title: 'Usar os dados deste aparelho?', text: `Há ${plural(n, 'lançamento guardado', 'lançamentos guardados')} neste aparelho e sua conta ainda está vazia. Só aceite se eles forem seus.`, options: [{ label: 'Usar estes dados', value: true, kind: 'primary' }, { label: 'Começar do zero', value: false }] }),
});
function setLoading() {
  $('loading').hidden = !loading;
  $('loadingText').textContent = navigator.onLine ? 'Carregando suas despesas…' : 'Conecte-se à internet para carregar suas despesas neste aparelho.';
  $('content').hidden = loading;
}
onAuthStateChanged(auth, user => {
  if (user?.uid === account?.uid && $('boot').hidden) return;
  account = user; shown = ''; view.type = ''; hideToast();
  $('boot').hidden = true; $('login').hidden = !!user; $('app').hidden = !user;
  if (!user) { closeAll(); store.close(); $('page-view').innerHTML = ''; $('expensesList').innerHTML = ''; importRows = []; imports(); return; }
  document.querySelectorAll('.account').forEach(x => { x.textContent = user.email || ''; });
  loading = !store.open(user); setLoading(); render();
});
async function logout() {
  if (store.hasUnsynced() && !await ask({ title: 'Sair sem sincronizar?', text: 'Há alterações que ainda não chegaram à nuvem e serão perdidas.', options: [{ label: 'Sair mesmo assim', value: 1, kind: 'danger' }] })) return;
  history.replaceState(null, '', '#dashboard');
  closeAll(); store.forget();
  try { await signOut(auth); } catch { toast('Não foi possível sair. Tente de novo.'); }
}
const loginMessage = (text, ok) => { $('loginMessage').textContent = text; $('loginMessage').classList.toggle('ok', !!ok); };
$('loginForm').onsubmit = async ev => {
  ev.preventDefault(); const f = ev.target, b = $('loginSubmit');
  b.disabled = true; b.textContent = 'Entrando…'; loginMessage('');
  try { await signInWithEmailAndPassword(auth, f.email.value.trim(), f.password.value); f.reset(); }
  catch (error) {
    loginMessage({ 'auth/invalid-email': 'Confira o e-mail digitado.', 'auth/invalid-credential': 'E-mail ou senha incorretos.', 'auth/user-disabled': 'Esta conta está desativada.', 'auth/too-many-requests': 'Muitas tentativas. Aguarde alguns minutos.', 'auth/network-request-failed': 'Sem conexão com a internet.' }[error.code] || 'Não foi possível entrar. Tente de novo.');
  } finally { b.disabled = false; b.textContent = 'Entrar'; }
};
$('showPassword').onclick = () => { const i = $('loginForm').password, on = i.type === 'password'; i.type = on ? 'text' : 'password'; $('showPassword').textContent = on ? 'Ocultar' : 'Mostrar'; };
$('forgot').onclick = async () => {
  const email = $('loginForm').email.value.trim();
  if (!email) { loginMessage('Digite seu e-mail para receber o link.'); return $('loginForm').email.focus(); }
  try { await sendPasswordResetEmail(auth, email); loginMessage('Se o e-mail estiver cadastrado, você vai receber um link para criar outra senha.', true); }
  catch { loginMessage('Não foi possível enviar. Confira o e-mail.'); }
};

applyPrefs(); setupDialogs(); setupInstall(); bindMoney(form.amount); bindMoney(form.paidPart); bindMoney($('payForm').amount); bindMoney($('refundForm').amount); bindMoney($('cardForm').limit);
setupCalculator(form.amount); setupVoice($('voice'), form.description, $('voiceNote'));
// Se o dia virar com o app aberto, atualiza "hoje" e os atrasos.
let lastDay = today();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && lastDay !== today()) { if (view.month === monthOf(lastDay)) view.month = monthOf(today()); view.day = lastDay = today(); render(); } });
