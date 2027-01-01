// Peças de interface reutilizadas pelas telas.
import { calculate, moneyInput, parseMoney } from './core.js';

export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const icon = name => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* ---------- Avisos ---------- */
let toastTimer;
export function toast(text, undo) {
  const box = $('toast');
  box.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Desfazer</button>' : ''}`;
  if (undo) box.querySelector('button').onclick = () => { hideToast(); undo(); };
  box.hidden = false;
  box.hidePopover?.(); box.showPopover?.(); // por cima de janelas abertas
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 7000 : 3500);
}
export function hideToast() { const box = $('toast'); if (!box.hidden) box.hidePopover?.(); box.hidden = true; }

/* ---------- Janelas: Esc, foco e botão "voltar" do celular ---------- */
let goingBack = false;
const openDialogs = () => [...document.querySelectorAll('dialog[open]')];
export function openDialog(id) {
  const dialog = $(id);
  if (!history.state?.dialog) history.pushState({ dialog: true }, '');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  return dialog;
}
export const closeDialog = id => { if ($(id).open) $(id).close(); };
export const closeAll = () => openDialogs().reverse().forEach(d => d.close());
export function setupDialogs() {
  for (const dialog of document.querySelectorAll('dialog')) {
    // Espera um instante: muitas vezes uma janela fecha para outra abrir em seguida.
    dialog.addEventListener('close', () => setTimeout(() => {
      if (openDialogs().length || !history.state?.dialog || goingBack) return;
      goingBack = true; history.back();
    }));
    let downOnBackdrop = false;
    dialog.addEventListener('pointerdown', e => { downOnBackdrop = e.target === dialog; });
    dialog.addEventListener('click', e => {
      if (e.target.closest('[data-close]') || (downOnBackdrop && e.target === dialog && !dialog.dataset.keep)) dialog.close();
    });
  }
  addEventListener('popstate', () => {
    if (goingBack) { goingBack = false; if (openDialogs().length) history.pushState({ dialog: true }, ''); return; }
    if (!history.state?.dialog) closeAll();
  });
}

/** Pergunta com botões. Resolve com o valor escolhido ou null. */
export function ask({ title, text = '', options }) {
  const dialog = $('askDialog');
  if (dialog.open) dialog.close();
  $('askTitle').textContent = title; $('askText').textContent = text; $('askText').hidden = !text;
  $('askOptions').innerHTML = options.map((o, i) => `<button type="button" class="btn ${o.kind || ''}" data-i="${i}">${esc(o.label)}</button>`).join('') + '<button type="button" class="btn ghost" data-close>Cancelar</button>';
  return new Promise(resolve => {
    let answer = null;
    $('askOptions').onclick = e => { const b = e.target.closest('[data-i]'); if (b) { answer = options[b.dataset.i].value; dialog.close(); } };
    // O evento close chega depois; espera por ele para o histórico do navegador ficar certo.
    dialog.addEventListener('close', () => resolve(answer), { once: true });
    openDialog('askDialog');
  });
}
export function formError(form, text) {
  const box = form.querySelector('.form-error');
  box.textContent = text; box.hidden = !text;
  if (text) box.scrollIntoView({ block: 'nearest' });
}
export function bindMoney(input) {
  input.addEventListener('blur', () => { const n = parseMoney(input.value); if (n) input.value = moneyInput(n); });
}

/* ---------- Calculadora e voz ---------- */
export function setupCalculator(target) {
  let text = '', done = false;
  const show = () => { $('calcDisplay').value = text || '0'; };
  const solve = () => { try { const n = calculate(text || '0'); text = String(n).replace('.', ','); done = true; show(); return n; } catch { $('calcDisplay').value = 'Confira a conta'; return null; } };
  $('openCalc').onclick = () => { const n = parseMoney(target.value); text = n ? String(n).replace('.', ',') : ''; done = true; show(); openDialog('calcDialog'); };
  const press = k => {
    if (k === 'C') text = ''; else if (k === '⌫') text = text.slice(0, -1); else if (k === '=') return solve();
    else { if (done && /[\d,]/.test(k)) text = ''; text += k; }
    done = false; show();
  };
  $('calcKeys').innerHTML = ['C', '(', ')', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', ',', '⌫', '='].map(k => `<button type="button" class="${/[\d,]/.test(k) ? '' : 'op'}" data-k="${k}"${k === '⌫' ? ' aria-label="Apagar"' : ''}>${k}</button>`).join('');
  $('calcKeys').onclick = e => { const b = e.target.closest('[data-k]'); if (b) press(b.dataset.k); };
  $('calcDialog').addEventListener('keydown', e => {
    const k = { '*': '×', '/': '÷', '-': '−', '.': ',', Backspace: '⌫' }[e.key] || e.key;
    if (/^[\d,()+×÷−⌫=]$/.test(k)) { e.preventDefault(); press(k); }
  });
  $('useCalc').onclick = () => { const n = solve(); if (n === null) return; if (n <= 0) { $('calcDisplay').value = 'O valor precisa ser positivo'; return; } target.value = moneyInput(n); closeDialog('calcDialog'); };
}
export function setupVoice(button, input, note) {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) { button.hidden = true; return; }
  let active = null;
  button.onclick = () => {
    if (active) { active.stop(); return; }
    const r = active = new Speech();
    r.lang = 'pt-BR'; note.textContent = 'Ouvindo… fale agora.'; button.classList.add('listening');
    r.onresult = e => { const t = (e.results[0][0].transcript || '').trim(); if (t) input.value = t[0].toLocaleUpperCase('pt-BR') + t.slice(1); note.textContent = ''; };
    r.onerror = e => { note.textContent = e.error === 'not-allowed' ? 'Permita o microfone nas configurações do navegador.' : 'Não entendi. Tente de novo ou digite.'; };
    r.onend = () => { active = null; button.classList.remove('listening'); if (note.textContent.startsWith('Ouvindo')) note.textContent = ''; };
    try { r.start(); } catch { active = null; button.classList.remove('listening'); note.textContent = 'Não foi possível usar o microfone.'; }
  };
}

/* ---------- Aparência ---------- */
const PREFS = 'gf3_ui_preferences';
export let prefs = { theme: 'light', highContrast: false, easyTouch: false };
try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch { /* usa o padrão */ }
const dark = matchMedia('(prefers-color-scheme: dark)');
export function applyPrefs(change) {
  if (change) { prefs = { ...prefs, ...change }; localStorage.setItem(PREFS, JSON.stringify(prefs)); }
  const isDark = prefs.theme === 'dark' || (prefs.theme === 'auto' && dark.matches), root = document.documentElement;
  root.dataset.theme = isDark ? 'dark' : 'light';
  root.toggleAttribute('data-contrast', prefs.highContrast);
  root.toggleAttribute('data-easy', prefs.easyTouch);
  document.querySelector('meta[name="theme-color"]').content = isDark ? '#0e1512' : '#0d3b2a';
}
dark.addEventListener('change', () => applyPrefs());

/* ---------- Instalar ---------- */
export function setupInstall() {
  let prompt = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; });
  const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  document.addEventListener('click', async e => {
    if (!e.target.closest('[data-install]')) return;
    if (prompt) { prompt.prompt(); await prompt.userChoice; prompt = null; return; }
    toast(installed() ? 'O aplicativo já está instalado.' : /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'No Safari, toque em Compartilhar e em “Adicionar à Tela de Início”.' : 'No menu ⋮ do navegador, toque em “Instalar aplicativo”.');
  });
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Modo aplicativo indisponível:', error)));
}
