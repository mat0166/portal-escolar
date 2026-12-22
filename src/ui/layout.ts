import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Ctx } from '../core/http.ts';
import { html, Html } from '../core/html.ts';
import { NOME_PAPEL, pode, type Permissao } from '../core/permissions.ts';
import { liberado } from '../core/modulos.ts';
import { csrf } from './components.ts';
import { icone, type Icone } from './icons.ts';

type Item = [string, string, Icone];
/** Muda junto com o conteúdo, para o navegador nunca usar estilo ou script antigo depois de uma atualização. */
const V = createHash('sha256').update(['app.css', 'app.js', 'tema.js'].map((f) => readFileSync(new URL(`../../public/${f}`, import.meta.url), 'utf8')).join('')).digest('hex').slice(0, 10);
const MENU: [string, [...Item, Permissao][]][] = [
  ['', [['/', 'Painel', 'inicio', 'dashboard']]],
  ['Secretaria', [['/matriculas', 'Matrículas', 'matricula', 'academico'], ['/alunos', 'Alunos', 'alunos', 'alunos.ler'], ['/responsaveis', 'Responsáveis', 'familia', 'cadastros.ler'], ['/documentos', 'Documentos', 'pasta', 'documentos'], ['/contratos', 'Contratos', 'contrato', 'contratos'], ['/solicitacoes', 'Solicitações', 'balao', 'solicitacoes']]],
  ['Financeiro', [['/financeiro', 'Cobranças', 'dinheiro', 'financeiro.ler'], ['/empresas', 'Empresas', 'predio', 'empresas.ler'], ['/estagios', 'Aprendizagem', 'maleta', 'cadastros.ler'], ['/relatorios', 'Relatórios', 'grafico', 'relatorios.financeiro']]],
  ['Pedagógico', [['/diario', 'Diário de classe', 'caderno', 'diario'], ['/turmas', 'Turmas', 'turma', 'cadastros.ler'], ['/cursos', 'Cursos', 'livro', 'cadastros.ler'], ['/disciplinas', 'Disciplinas', 'livro', 'cadastros.ler'], ['/professores', 'Professores', 'usuario', 'cadastros.ler']]],
  ['Administração', [['/comunicados', 'Comunicados', 'megafone', 'cadastros.editar'], ['/modelos', 'Modelos de contrato', 'contrato', 'contratos'], ['/tipos-documento', 'Tipos de documento', 'pasta', 'documentos'], ['/importar', 'Importar dados', 'importar', 'importar'], ['/automacoes', 'Automações e avisos', 'megafone', 'configuracoes'], ['/alertas', 'Alertas de segurança', 'alerta', 'auditoria'], ['/exportar', 'Exportar tudo', 'pasta', 'configuracoes'], ['/usuarios', 'Usuários', 'usuario', 'usuarios'], ['/lgpd', 'LGPD', 'escudo', 'lgpd'], ['/auditoria', 'Auditoria', 'relogio', 'auditoria'], ['/configuracoes', 'Configurações', 'ajustes', 'configuracoes']]],
];
const MENU_PORTAL: Item[] = [['/portal', 'Início', 'inicio'], ['/portal/pagamentos', 'Pagamentos', 'dinheiro'], ['/portal/documentos', 'Documentos', 'pasta'], ['/portal/academico', 'Notas', 'caderno'], ['/portal/solicitacoes', 'Pedidos', 'balao']];
const MENU_EMPRESA: Item[] = [['/portal', 'Início', 'inicio'], ['/portal/pagamentos', 'Faturas', 'dinheiro'], ['/portal/documentos', 'Documentos', 'pasta']];
const MENU_PLATAFORMA: Item[] = [['/plataforma', 'Escolas', 'predio'], ['/plataforma/planos', 'Planos', 'contrato'], ['/plataforma/avisos', 'Avisos', 'megafone'], ['/plataforma/ajustes', 'Ajustes', 'ajustes'], ['/plataforma/alertas', 'Alertas', 'alerta'], ['/plataforma/auditoria', 'Auditoria', 'relogio']];

const MENSAGENS: Record<string, [string, string]> = {
  salvo: ['bom', 'Salvo com sucesso.'], criado: ['bom', 'Cadastro criado.'], removido: ['bom', 'Removido.'], enviado: ['bom', 'Enviado com sucesso.'],
  pago: ['bom', 'Pagamento registrado.'], cancelado: ['bom', 'Cancelado.'], aceito: ['bom', 'Contrato aceito. Uma cópia fica disponível aqui.'],
  matriculado: ['bom', 'Matrícula feita. Confira as parcelas abaixo.'],
  senha: ['bom', 'Senha definida. Entre com ela.'], sair: ['info', 'Você saiu com segurança.'],
};

const nomeDaCasa = (c: Ctx) => c.app.org?.nome ?? 'Plataforma escolar';
const iniciais = (nome: string) => nome.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
const aviso = (c: Ctx) => {
  const m = MENSAGENS[c.url.searchParams.get('m') ?? ''];
  return m ? html`<div class="toast ${m[0]}" role="status">${icone('check')}<span>${m[1]}</span></div>` : '';
};
const rodape = (seguro: boolean) => html`<footer>${seguro ? html`${icone('cadeado', 'ico mini')} Conexão criptografada · ` : ''}<a href="/privacidade">Privacidade</a> · <a href="/termos">Termos de uso</a> · <a href="/cookies">Cookies</a></footer>`;

/** Endereços da identidade visual da escola atual (ou o padrão). */
const marcaDe = (c: Ctx) => {
  const o = c.app.org;
  const q = o ? `?e=${o.slug}&v=${o.versao}` : '';
  return { q, logo: o?.tem_logo ? `/logo-escola${q}` : '/icone.svg', tema: o?.cor_principal ? `/tema-escola.css${q}` : '' };
};
const logo = (c: Ctx, lado: number) => html`<img src="${marcaDe(c).logo}" alt="" width="${lado}" height="${lado}" class="logo">`;

function documento(c: Ctx, titulo: string, classe: string, corpo: Html, status: number) {
  const m = marcaDe(c);
  const doc = html`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow"><title>${titulo}</title><link rel="stylesheet" href="/app.css?v=${V}">${m.tema ? html`<link rel="stylesheet" href="${m.tema}">` : ''}<link rel="icon" href="/icone.svg"><link rel="manifest" href="/manifest.webmanifest${m.q}"><link rel="apple-touch-icon" href="/icone-180.png${m.q}"><meta name="mobile-web-app-capable" content="yes"><script src="/tema.js?v=${V}"></script><script src="/app.js?v=${V}" defer></script></head>
<body class="${classe}"><div class="progresso" aria-hidden="true"></div>${corpo}
<dialog class="confirmar"><p></p><form method="dialog" class="acoes"><button value="nao" class="btn sec">Cancelar</button><button value="sim" class="btn">Confirmar</button></form></dialog></body></html>`;
  return new Response(doc.value, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const botaoTema = () => html`<button type="button" class="icone-btn" data-tema-alternar title="Claro / escuro" aria-label="Alternar tema claro e escuro">${icone('sol')}</button>`;

/** Telas de entrada: marca de um lado, formulário do outro. */
export function telaAcesso(c: Ctx, titulo: string, subtitulo: string, corpo: Html, status = 200): Response {
  return documento(c, `${titulo} · ${nomeDaCasa(c)}`, 'acesso', html`
  <section class="vitrine">
    <div class="marca">${logo(c, 40)}<span>${nomeDaCasa(c)}</span></div>
    <div><h2>A vida escolar em um só lugar</h2>
      <ul>
        <li>${icone('dinheiro')} Boletos, PIX e histórico de pagamentos</li>
        <li>${icone('pasta')} Documentos e contratos sempre à mão</li>
        <li>${icone('grafico')} Frequência, notas e avisos</li>
        <li>${icone('escudo')} Dados protegidos conforme a LGPD</li>
      </ul></div>
    <small>Acesso pessoal e intransferível.</small>
  </section>
  <main><div class="topo-acesso">${botaoTema()}</div><div class="caixa">${aviso(c)}<h1>${titulo}</h1><p class="sub">${subtitulo}</p>${corpo}${rodape(c.app.config.appUrl.protocol === 'https:')}</div></main>`, status);
}

export function pagina(c: Ctx, titulo: string, corpo: Html, status = 200): Response {
  const u = c.user && c.sessao ? c.user : null;
  if (!u) {
    // páginas soltas: políticas, erros e etapas do login
    return documento(c, `${titulo} · ${nomeDaCasa(c)}`, 'solta', html`<header class="topo"><a class="marca" href="${c.base || '/'}">${logo(c, 28)}<span>${nomeDaCasa(c)}</span></a><span class="vao"></span>${botaoTema()}</header>
      <main>${aviso(c)}<h1>${titulo}</h1>${corpo}${rodape(c.app.config.appUrl.protocol === 'https:')}</main>`, status);
  }
  const caminho = c.url.pathname;
  const atual = (href: string) => (caminho === href || (!['/', '/portal', '/plataforma'].includes(href) && caminho.startsWith(href + '/')) ? 'atual' : '');
  const item = ([href, texto, ico]: Item) => html`<a href="${href}" class="${atual(href)}">${icone(ico)}<span>${texto}</span></a>`;
  const org = c.app.org;
  const simples = u.papel === 'operador' ? MENU_PLATAFORMA : pode(u.papel, 'portal') ? (u.papel === 'empresa' ? MENU_EMPRESA : MENU_PORTAL).filter(([h]) => liberado(org, h)) : null;
  const menu = simples
    ? html`${simples.map(item)}`
    : html`${MENU.map(([grupo, itens]) => {
        const v = itens.filter(([h, , , p]) => pode(u.papel, p) && liberado(org, h));
        if (!v.length) return '';
        const lista = v.map(([h, t, i]) => item([h, t, i]));
        // o que se usa pouco fica recolhido, para o menu caber na tela
        if (grupo === 'Administração' && v.length > 3)
          return html`<details class="mais" ${v.some(([h]) => atual(h)) ? 'open' : ''}><summary>${grupo}</summary>${lista}</details>`;
        return html`${grupo ? html`<b>${grupo}</b>` : ''}${lista}`;
      })}`;
  const sair = html`<form method="post" action="${c.base}/sair">${csrf(c)}<button class="item">${icone('sair')}<span>Sair</span></button></form>`;
  const equipe = !pode(u.papel, 'portal') && u.papel !== 'operador';
  const bloqueio = !equipe || !org ? ''
    : org.status === 'encerrada' ? html`<p class="aviso critico">Contrato encerrando: baixe os dados em <a href="/exportar">Exportar tudo</a>.</p>`
    : org.bloqueio === 'consulta' ? html`<p class="aviso critico">Sistema somente para consulta por falta de pagamento da mensalidade. Nenhum dado foi apagado.</p>`
    : org.bloqueio === 'aviso' && u.papel === 'admin' ? html`<p class="aviso atencao">Há uma mensalidade do sistema em atraso. Regularize para evitar o bloqueio.</p>`
    : '';
  return documento(c, `${titulo} · ${nomeDaCasa(c)}`, `app ${pode(u.papel, 'portal') ? 'familia' : ''}`, html`
  <a class="pular" href="#principal">Ir para o conteúdo</a>
  <aside class="lateral"><a class="marca" href="${u.papel === 'operador' ? '/plataforma' : '/'}">${logo(c, 34)}<span>${nomeDaCasa(c)}</span></a><nav>${menu}</nav></aside>
  <div class="veu" data-menu></div>
  <div class="conteudo">
    <header class="topo">
      <button type="button" class="icone-btn so-menu" data-menu aria-label="Abrir menu">${icone('menu')}</button>
      ${pode(u.papel, 'alunos.ler') ? html`<form class="busca-global combo" action="/alunos" method="get" data-busca="/api/busca/alunos" data-ir="/alunos/">
        ${icone('lupa')}<input type="text" name="q" placeholder="Buscar aluno por nome, matrícula ou CPF" autocomplete="off" role="combobox" aria-expanded="false" aria-label="Buscar aluno"><ul role="listbox" hidden></ul></form>` : ''}
      <span class="vao"></span>
      ${botaoTema()}
      <details class="conta"><summary><span class="avatar">${iniciais(u.nome)}</span><span class="quem"><b>${u.nome}</b><small>${NOME_PAPEL[u.papel]}</small></span></summary>
        <div class="suspenso"><a class="item" href="${c.base}/conta">${icone('usuario')}<span>Minha conta</span></a>${org ? html`<a class="item" href="/ajuda">${icone('balao')}<span>Ajuda</span></a>` : ''}${sair}</div></details>
    </header>
    <main id="principal">
      ${bloqueio}
      <h1>${titulo}</h1>
      ${aviso(c)}
      ${corpo}
      ${rodape(c.app.config.appUrl.protocol === 'https:')}
    </main>
  </div>
  ${pode(u.papel, 'portal') ? html`<nav class="abas">${simples!.map(item)}</nav>` : ''}`, status);
}
