import { auditar } from '../core/audit.ts';
import type { Query } from '../core/db.ts';
import { dataHora } from '../core/format.ts';
import { html } from '../core/html.ts';
import { busca, campo, como, Erro, naoEncontrado, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { alertar } from '../core/alertas.ts';
import { cartaoCamposExtras, cartaoNfse, cartaoSuporte } from './extras.ts';
import { NOME_PAPEL } from '../core/permissions.ts';
import { exigir, obrigatorio, umDe } from '../core/validate.ts';
import { botaoPost, cartao, formulario, paginacao, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';
import { cartaoGateway } from './gateway.ts';
import { criarConvite, paginaLink } from './auth.ts';

const EQUIPE = ['admin', 'secretaria', 'financeiro'] as const;

// ---------- acessos ao portal (aluno, responsável, professor, empresa) ----------

const TIPOS = {
  aluno: { tabela: 'alunos', nome: 'nome', volta: '/alunos' },
  responsavel: { tabela: 'responsaveis', nome: 'nome', volta: '/responsaveis' },
  professor: { tabela: 'professores', nome: 'nome', volta: '/professores' },
  empresa: { tabela: 'empresas', nome: 'razao_social', volta: '/empresas' },
} as const;

async function acesso(c: Ctx, tipo: keyof typeof TIPOS) {
  const t = TIPOS[tipo];
  const { url, nome } = await sistema(c, async (q) => {
    const [r] = await q(`select * from ${t.tabela} where id = $1 and excluido_em is null`, [c.params.id]);
    if (!r) throw naoEncontrado();
    const nome = r[t.nome] as string;
    const [existente] = tipo === 'empresa'
      ? await q("select id, papel from usuarios where empresa_id = $1 and papel = 'empresa' order by criado_em limit 1", [r.id])
      : r.usuario_id ? await q('select id, papel from usuarios where id = $1', [r.usuario_id]) : [];
    let uid = existente?.id as string | undefined;
    // um link de portal jamais redefine a senha de alguém da equipe
    if (existente && existente.papel !== tipo) throw new Erro(403, 'Este cadastro está ligado a um usuário de outro perfil.');
    if (!uid) {
      const email = r.email?.toLowerCase() || null;
      const cpf = tipo === 'empresa' ? null : r.cpf || null;
      exigir(email || cpf, 'Informe e-mail ou CPF no cadastro antes de criar o acesso.');
      const [dup] = await q('select 1 from usuarios where lower(email) = $1 or cpf = $2', [email, cpf]);
      exigir(!dup, 'Já existe um usuário com este e-mail ou CPF.');
      const [u] = await q('insert into usuarios (nome, email, cpf, papel, empresa_id) values ($1,$2,$3,$4,$5) returning id',
        [tipo === 'empresa' ? (r.contato_nome ?? nome) : nome, email, cpf, tipo, tipo === 'empresa' ? r.id : null]);
      uid = u!.id;
      if (tipo !== 'empresa') await q(`update ${t.tabela} set usuario_id = $2 where id = $1`, [r.id, uid]);
    }
    const [conta] = await q('select ativo from usuarios where id = $1', [uid]);
    exigir(conta!.ativo, 'Usuário desativado. Peça ao administrador para reativar.');
    await auditar(q, c, 'acessos.link', 'usuarios', uid);
    return { url: await criarConvite(q, c, uid!), nome };
  });
  return paginaLink(c, nome, url, `${t.volta}/${c.params.id}`);
}

// ---------- usuários da equipe ----------

async function usuarios(c: Ctx) {
  const lista = await sistema(c, (q) => q('select id, nome, email, cpf, papel, ativo, ultimo_login, senha_hash is not null as com_senha, bloqueado_ate from usuarios order by (papel in (\'admin\',\'secretaria\',\'financeiro\')) desc, nome limit 500'));
  return pagina(c, 'Usuários', html`
    ${cartao('Novo membro da equipe', formulario(c, { acao: '/usuarios', botao: 'Criar e gerar link', compacto: true, campos: [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true }, { nome: 'email', rotulo: 'E-mail', tipo: 'email', obrigatorio: true },
      { nome: 'papel', rotulo: 'Perfil', tipo: 'select', obrigatorio: true, opcoes: EQUIPE.map((p) => ({ valor: p, texto: NOME_PAPEL[p]! })) }] }))}
    ${cartao('Contas', tabela(['Nome', 'E-mail', 'Perfil', 'Último acesso', 'Situação', 'Ações'], lista.map((u) => [u.nome, u.email ?? '—', NOME_PAPEL[u.papel], dataHora(u.ultimo_login),
      !u.ativo ? selo('inativo') : u.bloqueado_ate && new Date(u.bloqueado_ate) > new Date() ? selo('recusado', 'Bloqueado') : u.com_senha ? selo('ativo') : selo('pendente', 'Aguardando ativação'),
      u.id === c.user!.id ? html`<small>você</small>` : html`<div class="acoes">
        ${botaoPost(c, `/usuarios/${u.id}/link`, 'Novo link', 'sec')}
        ${botaoPost(c, `/usuarios/${u.id}/ativo`, u.ativo ? 'Desativar' : 'Reativar', u.ativo ? 'perigo' : 'sec', u.ativo ? 'Desativar este usuário?' : undefined, { ativo: u.ativo ? '0' : '1' })}</div>`])))}`);
}

const alvo = async (q: Query, id: string) => {
  const [u] = await q('select id, nome, papel, ativo from usuarios where id = $1', [id]);
  if (!u) throw naoEncontrado();
  return u;
};
const naoEuMesmo = (c: Ctx) => exigir(c.params.id !== c.user!.id, 'Peça a outro administrador para alterar a sua própria conta.');

// ---------- auditoria e configurações ----------

async function auditoria(c: Ctx) {
  const acao = busca(c, 'acao');
  const p = Math.max(1, Math.min(10_000, Number(busca(c, 'p')) || 1));
  const verificar = busca(c, 'verificar') === '1';
  const r = await sistema(c, async (q) => ({
    linhas: await q(`select a.id, a.em, a.acao, a.entidade, a.entidade_id, a.detalhe, a.ip, u.nome from auditoria a left join usuarios u on u.id = a.usuario_id
       where ($1 = '' or a.acao like $1 || '%') order by a.id desc limit 101 offset ${(p - 1) * 100}`, [acao]),
    quebra: verificar ? (await q('select auditoria_integra() as id'))[0]!.id : undefined,
  }));
  return pagina(c, 'Auditoria', html`
    ${verificar ? r.quebra ? html`<p class="aviso critico">A cadeia foi quebrada no registro nº ${r.quebra}. Trate como incidente.</p>` : html`<p class="aviso bom">Trilha íntegra: nenhum registro foi alterado.</p>` : ''}
    <form class="filtros" method="get"><input name="acao" value="${acao}" placeholder="Ação começa com… (ex.: login)" aria-label="Ação"><button class="btn sec">Filtrar</button><a class="btn sec" href="/auditoria?verificar=1">Verificar integridade</a></form>
    ${cartao('Registros', html`${tabela(['Quando', 'Quem', 'Ação', 'Registro', 'IP', 'Detalhe'], r.linhas.slice(0, 100).map((l) => [dataHora(l.em), l.nome ?? '—', l.acao, l.entidade_id ? html`<small>${l.entidade}<br>${l.entidade_id.slice(0, 8)}</small>` : '—', l.ip ?? '—', Object.keys(l.detalhe).length ? html`<small>${JSON.stringify(l.detalhe).slice(0, 120)}</small>` : '']))}${paginacao(c, p, r.linhas.length > 100)}`)}`);
}

async function configuracoes(c: Ctx) {
  const [i] = await como(c, (q) => q('select * from configuracoes'));
  const cfg = c.app.config;
  return pagina(c, 'Configurações', html`
    ${cartao('Instituição e regras', formulario(c, { acao: '/configuracoes', campos: [
      { nome: 'nome_instituicao', rotulo: 'Nome da instituição', obrigatorio: true, valor: i!.nome_instituicao },
      { nome: 'cnpj', rotulo: 'CNPJ', valor: i!.cnpj }, { nome: 'endereco', rotulo: 'Endereço', valor: i!.endereco }, { nome: 'telefone', rotulo: 'Telefone', valor: i!.telefone },
      { nome: 'encarregado', rotulo: 'Encarregado de dados (DPO)', valor: i!.encarregado }, { nome: 'email_privacidade', rotulo: 'E-mail de privacidade', tipo: 'email', valor: i!.email_privacidade },
      { nome: 'multa', rotulo: 'Multa por atraso (%) — máx. 2', valor: String(i!.multa_bp / 100).replace('.', ','), obrigatorio: true },
      { nome: 'juros', rotulo: 'Juros ao mês (%) — máx. 1', valor: String(i!.juros_mes_bp / 100).replace('.', ','), obrigatorio: true },
      { nome: 'frequencia_minima', rotulo: 'Frequência mínima (%)', tipo: 'number', valor: i!.frequencia_minima, obrigatorio: true },
      { nome: 'versao_politica', rotulo: 'Versão da política de privacidade', valor: i!.versao_politica, obrigatorio: true }] }))}
    ${c.app.org!.modulos.includes('financeiro') ? html`${cartaoGateway(c)}${cartaoNfse(i!, c)}` : ''}
    ${cartaoCamposExtras(i!, c)}
    ${cartaoSuporte(c)}
    ${cartao('Seus dados', html`<p>Baixe tudo o que a escola tem no sistema (planilhas e documentos) quando quiser.</p><p><a class="btn sec mini" href="/exportar">Exportar tudo</a></p>`)}
    ${cartao('Proteções do servidor', tabela(['Recurso', 'Situação'], [
      ['Antivírus nos envios (ClamAV)', cfg.clamav ? selo('ativo', 'Ativo') : selo('pendente', 'Não configurado')],
      ['Backup cifrado diário', cfg.backupKey ? selo('ativo', 'Ativo') : selo('pendente', 'Sem BACKUP_KEY')]]))}`);
}

async function salvarConfiguracoes(c: Ctx) {
  const pct = (n: string, max: number) => {
    const v = Number(campo(c, n).replace(',', '.'));
    exigir(Number.isFinite(v) && v >= 0 && v <= max, `Percentual inválido (máximo ${max}%).`);
    return Math.round(v * 100);
  };
  const freq = Number(campo(c, 'frequencia_minima'));
  exigir(Number.isInteger(freq) && freq >= 0 && freq <= 100, 'Frequência mínima entre 0 e 100.');
  const opc = (n: string) => campo(c, n).slice(0, 200) || null;
  await como(c, async (q) => {
    await q(`update configuracoes set nome_instituicao=$1, cnpj=$2, endereco=$3, telefone=$4, encarregado=$5, email_privacidade=$6, multa_bp=$7, juros_mes_bp=$8, frequencia_minima=$9, versao_politica=$10`,
      [obrigatorio(campo(c, 'nome_instituicao'), 'Nome'), opc('cnpj'), opc('endereco'), opc('telefone'), opc('encarregado'), opc('email_privacidade'), pct('multa', 2), pct('juros', 1), freq, obrigatorio(campo(c, 'versao_politica'), 'Versão', 20)]);
    await auditar(q, c, 'configuracoes.editar', 'configuracoes', null);
  });
  return ok('/configuracoes');
}

export const rotasAdmin: Rota[] = [
  ...(Object.keys(TIPOS) as (keyof typeof TIPOS)[]).map((t) => rota('POST', `/acessos/${t}/:id`, 'acessos', (c) => acesso(c, t))),
  rota('GET', '/usuarios', 'usuarios', usuarios),
  rota('POST', '/usuarios', 'usuarios', async (c) => {
    const nome = obrigatorio(campo(c, 'nome'), 'Nome', 120);
    const email = campo(c, 'email').toLowerCase();
    exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'E-mail inválido.');
    const papel = umDe(campo(c, 'papel'), EQUIPE);
    const url = await sistema(c, async (q) => {
      const [u] = await q('insert into usuarios (nome, email, papel) values ($1,$2,$3) returning id', [nome, email, papel]);
      await auditar(q, c, 'usuarios.criar', 'usuarios', u!.id, { papel });
      if (papel === 'admin') await alertar(c.app, q, 'administrador', `${c.user!.nome} criou um novo administrador: ${nome}.`);
      return criarConvite(q, c, u!.id);
    });
    return paginaLink(c, nome, url, '/usuarios');
  }),
  rota('POST', '/usuarios/:id/link', 'usuarios', async (c) => {
    naoEuMesmo(c);
    const r = await sistema(c, async (q) => {
      const u = await alvo(q, c.params.id!);
      await auditar(q, c, 'usuarios.link', 'usuarios', u.id);
      return { nome: u.nome, url: await criarConvite(q, c, u.id) };
    });
    return paginaLink(c, r.nome, r.url, '/usuarios');
  }),
  rota('POST', '/usuarios/:id/ativo', 'usuarios', async (c) => {
    naoEuMesmo(c);
    const ativo = campo(c, 'ativo') === '1';
    await sistema(c, async (q) => {
      const u = await alvo(q, c.params.id!);
      await q('update usuarios set ativo = $2, falhas = 0, bloqueado_ate = null where id = $1', [u.id, ativo]);
      if (!ativo) await q('delete from sessoes where usuario_id = $1', [u.id]);
      await auditar(q, c, ativo ? 'usuarios.reativar' : 'usuarios.desativar', 'usuarios', u.id);
      if (u.papel === 'admin') await alertar(c.app, q, 'administrador', `${c.user!.nome} ${ativo ? 'reativou' : 'desativou'} o administrador ${u.nome}.`);
    });
    return ok('/usuarios');
  }),
  rota('GET', '/auditoria', 'auditoria', auditoria),
  rota('GET', '/configuracoes', 'configuracoes', configuracoes),
  rota('POST', '/configuracoes', 'configuracoes', salvarConfiguracoes),
];
