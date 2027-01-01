import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../js/core.js';

const card = { id: 'k', name: 'Azul', closing: 10, due: 20 };
const form = o => ({ description: 'Teste', amount: '100,00', date: '2026-12-05', dueDate: '2026-12-15', type: 'Pessoal', category: 'Moradia', subcategory: '', payment: c.BANK, cardId: '', status: 'pendente', paidDate: '2026-12-15', paidPart: '', repeat: 'none', installments: '3', installmentStart: '1', installmentValueMode: 'total', interval: 'month', note: '', ...o });

test('valores digitados no padrão brasileiro', () => {
  for (const [s, n] of [['1.500', 1500], ['1.500,50', 1500.5], ['1500.5', 1500.5], ['R$ 12,00', 12], ['1.234.567', 1234567], ['10,999', 11], ['abc', 0], ['', 0]]) assert.equal(c.parseMoney(s), n, s);
});
test('somar meses não pula fevereiro', () => {
  assert.equal(c.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(c.addMonths('2026-12-31', 1, 31), '2027-01-31');
});
test('compra no dia 31 cai na fatura seguinte, sem pular um mês', () => {
  assert.equal(c.cardDue('2027-01-31', card), '2027-02-20');
  assert.equal(c.cardDue('2027-01-10', card), '2027-01-20');
  assert.equal(c.cardDue('2027-01-26', { closing: 25, due: 5 }), '2027-03-05');
});
test('correção única das faturas que pularam um mês, sem tocar nas demais', () => {
  const st = c.normalize({ cardDueDateCorrectionVersion: 2, cards: [card], expenses: [
    { id: 'a', amount: 1, date: '2027-01-31', dueDate: '2027-03-20', cardId: 'k' },
    { id: 'b', amount: 1, date: '2026-05-02', dueDate: '2026-05-25', cardId: 'k' }] });
  assert.equal(st.expenses[0].dueDate, '2027-02-20');
  assert.equal(st.expenses[1].dueDate, '2026-05-25');
});
test('pagamento parcial, quitação e período', () => {
  const [e] = c.createExpenses(form(), []);
  c.pay([e], 30, '2026-12-31'); assert.equal(c.statusOf(e), 'parcial'); assert.equal(c.remaining(e), 70);
  c.pay([e], 70, '2027-01-01'); assert.equal(e.status, 'pago'); assert.equal(e.paidDate, '2027-01-01');
  assert.equal(c.paidDuring(e, '2026-12-01', '2026-12-31'), 30);
  assert.equal(c.paidDuring(e, '2027-01-01', '2027-01-31'), 70);
  c.reopen([e]); assert.equal(c.remaining(e), 100); assert.equal(e.paidDate, null);
});
test('quitar a fatura preserva a data do que já estava pago', () => {
  const a = c.createExpenses(form({ payment: c.CARD, cardId: 'k', status: 'pago', paidDate: '2026-12-06' }), [card])[0], b = c.createExpenses(form({ payment: c.CARD, cardId: 'k' }), [card])[0];
  c.pay([a, b], 100, '2026-12-20');
  assert.equal(a.paidDate, '2026-12-06'); assert.equal(b.paidDate, '2026-12-20');
});
test('parcelas somam o total e seguem o vencimento', () => {
  const l = c.createExpenses(form({ repeat: 'installment' }), []);
  assert.deepEqual(l.map(e => e.amount), [33.33, 33.33, 33.34]);
  assert.deepEqual(l.map(e => e.dueDate), ['2026-12-15', '2027-01-15', '2027-02-15']);
});
test('fixa no cartão entra na fatura e não consome o limite futuro', () => {
  const l = c.createExpenses(form({ repeat: 'fixed', payment: c.CARD, cardId: 'k', date: '2026-12-12' }), [card]);
  assert.equal(l.length, 24); assert.equal(l[0].dueDate, '2027-01-20');
  assert.equal(c.cardUsed(l, 'k', '2026-12-12'), 100);
});
test('editar esta e as próximas move o dia e respeita as já pagas', () => {
  const l = c.createExpenses(form({ repeat: 'installment', installments: '4' }), []);
  c.pay([l[2]], 25, '2026-12-01');
  c.updateExpense(l, l[1].id, form({ amount: '40', dueDate: '2027-01-31', date: '2027-01-05' }), 'following', []);
  assert.deepEqual(l.map(e => e.dueDate), ['2026-12-15', '2027-01-31', '2027-02-15', '2027-03-31']);
  assert.deepEqual(l.map(e => e.amount), [25, 40, 25, 40]);
});
test('editar a data de pagamento muda o mês em que ele conta', () => {
  const [e] = c.createExpenses(form({ status: 'pago' }), []);
  c.updateExpense([e], e.id, form({ status: 'pago', paidDate: '2027-01-02' }), 'one', []);
  assert.equal(c.paidDuring(e, '2027-01-01', '2027-01-31'), 100);
  assert.equal(c.paidDuring(e, '2026-12-01', '2026-12-31'), 0);
});
test('validação', () => {
  assert.equal(c.validateExpense(form(), []), '');
  assert.match(c.validateExpense(form({ payment: c.CARD }), []), /cartão/);
  assert.match(c.validateExpense(form({ status: 'parcial', paidPart: '100' }), []), /já pago/);
  assert.match(c.validateExpense(form({ repeat: 'installment', installmentStart: '9' }), []), /parcela atual/);
});
test('editar só a cor da categoria mantém tipo e subcategorias', () => {
  const st = c.normalize({}), subs = st.subcategories['Veículo da empresa'];
  c.saveCategory(st, 'Veículo da empresa', { name: 'Veículo da empresa', type: 'Empresa', color: '#000000', subs: subs.map(s => ({ from: s, name: s })) });
  assert.equal(st.categoryTypes['Veículo da empresa'], 'Empresa');
  assert.deepEqual(st.subcategories['Veículo da empresa'], ['Parcela do carro', 'Combustível', 'Manutenção']);
});
test('renomear categoria e subcategoria atualiza os lançamentos', () => {
  const st = c.normalize({ expenses: [{ id: 'a', amount: 1, date: '2026-12-01', category: 'Moradia', subcategory: 'Água' }] });
  c.saveCategory(st, 'Moradia', { name: 'Casa', type: 'Pessoal', color: '#111111', subs: [{ from: 'Água', name: 'Água e esgoto' }] });
  assert.deepEqual([st.expenses[0].category, st.expenses[0].subcategory], ['Casa', 'Água e esgoto']);
  assert.ok(!st.categories.includes('Moradia'));
});
test('conta nova não recebe lançamentos de ninguém', () => assert.equal(c.normalize({}).expenses.length, 0));

test('sincronização junta mudanças de dois aparelhos', () => {
  const E = (id, o) => ({ id, description: id, amount: 10, date: '2026-12-01', ...o });
  const base = c.normalize({ expenses: [E('a'), E('b'), E('c')] }), local = c.clone(base), remote = c.clone(base);
  local.expenses.push(E('novo-aqui')); local.expenses[0].description = 'editado aqui';
  c.pay([remote.expenses[0]], 10, '2026-12-02'); remote.expenses.push(E('novo-la')); remote.expenses.splice(1, 1);
  local.expenses = local.expenses.filter(e => e.id !== 'c');
  local.categories.push('Nova'); remote.categories = remote.categories.filter(x => x !== 'Lazer');
  const m = c.merge(base, local, remote);
  assert.deepEqual(m.expenses.map(e => e.id).sort(), ['a', 'novo-aqui', 'novo-la']);
  const a = m.expenses.find(e => e.id === 'a');
  assert.equal(a.description, 'editado aqui'); assert.equal(a.status, 'pago');
  assert.ok(m.categories.includes('Nova') && !m.categories.includes('Lazer'));
  assert.ok(c.same(c.merge(base, base, remote), remote));
  assert.ok(c.same(c.merge(base, local, base), local));
});
test('CSV: aspas, quebra de linha, duplicados e ida e volta', () => {
  const st = c.normalize({ cards: [card] });
  const csv = 'descricao;valor;data;tipo;categoria;pagamento;cartao;observacao\r\n"Luz; casa";1.500;05/12/2026;pessoal;moradia;conta bancaria;;"linha 1\nlinha 2"\r\nX;10;31/02/2026;Pessoal;Moradia;Conta bancária;;\r\nY;10;01/12/2026;Empresa;Moradia;Cartão de crédito;azul;';
  const r = c.analyzeImport(csv, st);
  assert.equal(r.length, 3); assert.equal(r[0].expense.amount, 1500); assert.equal(r[0].expense.note, 'linha 1\nlinha 2');
  assert.match(r[1].error, /Data/); assert.equal(r[1].line, 4); assert.equal(r[2].expense.dueDate, '2026-12-20');
  st.expenses = r.filter(x => x.expense).map(x => x.expense);
  assert.ok(c.analyzeImport(c.toCSV(st.expenses, st.cards), st).every(x => x.duplicate));
});
test('calculadora', () => {
  assert.equal(c.calculate('10,50+2×(3−1)'), 14.5); assert.equal(c.calculate('10÷4'), 2.5);
  for (const bad of ['', '1+', '5/0', '(1', '1.2.3']) assert.throws(() => c.calculate(bad), bad);
});

test('despesa fixa continua sem fim, sem duplicar e sem reviver série encerrada', () => {
  const l = c.createExpenses(form({ repeat: 'fixed', dueDate: '2027-01-31', date: '2027-01-31' }), []);
  assert.equal(c.extendFixed(l, [], '2027-01-05'), 0);
  const twin = c.clone(l);
  assert.equal(c.extendFixed(l, [], '2028-06-05'), 18); c.extendFixed(twin, [], '2028-06-05');
  assert.deepEqual(l.map(e => e.id), twin.map(e => e.id));
  assert.equal(l.at(-1).dueDate, '2030-06-30'); assert.equal(l.at(-1).status, 'pendente');
  assert.equal(new Set(l.map(e => c.monthOf(e.dueDate))).size, 42);
  l[0].endless = false; assert.equal(c.extendFixed(l, [], '2035-01-01'), 0);
  const old = Array.from({ length: 60 }, (_, i) => ({ id: 'o' + i, seriesId: 's', fixed: true, fixedDay: 10, amount: 5, description: 'x', date: c.addMonths('2022-01-10', i), dueDate: c.addMonths('2022-01-10', i) }));
  assert.equal(c.extendFixed(old.slice(0, 30), [], '2027-01-01'), 0);
  assert.ok(c.extendFixed(old, [], '2027-01-01') > 0);
});
test('separa anos antigos só quando fica grande e junta sem perder nada', () => {
  const st = { expenses: [2024, 2025, 2026, 2027].flatMap(y => Array.from({ length: 50 }, (_, i) => ({ id: `${y}-${i}`, amount: 1, date: `${y}-03-01`, dueDate: `${y}-03-01` }))) };
  assert.deepEqual(c.splitExpenses(st).parts, {});
  const s = c.splitExpenses(st, [], 8000);
  assert.deepEqual(Object.keys(s.parts), ['2024', '2025']); assert.equal(s.main.length, 100);
  assert.deepEqual(new Set(c.joinExpenses(s.main, s.parts)), new Set(st.expenses));
  assert.deepEqual(Object.keys(c.splitExpenses(st, ['2024']).parts), ['2024']);
});
test('pagamento no futuro é recusado e conta paga em parte volta pela planilha', () => {
  assert.match(c.validateExpense(form({ status: 'pago', paidDate: '2999-01-01' }), []), /futuro/);
  const st = c.normalize({}), list = c.createExpenses(form({ description: '-5% teste', status: 'parcial', paidPart: '10', paidDate: '2026-12-01' }), []);
  const [row] = c.analyzeImport(c.toCSV(list, []), st);
  assert.equal(row.error, ''); assert.equal(c.paidOf(row.expense), 10); assert.equal(row.description, '-5% teste');
});

const buy = o => c.createExpenses(form({ payment: c.CARD, cardId: 'k', ...o }), [card])[0];
test('estorno desconta da fatura, do limite e do que falta pagar', () => {
  const a = buy(), r = c.createRefund(a, 30, '2026-12-06', card), list = [a, r];
  let [inv] = c.invoicesOf(list, [card]); assert.deepEqual([inv.amount, inv.open, inv.status], [70, 70, 'pendente']);
  assert.equal(c.cardUsed(list, 'k'), 70); assert.equal(c.refundable(list, a), 70);
  c.pay(list, 20, '2026-12-19'); [inv] = c.invoicesOf(list, [card]); assert.deepEqual([inv.open, inv.paid, inv.status], [50, 20, 'parcial']);
  assert.equal(c.paidDuring(a, '2026-12-01', '2026-12-31') + c.paidDuring(r, '2026-12-01', '2026-12-31'), 20);
  c.pay(list, 50, '2026-12-20'); [inv] = c.invoicesOf(list, [card]); assert.deepEqual([inv.open, inv.status], [0, 'pago']);
  c.reopen(list); assert.equal(c.invoicesOf(list, [card])[0].open, 70);
  assert.equal(c.paidDuring(r, '2026-12-01', '2026-12-31'), 0);
  const st = c.normalize({ expenses: list, cards: [card] }); assert.equal(c.total(st.expenses), 70);
  assert.equal(c.analyzeImport(c.toCSV([r], [card]), c.normalize({ cards: [card] }))[0].error, '');
});
test('juros e multa entram na conta ou na fatura e saem ao desfazer', () => {
  const [e] = c.createExpenses(form({ repeat: 'fixed' }), []);
  c.addFees([e], 12.5, false); c.pay([e], 112.5, '2026-12-20');
  assert.deepEqual([e.amount, e.fees, e.status, c.paidOf(e)], [112.5, 12.5, 'pago', 112.5]);
  c.reopen([e]); assert.deepEqual([e.amount, e.fees, e.status], [100, undefined, 'pendente']);
  const series = c.createExpenses(form({ repeat: 'fixed' }), []); c.addFees([series[0]], 5, false); c.pay([series[0]], 105, '2026-12-20');
  c.updateExpense(series, series[0].id, form({ amount: '105,00', description: 'Novo nome', status: 'pago', paidDate: '2026-12-20' }), 'following', []);
  assert.deepEqual([series[0].amount, series[1].amount, series[1].description], [105, 100, 'Novo nome']);
  const a = buy(), fee = c.addFees([a], 8, true); assert.equal(fee.dueDate, a.dueDate);
  c.pay([a, fee], 108, '2026-12-22'); assert.equal(c.invoicesOf([a, fee], [card])[0].status, 'pago');
  assert.deepEqual(c.reopen([a, fee]), [fee.id]);
});
test('compra mudada de fatura continua lá depois de editar', () => {
  const a = buy(), due = a.dueDate; c.moveInvoice([a], card, 1); assert.equal(a.dueDate, '2027-01-20');
  c.updateExpense([a], a.id, form({ payment: c.CARD, cardId: 'k', amount: '90' }), 'one', [card]); assert.equal(a.dueDate, '2027-01-20');
  c.moveOpenPurchases([a], { ...card, due: 25 }, '2026-12-01'); assert.equal(a.dueDate, '2027-01-25');
  c.moveInvoice([a], card, -1); assert.equal(a.dueDate, due); assert.ok(!('invoiceShift' in a));
  c.moveInvoice([a], card, 1); c.updateExpense([a], a.id, form({ payment: c.CARD, cardId: 'k', date: '2026-12-11' }), 'one', [card]); assert.equal(a.dueDate, '2027-01-20'); assert.ok(!('invoiceShift' in a));
});
