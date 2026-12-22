import type { Query } from '../core/db.ts';
import type { Ctx } from '../core/http.ts';
import { UUID } from '../core/validate.ts';
import { dataBR, nomeStatus } from '../core/format.ts';
import { html, Html } from '../core/html.ts';
import { icone, type Icone } from './icons.ts';

/** Nome do aluno já escolhido (vindo do endereço), para preencher o campo de busca. */
export async function alunoEscolhido(q: Query, id: string) {
  const [a] = UUID.test(id) ? await q('select id, nome from alunos where id = $1 and excluido_em is null', [id]) : [];
  return { valor: (a?.id ?? '') as string, texto: (a?.nome ?? '') as string };
}

export const csrf = (c: Ctx) => html`<input type="hidden" name="_csrf" value="${c.sessao?.csrf ?? ''}">`;

export type Opcao = { valor: string; texto: string; centavos?: number; desativada?: boolean };
export type Campo = {
  nome: string;
  rotulo: string;
  tipo?: 'text' | 'email' | 'tel' | 'date' | 'month' | 'number' | 'password' | 'textarea' | 'select' | 'checkbox' | 'file' | 'money' | 'busca';
  obrigatorio?: boolean;
  valor?: unknown;
  opcoes?: Opcao[];
  ajuda?: string;
  max?: number;
  largo?: boolean;
  auto?: string;
  /** Para tipo 'busca': qual lista consultar e o texto do item já escolhido. */
  fonte?: 'alunos' | 'responsaveis';
  texto?: string;
};

export function entrada(f: Campo): Html {
  const t = f.tipo ?? 'text';
  const req = f.obrigatorio ? 'required' : '';
  const v = f.valor === null || f.valor === undefined ? '' : String(f.valor);
  let controle: Html;
  if (t === 'busca')
    // com milhares de registros, uma lista suspensa não serve: busca enquanto digita
    return html`<div class="campo combo ${f.largo ? 'largo' : ''}" data-busca="/api/busca/${f.fonte}"><span>${f.rotulo}${f.obrigatorio ? html` <b>*</b>` : ''}</span>
      <input type="text" value="${f.texto ?? ''}" placeholder="Digite nome${f.fonte === 'alunos' ? ', matrícula' : ''} ou CPF" autocomplete="off" role="combobox" aria-expanded="false" aria-label="${f.rotulo}" ${req}>
      <input type="hidden" name="${f.nome}" value="${v}"><ul role="listbox" hidden></ul></div>`;
  if (t === 'textarea') controle = html`<textarea name="${f.nome}" rows="${f.max && f.max > 2000 ? 14 : 3}" maxlength="${f.max ?? 2000}" ${req}>${v}</textarea>`;
  else if (t === 'select')
    controle = html`<select name="${f.nome}" ${req}><option value="">Selecione…</option>${(f.opcoes ?? []).map(
      (o) => html`<option value="${o.valor}" ${o.valor === v ? 'selected' : ''} ${o.desativada ? 'disabled' : ''} data-centavos="${o.centavos ?? ''}">${o.texto}</option>`,
    )}</select>`;
  else if (t === 'checkbox')
    return html`<label class="marcar ${f.largo ? 'largo' : ''}"><input type="checkbox" name="${f.nome}" value="1" ${f.valor ? 'checked' : ''} ${req}> <span>${f.rotulo}</span></label>`;
  else if (t === 'file') controle = html`<input type="file" name="${f.nome}" accept=".pdf,.png,.jpg,.jpeg" data-reduzir ${req}><small>PDF, PNG ou JPG até 10 MB</small>`;
  else if (t === 'money') controle = html`<input type="text" inputmode="decimal" name="${f.nome}" value="${typeof f.valor === 'number' ? (f.valor / 100).toFixed(2).replace('.', ',') : v}" placeholder="0,00" ${req}>`;
  else controle = html`<input type="${t}" name="${f.nome}" value="${v}" maxlength="${f.max ?? 200}" autocomplete="${f.auto ?? 'off'}" ${req}>`;
  return html`<label class="campo ${f.largo || t === 'textarea' ? 'largo' : ''}"><span>${f.rotulo}${f.obrigatorio ? html` <b>*</b>` : ''}</span>${controle}${f.ajuda ? html`<small>${f.ajuda}</small>` : ''}</label>`;
}

export function formulario(c: Ctx, o: { acao: string; campos: Campo[]; botao?: string; upload?: boolean; compacto?: boolean; baixa?: boolean }): Html {
  // baixa: a resposta é um arquivo, então quem envia é o próprio navegador
  return html`<form method="post" action="${o.acao}" ${o.upload ? html`enctype="multipart/form-data"` : ''} class="grade ${o.compacto ? 'compacto' : ''}" ${o.baixa ? 'data-baixa' : ''}>
    ${csrf(c)}${o.campos.map(entrada)}<div class="largo"><button class="btn">${o.botao ?? 'Salvar'}</button></div></form>`;
}

/** Botão que faz POST (ações que mudam dados nunca são links). */
export const botaoPost = (c: Ctx, acao: string, texto: string, classe = 'sec', confirmar?: string, extras: Record<string, string> = {}) =>
  html`<form method="post" action="${acao}" class="linha" ${confirmar ? html`data-confirmar="${confirmar}"` : ''}>${csrf(c)}${Object.entries(extras).map(
    ([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`,
  )}<button class="btn ${classe} mini">${texto}</button></form>`;

const MAX_LINHAS = 200;
export const vazio = (titulo: string, texto = '', acao?: unknown) =>
  html`<div class="vazio">${icone('vazio', 'ico grande')}<p><b>${titulo}</b></p>${texto ? html`<p>${texto}</p>` : ''}${acao ?? ''}</div>`;

export function tabela(cabecalho: string[], linhas: unknown[][], vazioTexto = 'Nada por aqui ainda.'): Html {
  if (!linhas.length) return vazio(vazioTexto);
  const total = linhas.length;
  if (total > MAX_LINHAS) linhas = linhas.slice(0, MAX_LINHAS);
  return html`${total > MAX_LINHAS ? html`<p class="aviso">Mostrando ${MAX_LINHAS} de ${total.toLocaleString('pt-BR')} linhas. Use a exportação CSV ou os filtros para ver o restante.</p>` : ''}<div class="rolagem"><table><thead><tr>${cabecalho.map((h) => html`<th>${h}</th>`)}</tr></thead>
    <tbody>${linhas.map((l) => html`<tr>${l.map((v, i) => html`<td data-rotulo="${cabecalho[i]}"><div>${v}</div></td>`)}</tr>`)}</tbody></table></div>`;
}

const TOM: Record<string, string> = {
  rascunho: 'atencao', renegociada: 'neutro', ativo: 'bom', ativa: 'bom', paga: 'bom', pago: 'bom', aprovado: 'bom', aceito: 'bom', concluida: 'bom', concluido: 'bom', presente: 'bom',
  pendente: 'atencao', pre: 'atencao', aberta: 'info', aberto: 'info', em_analise: 'atencao', trancado: 'atencao', trancada: 'atencao', em_andamento: 'info', justificada: 'atencao',
  vencida: 'critico', recusado: 'critico', recusada: 'critico', falta: 'critico', cancelada: 'neutro', cancelado: 'neutro', inativo: 'neutro', inativa: 'neutro', encerrado: 'neutro', encerrada: 'neutro', desligado: 'neutro',
};
export const selo = (status: string, texto?: string) => html`<span class="selo ${TOM[status] ?? 'neutro'}">${texto ?? nomeStatus(status)}</span>`;
/** Situação da cobrança considerando o vencimento. */
export const seloCobranca = (r: { status: string; vencimento: string }, hojeIso: string) =>
  selo(r.status === 'aberta' && r.vencimento < hojeIso ? 'vencida' : r.status);

export const cartao = (titulo: string, corpo: unknown, acoes?: unknown) =>
  html`<section class="cartao"><header><h2>${titulo}</h2>${acoes ? html`<div class="acoes">${acoes}</div>` : ''}</header>${corpo}</section>`;

export const numero = (rotulo: string, valor: string, detalhe = '', tom = '', ico: Icone = 'grafico') =>
  html`<div class="numero ${tom}">${icone(ico, 'ico chip')}<div><span>${rotulo}</span><strong>${valor}</strong>${detalhe ? html`<small>${detalhe}</small>` : ''}</div></div>`;

export const link = (href: string, texto: unknown, classe = '') => html`<a href="${href}" class="${classe}">${texto}</a>`;
export const detalhes = (pares: [string, unknown][]) =>
  html`<dl class="detalhes">${pares.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v === null || v === undefined || v === '' ? '—' : v}</dd></div>`)}</dl>`;
export const periodo = (de: string | null, ate: string | null) => `${dataBR(de)} a ${dataBR(ate)}`;

export const paginacao = (c: Ctx, pagina: number, temMais: boolean, total?: number, porPagina = 25) => {
  const url = (p: number) => {
    const u = new URL(c.url);
    u.searchParams.set('p', String(p));
    u.searchParams.delete('m');
    return u.pathname + u.search;
  };
  const resumo = total === undefined ? `Página ${pagina}`
    : total ? `${((pagina - 1) * porPagina + 1).toLocaleString('pt-BR')}–${Math.min(pagina * porPagina, total).toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')}` : '';
  return html`<nav class="paginas"><span>${resumo}</span>${pagina > 1 ? link(url(pagina - 1), '← Anterior', 'btn sec mini') : ''}${temMais ? link(url(pagina + 1), 'Próxima →', 'btn sec mini') : ''}</nav>`;
};
