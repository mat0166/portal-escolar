import { html, Html } from '../core/html.ts';

/** Gráficos em SVG gerados no servidor (sem bibliotecas nem scripts de terceiros).
 *  Cores por classe no CSS; o <title> dá a dica ao passar o mouse; a tabela é a versão acessível. */
export type Serie = { nome: string; valores: number[] };

const topo = (max: number) => {
  if (max <= 0) return 1;
  const base = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 2.5, 5, 10].find((m) => m * base >= max) ?? 10) * base;
};

// coluna com topo arredondado (4px) e base reta
const coluna = (x: number, y: number, w: number, h: number) => {
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

export function colunas(o: { titulo: string; categorias: string[]; series: Serie[]; formato: (v: number) => string; curto?: (v: number) => string }): Html {
  const W = 640, H = 240, esq = 62, base = 208, alt = 188;
  const max = topo(Math.max(0, ...o.series.flatMap((s) => s.valores)));
  const faixa = (W - esq) / Math.max(1, o.categorias.length);
  const larg = Math.min(24, (faixa - 16) / o.series.length);
  const curto = o.curto ?? o.formato;
  return html`<figure class="grafico">
    <div class="legenda">${o.series.map((s, i) => html`<span><i class="s${i + 1}"></i>${s.nome}</span>`)}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${o.titulo}">
      ${[0, 0.25, 0.5, 0.75, 1].map((f) => {
        const y = base - f * alt;
        return html`<line class="grade-linha" x1="${esq}" x2="${W}" y1="${y}" y2="${y}"/><text class="eixo" x="${esq - 8}" y="${y + 4}" text-anchor="end">${curto(max * f)}</text>`;
      })}
      ${o.categorias.map((cat, ci) => {
        const x0 = esq + ci * faixa + (faixa - (larg * o.series.length + 2 * (o.series.length - 1))) / 2;
        return html`${o.series.map((s, si) => {
          const v = s.valores[ci] ?? 0;
          const h = (v / max) * alt;
          return v > 0 ? html`<path class="s${si + 1}" d="${coluna(x0 + si * (larg + 2), base - h, larg, h)}"><title>${cat} · ${s.nome}: ${o.formato(v)}</title></path>` : '';
        })}<text class="eixo" x="${esq + ci * faixa + faixa / 2}" y="${H - 12}" text-anchor="middle">${cat}</text>`;
      })}
    </svg>
    <details><summary>Ver em tabela</summary><table class="fixa"><thead><tr><th></th>${o.series.map((s) => html`<th>${s.nome}</th>`)}</tr></thead>
      <tbody>${o.categorias.map((cat, ci) => html`<tr><th>${cat}</th>${o.series.map((s) => html`<td>${o.formato(s.valores[ci] ?? 0)}</td>`)}</tr>`)}</tbody></table></details>
  </figure>`;
}

/** Barras horizontais de uma série, com o valor escrito ao lado. */
export function barras(itens: { rotulo: string; valor: number; texto?: string }[], titulo: string): Html {
  if (!itens.length) return html`<p class="vazio">Sem dados.</p>`;
  const max = Math.max(1, ...itens.map((i) => i.valor));
  return html`<figure class="grafico barras" aria-label="${titulo}">${itens.map(
    (i) => html`<div class="barra"><span class="rotulo">${i.rotulo}</span>
      <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="s1" x="0" y="0" height="10" rx="1" width="${(i.valor / max) * 100}"><title>${i.rotulo}: ${i.texto ?? i.valor}</title></rect></svg>
      <span class="valor">${i.texto ?? i.valor}</span></div>`,
  )}</figure>`;
}
