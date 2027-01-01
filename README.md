# Gestão Financeira

Controle de despesas pessoais e da empresa. Site estático publicado no GitHub Pages, com login e dados no Firebase.

- `js/core.js`: regras financeiras (datas, faturas, pagamentos, parcelas, junção de dados). Sem tela e sem rede.
- `js/store.js`: cópia local e sincronização com a nuvem.
- `js/app.js` e `js/ui.js`: telas e componentes.
- `css/app.css`: todo o visual. As cores ficam nas variáveis do topo.
- `tests/`: testes das regras. Rode com `npm test`.

Cada envio para `main` roda os testes e publica o site. Nunca coloque lançamentos reais no código: o repositório é público.
