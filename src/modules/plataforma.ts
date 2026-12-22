/** Painel de quem vende/administra o serviço. Vê apenas números de uso das escolas, nunca dados de alunos. */
import { auditar } from '../core/audit.ts';
import { sha256, token } from '../core/crypto.ts';
import type { Row } from '../core/db.ts';
import { dataHora } from '../core/format.ts';
import { html } from '../core/html.ts';
import { campo, naoEncontrado, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { criarOrganizacao, esquemaDe, linkAtivacao, listarOrgs, type Org } from '../core/orgs.ts';
import { exigir, obrigatorio, umDe, uuid } from '../core/validate.ts';
import { botaoPost, cartao, detalhes, formulario, link, numero, selo, tabela, vazio } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';
import { paginaLink } from './auth.ts';
import { aplicarPlano, cartoesDeGestao, inteiro, obterOrg, rotasGestao } from './gestao.ts';
import { hoje, moeda, somarDias } from '../core/format.ts';
import { data, uuid as idValido } from '../core/validate.ts';

const bancoDa = (c: Ctx, slug: string) => c.app.raiz.esquema(esquemaDe(slug));
const mb = (bytes: number) => (bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`);

const uso = (c: Ctx, o: Org) =>
  bancoDa(c, o.slug).run('system', async (q) => (await q(`select
      (select count(*) from alunos where excluido_em is null) as alunos,
      (select count(*) from usuarios where ativo) as usuarios,
      (select coalesce(sum(tamanho), 0)::bigint from arquivos) as bytes,
      (select max(ultimo_login) from usuarios) as ultimo_acesso,
      limite_alunos, limite_armazenamento_mb, limite_emissoes_dia, teto_cobranca_centavos from configuracoes`))[0]!);


async function painel(c: Ctx) {
  const orgs = await listarOrgs(c.app);
  const linhas = await Promise.all(orgs.map(async (o) => ({ o, u: await uso(c, o) })));
  const soma = (k: string) => linhas.reduce((s, l) => s + Number(l.u[k]), 0);
  const f = await sistema(c, async (q) => ({
    t: (await q(`select coalesce(sum(valor_centavos) filter (where status='paga' and to_char(pago_em,'YYYY-MM') = $2),0)::bigint as recebido,
        coalesce(sum(valor_centavos) filter (where status='aberta' and vencimento < $1),0)::bigint as atrasado from faturas`, [hoje(), hoje().slice(0, 7)]))[0]!,
    alertas: (await q('select count(*) as n from alertas where not lido'))[0]!.n as number,
  }));
  const contrato = orgs.filter((o) => o.status === 'ativa').reduce((s, o) => s + o.mensalidade_centavos, 0);
  const situacao = (o: Org) => (o.status !== 'ativa' ? selo(o.status === 'suspensa' ? 'vencida' : 'encerrado', o.status === 'suspensa' ? 'Suspensa' : 'Encerrada')
    : o.bloqueio === 'nenhum' ? selo('ativa') : selo('pendente', { aviso: 'Em atraso', consulta: 'Só consulta', suspensa: 'Bloqueada' }[o.bloqueio]!));
  return pagina(c, 'Escolas clientes', html`
    ${f.alertas ? html`<p class="aviso atencao">${f.alertas} alerta(s) novo(s). ${link('/plataforma/alertas', 'Ver')}</p>` : ''}
    <div class="numeros">
      ${numero('Mensalidades contratadas', moeda(contrato), 'por mês', '', 'dinheiro')}
      ${numero('Recebido no mês', moeda(f.t.recebido), '', 'bom', 'check')}
      ${numero('Em atraso', moeda(f.t.atrasado), '', f.t.atrasado ? 'critico' : '', 'alerta')}
    </div>
    <div class="numeros">
      ${numero('Escolas ativas', String(orgs.filter((o) => o.status === 'ativa').length), `${orgs.length} no total`, '', 'predio')}
      ${numero('Alunos cadastrados', soma('alunos').toLocaleString('pt-BR'), '', '', 'alunos')}
      ${numero('Contas ativas', soma('usuarios').toLocaleString('pt-BR'), '', '', 'usuario')}
      ${numero('Armazenamento', mb(soma('bytes')), '', '', 'pasta')}
    </div>
    ${cartao('Suas clientes', orgs.length
      ? tabela(['Escola', 'Situação', 'Alunos', 'Armazenamento', 'Último acesso', ''], linhas.map(({ o, u }) => [
          html`<b>${o.nome}</b><br><small>${o.slug}</small>`, situacao(o),
          html`${u.alunos} <small>de ${u.limite_alunos}</small>`, html`${mb(u.bytes)} <small>de ${u.limite_armazenamento_mb} MB</small>`,
          dataHora(u.ultimo_acesso), link(`/plataforma/escolas/${o.id}`, 'Gerenciar', 'btn sec mini')]))
      : vazio('Nenhuma escola ainda', 'Cadastre a primeira cliente para começar.', link('/plataforma/escolas/nova', 'Nova escola', 'btn')),
      link('/plataforma/escolas/nova', '+ Nova escola', 'btn'))}`);
}

const formNova = async (c: Ctx) => {
  const planos = await sistema(c, (q) => q('select id, nome, mensalidade_centavos from planos order by mensalidade_centavos, nome'));
  return pagina(c, 'Nova escola', cartao('Dados da cliente', formulario(c, { acao: '/plataforma/escolas', botao: 'Criar escola', campos: [
  { nome: 'nome', rotulo: 'Nome da escola', obrigatorio: true },
  { nome: 'slug', rotulo: 'Código de acesso', obrigatorio: true, ajuda: 'Letras minúsculas, números e hífen. Vai no link de login.', max: 32 },
  { nome: 'admin_nome', rotulo: 'Nome do administrador da escola', obrigatorio: true },
  { nome: 'admin_email', rotulo: 'E-mail do administrador', tipo: 'email', obrigatorio: true },
  { nome: 'plano', rotulo: 'Plano (define funções, limites e preço)', tipo: 'select', obrigatorio: true, opcoes: planos.map((x) => ({ valor: x.id, texto: `${x.nome} — ${moeda(x.mensalidade_centavos)}` })) },
  { nome: 'teste_ate', rotulo: 'Teste grátis até', tipo: 'date', valor: somarDias(hoje(), 30) }] })));
};

async function criar(c: Ctx) {
  c.app.limitador.consumir(`nova-escola:${c.user!.id}`, 10, 60 * 60_000);
  const nome = obrigatorio(campo(c, 'nome'), 'Nome da escola', 120);
  const adminNome = obrigatorio(campo(c, 'admin_nome'), 'Nome do administrador', 120);
  const plano = idValido(campo(c, 'plano'), 'plano');
  const teste = campo(c, 'teste_ate') ? data(campo(c, 'teste_ate'), 'data do teste') : null;
  const { org, link: url } = await criarOrganizacao(c.app, { nome, adminNome, slug: campo(c, 'slug').toLowerCase(), adminEmail: campo(c, 'admin_email') });
  await aplicarPlano(c, org, plano);
  if (teste) await sistema(c, (q) => q('update organizacoes set teste_ate = $2 where id = $1', [org.id, teste]));
  await sistema(c, (q) => auditar(q, c, 'plataforma.escola_criada', 'organizacoes', org.id, { slug: org.slug }));
  return paginaLink(c, adminNome, url, `/plataforma/escolas/${org.id}`);
}

async function ver(c: Ctx) {
  const o = await obterOrg(c);
  const u = await uso(c, o);
  const admins = await bancoDa(c, o.slug).run('system', (q) => q("select id, nome, email, ultimo_login from usuarios where papel = 'admin' and ativo order by nome"));
  const acesso = new URL(`/entrar?e=${o.slug}`, c.app.config.appUrl).href;
  return pagina(c, o.nome, html`
    <p>${link('/plataforma', '← Escolas')}</p>
    ${cartao('Resumo', html`${detalhes([
      ['Código', o.slug], ['Situação', selo(o.status)], ['Contato', o.contato_nome], ['Alunos', `${u.alunos} de ${u.limite_alunos}`],
      ['Armazenamento', `${mb(u.bytes)} de ${u.limite_armazenamento_mb} MB`], ['Contas ativas', u.usuarios], ['Último acesso', dataHora(u.ultimo_acesso)],
      ['Cobrança pelo gateway', o.asaas_chave ? `Configurada (${o.asaas_ambiente})` : 'Não configurada']])}
      <p class="acoes"><code>${acesso}</code><button type="button" class="btn sec mini" data-copiar="${acesso}">Copiar link de login</button></p>`,
      botaoPost(c, `/plataforma/escolas/${o.id}/status`, o.status === 'ativa' ? 'Suspender acesso' : 'Reativar', o.status === 'ativa' ? 'perigo' : 'sec',
        o.status === 'ativa' ? 'Suspender o acesso de todos os usuários desta escola?' : undefined, { status: o.status === 'ativa' ? 'suspensa' : 'ativa' }))}
    ${await cartoesDeGestao(c, o)}
    ${cartao('Limites do plano (protegem seu custo de hospedagem)', formulario(c, { acao: `/plataforma/escolas/${o.id}/limites`, botao: 'Salvar limites', compacto: true, campos: [
      { nome: 'limite_alunos', rotulo: 'Alunos', tipo: 'number', valor: u.limite_alunos, obrigatorio: true },
      { nome: 'limite_mb', rotulo: 'Armazenamento (MB)', tipo: 'number', valor: u.limite_armazenamento_mb, obrigatorio: true },
      { nome: 'emissoes', rotulo: 'Cobranças emitidas por dia', tipo: 'number', valor: u.limite_emissoes_dia, obrigatorio: true },
      { nome: 'teto', rotulo: 'Teto por cobrança (R$)', tipo: 'number', valor: u.teto_cobranca_centavos / 100, obrigatorio: true }] }))}
    ${cartao('Administradores da escola', tabela(['Nome', 'E-mail', 'Último acesso', ''], admins.map((a) => [a.nome, a.email, dataHora(a.ultimo_login),
      botaoPost(c, `/plataforma/escolas/${o.id}/link`, 'Novo link de senha', 'sec', 'Gerar um novo link? As sessões dessa pessoa serão encerradas.', { usuario: a.id })])))}`);
}

export const rotasPlataforma: Rota[] = [
  ...rotasGestao,
  rota('GET', '/', 'plataforma', painel),
  rota('GET', '/escolas/nova', 'plataforma', formNova),
  rota('POST', '/escolas', 'plataforma', criar),
  rota('GET', '/escolas/:id', 'plataforma', ver),
  rota('POST', '/escolas/:id/status', 'plataforma', async (c) => {
    const o = await obterOrg(c);
    const status = umDe(campo(c, 'status'), ['ativa', 'suspensa']);
    if (status === 'suspensa') await bancoDa(c, o.slug).run('system', (q) => q('delete from sessoes'));
    await sistema(c, async (q) => {
      await q('update organizacoes set status = $2, encerrada_em = null where id = $1', [o.id, status]);
      await auditar(q, c, `plataforma.escola_${status}`, 'organizacoes', o.id);
    });
    return ok(`/plataforma/escolas/${o.id}`);
  }),
  rota('POST', '/escolas/:id/limites', 'plataforma', async (c) => {
    const o = await obterOrg(c);
    const v = [inteiro(c, 'limite_alunos', 1, 100_000, 'Alunos'), inteiro(c, 'limite_mb', 50, 1_000_000, 'Armazenamento'),
      inteiro(c, 'emissoes', 0, 10_000, 'Cobranças por dia'), inteiro(c, 'teto', 1, 1_000_000, 'Teto por cobrança') * 100];
    await bancoDa(c, o.slug).run('system', (q) => q('update configuracoes set limite_alunos=$1, limite_armazenamento_mb=$2, limite_emissoes_dia=$3, teto_cobranca_centavos=$4', v));
    await sistema(c, (q) => auditar(q, c, 'plataforma.limites', 'organizacoes', o.id, { alunos: v[0], mb: v[1], emissoes: v[2] }));
    return ok(`/plataforma/escolas/${o.id}`);
  }),
  rota('POST', '/escolas/:id/link', 'plataforma', async (c) => {
    const o = await obterOrg(c);
    const uid = uuid(campo(c, 'usuario'), 'usuário');
    const t = token();
    // o link troca a senha do administrador: fica registrado na trilha da própria escola
    const nome = await bancoDa(c, o.slug).run('system', async (q) => {
      const [u] = await q("select id, nome from usuarios where id = $1 and papel = 'admin' and ativo", [uid]);
      exigir(u, 'Administrador não encontrado.');
      await q('delete from convites where usuario_id = $1', [uid]);
      await q('delete from sessoes where usuario_id = $1', [uid]);
      await q("insert into convites (token_hash, usuario_id, expira_em) values ($1, $2, now() + interval '72 hours')", [sha256(t), uid]);
      await auditar(q, null, 'plataforma.link_admin', 'usuarios', uid);
      return u.nome as string;
    });
    await sistema(c, (q) => auditar(q, c, 'plataforma.link_admin', 'organizacoes', o.id));
    return paginaLink(c, nome, linkAtivacao(c.app.config, o.slug, t), `/plataforma/escolas/${o.id}`);
  }),
  rota('GET', '/auditoria', 'plataforma', async (c) => {
    const r = await sistema(c, async (q) => ({
      linhas: await q('select a.em, a.acao, a.ip, u.nome from auditoria a left join usuarios u on u.id = a.usuario_id order by a.id desc limit 200'),
      quebra: (await q('select auditoria_integra() as id'))[0]!.id,
    }));
    return pagina(c, 'Auditoria da plataforma', html`
      ${r.quebra ? html`<p class="aviso critico">Trilha adulterada no registro nº ${r.quebra}.</p>` : html`<p class="aviso bom">Trilha íntegra.</p>`}
      ${cartao('Últimos registros', tabela(['Quando', 'Quem', 'Ação', 'IP'], r.linhas.map((l) => [dataHora(l.em), l.nome ?? '—', l.acao, l.ip])))}`);
  }),
];
