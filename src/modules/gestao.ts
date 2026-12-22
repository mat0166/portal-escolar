/** Controle comercial das escolas no painel da plataforma. Nada aqui mostra dados de alunos. */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { alertar, TIPOS_ALERTA } from '../core/alertas.ts';
import { auditar } from '../core/audit.ts';
import { cifrar, conferirSenha, iguais, sha256, token } from '../core/crypto.ts';
import type { Row } from '../core/db.ts';
import { asaasDaPlataforma, cobrarNoAsaas, gerarFatura, recalcularBloqueio } from '../core/faturamento.ts';
import { competenciaBR, dataBR, dataHora, hoje, moeda, somarDias } from '../core/format.ts';
import { html, urlSegura } from '../core/html.ts';
import { campo, Erro, naoEncontrado, ok, redirecionar, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { fazerBackup } from '../core/manutencao.ts';
import { MODULOS } from '../core/modulos.ts';
import { contextoOrg, EMAIL_SUPORTE, esquemaDe, type Org } from '../core/orgs.ts';
import { apagarSegredo, gravarSegredo, lerSegredo } from '../core/segredos.ts';
import { criarSessao } from '../core/session.ts';
import { COR, COR2_PADRAO, COR_PADRAO } from '../core/tema.ts';
import { centavos, cnpjValido, cpfValido, data, exigir, obrigatorio, paraCentavos, soDigitos, umDe, uuid } from '../core/validate.ts';
import { asaas } from '../integrations/asaas.ts';
import { botaoPost, cartao, csrf, formulario, link, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

const bancoDa = (c: Ctx, slug: string) => c.app.raiz.esquema(esquemaDe(slug));
export const inteiro = (c: Ctx, nome: string, min: number, max: number, rotulo: string) => {
  const n = Number(campo(c, nome));
  exigir(Number.isInteger(n) && n >= min && n <= max, `${rotulo}: use um número de ${min} a ${max}.`);
  return n;
};
export async function obterOrg(c: Ctx): Promise<Org & Row> {
  const [o] = await sistema(c, (q) => q<Org & Row>(`select o.*, exists(select 1 from logos l where l.organizacao_id = o.id) as tem_logo from organizacoes o where o.id = $1`, [c.params.id]));
  if (!o) throw naoEncontrado();
  return o;
}
const voltar = (o: { id: string }, msg = 'salvo') => ok(`/plataforma/escolas/${o.id}`, msg);
async function mudarOrg(c: Ctx, o: Org & Row, sql: string, params: unknown[], acao: string, detalhe: object = {}) {
  await sistema(c, async (q) => {
    await q(`update organizacoes set ${sql} where id = $1`, [o.id, ...params]);
    await auditar(q, c, `plataforma.${acao}`, 'organizacoes', o.id, detalhe);
  });
}
async function confirmarSenha(c: Ctx) {
  c.app.limitador.consumir(`senha-gestor:${c.user!.id}`, 6, 15 * 60_000);
  const [u] = await sistema(c, (q) => q('select senha_hash from usuarios where id = $1', [c.user!.id]));
  exigir(await conferirSenha(c.form!.get('senha')?.toString() ?? '', u!.senha_hash), 'Senha incorreta.');
}

// ---------- cartões da página de uma escola ----------

export async function cartoesDeGestao(c: Ctx, o: Org & Row) {
  const { planos, faturas } = await sistema(c, async (q) => ({
    planos: await q('select * from planos order by mensalidade_centavos, nome'),
    faturas: await q('select * from faturas where organizacao_id = $1 order by vencimento desc limit 24', [o.id]),
  }));
  const base = `/plataforma/escolas/${o.id}`;
  const suporte = o.suporte_ate && new Date(o.suporte_ate) > new Date();
  return html`
    ${cartao('Identidade visual e endereço', html`
      <form method="post" action="${base}/identidade" enctype="multipart/form-data" class="grade compacto">${csrf(c)}
        <label class="campo"><span>Nome da escola</span><input name="nome" value="${o.nome}" required maxlength="120"></label>
        <label class="campo"><span>CNPJ ou CPF (para cobrar)</span><input name="documento" value="${o.documento ?? ''}" maxlength="20"></label>
        <label class="campo"><span>E-mail de cobrança</span><input type="email" name="contato_email" value="${o.contato_email ?? ''}" maxlength="120"></label>
        <label class="campo"><span>Cor principal</span><input type="color" name="cor1" value="${o.cor_principal ?? COR_PADRAO}"></label>
        <label class="campo"><span>Cor de apoio</span><input type="color" name="cor2" value="${o.cor_secundaria ?? COR2_PADRAO}"></label>
        <label class="campo"><span>Logomarca (PNG ou JPG, até 300 KB)</span><input type="file" name="logo" accept=".png,.jpg,.jpeg">${o.tem_logo ? html`<small>Já tem logo.</small>` : ''}</label>
        <label class="campo"><span>Endereço próprio (opcional)</span><input name="dominio" value="${o.dominio ?? ''}" maxlength="120" placeholder="portal.suaescola.com.br"><small>O endereço precisa apontar para este servidor.</small></label>
        <label class="marcar"><input type="checkbox" name="padrao" value="1" ${o.cor_principal ? '' : 'checked'}> <span>Usar as cores padrão</span></label>
        ${o.tem_logo ? html`<label class="marcar"><input type="checkbox" name="tirar_logo" value="1"> <span>Remover a logo</span></label>` : ''}
        <div class="largo"><button class="btn">Salvar identidade</button></div></form>`)}
    ${cartao('Funções desta escola', html`<p><small>O que ficar desmarcado some do menu e é bloqueado no servidor. Os dados continuam guardados.</small></p>
      <form method="post" action="${base}/modulos">${csrf(c)}<div class="opcoes">${Object.entries(MODULOS).map(([k, v]) => html`<label class="marcar"><input type="checkbox" name="m" value="${k}" ${o.modulos.includes(k) ? 'checked' : ''}> <span>${v}</span></label>`)}</div><p><button class="btn">Salvar funções</button></p></form>
      ${formulario(c, { acao: `${base}/plano`, botao: 'Aplicar plano', compacto: true, campos: [
        { nome: 'plano', rotulo: 'Ou aplique um plano (funções, limites e preço)', tipo: 'select', obrigatorio: true, valor: o.plano_id, opcoes: planos.map((p) => ({ valor: p.id, texto: `${p.nome} — ${moeda(p.mensalidade_centavos)}` })) }] })}`)}
    ${cartao('Sua mensalidade e bloqueio', html`
      <p>Situação: ${o.bloqueio === 'nenhum' ? selo('ativo', 'Em dia') : selo(o.bloqueio === 'aviso' ? 'pendente' : 'vencida', { aviso: 'Aviso de atraso', consulta: 'Só consulta', suspensa: 'Suspensa por atraso' }[o.bloqueio]!)}</p>
      ${formulario(c, { acao: `${base}/cobranca`, botao: 'Salvar cobrança', compacto: true, campos: [
        { nome: 'mensalidade', rotulo: 'Mensalidade (R$, 0 = grátis)', tipo: 'money', valor: o.mensalidade_centavos },
        { nome: 'dia', rotulo: 'Dia do vencimento (1 a 28)', tipo: 'number', valor: o.dia_vencimento, obrigatorio: true },
        { nome: 'teste_ate', rotulo: 'Teste grátis até', tipo: 'date', valor: o.teste_ate },
        { nome: 'aviso', rotulo: 'Dias de atraso para avisar', tipo: 'number', valor: o.aviso_dias, obrigatorio: true },
        { nome: 'consulta', rotulo: 'Dias para só consulta', tipo: 'number', valor: o.consulta_dias, obrigatorio: true },
        { nome: 'suspensao', rotulo: 'Dias para suspender', tipo: 'number', valor: o.suspensao_dias, obrigatorio: true },
        { nome: 'automatico', rotulo: 'Bloquear automaticamente', tipo: 'checkbox', valor: o.bloqueio_automatico }] })}`)}
    ${cartao('Faturas desta escola', tabela(['Competência', 'Vencimento', 'Valor', 'Situação', ''], faturas.map((f) => {
      const url = urlSegura(f.link_pagamento);
      return [competenciaBR(f.competencia), dataBR(f.vencimento), moeda(f.valor_centavos), f.status === 'aberta' && f.vencimento < hoje() ? selo('vencida') : selo(f.status),
        f.status !== 'aberta' ? (f.pago_em ? html`<small>paga em ${dataBR(f.pago_em)}</small>` : '') : html`<div class="acoes">
          ${botaoPost(c, `${base}/faturas/${f.id}`, 'Marcar paga', 'sec', 'Confirma que você recebeu esta mensalidade?', { acao: 'paga' })}
          ${url ? html`<button type="button" class="btn sec mini" data-copiar="${url}">Copiar link</button>` : botaoPost(c, `${base}/faturas/${f.id}`, 'Cobrar no Asaas', 'sec', undefined, { acao: 'cobrar' })}
          ${botaoPost(c, `${base}/faturas/${f.id}`, 'Cancelar', 'perigo', 'Cancelar esta fatura?', { acao: 'cancelada' })}</div>`];
    }), 'Nenhuma fatura.'), botaoPost(c, `${base}/faturas`, 'Gerar fatura agora'))}
    ${cartao('Suporte e encerramento', html`
      <p>${suporte ? html`A escola autorizou o suporte até ${dataHora(o.suporte_ate)}.` : 'Sem autorização de suporte. O administrador da escola libera em Configurações.'}</p>
      ${suporte && o.status === 'ativa' ? botaoPost(c, `${base}/suporte`, 'Entrar como suporte', 'sec', 'Entrar nesta escola? O acesso fica registrado.') : ''}
      ${o.status !== 'encerrada'
        ? html`<p><small>Encerrar contrato: só o administrador entra, para baixar os dados.</small></p>${botaoPost(c, `${base}/encerrar`, 'Encerrar contrato', 'perigo', 'Encerrar o contrato desta escola? Os usuários perdem o acesso.')}`
        : html`<p>Encerrada em ${dataHora(o.encerrada_em)}. Excluir apaga o banco e os documentos <b>para sempre</b> (os backups expiram em 14 dias).</p>
          ${formulario(c, { acao: `${base}/excluir`, botao: 'Excluir definitivamente', compacto: true, campos: [
            { nome: 'codigo', rotulo: `Digite o código da escola (${o.slug})`, obrigatorio: true }, { nome: 'senha', rotulo: 'Sua senha', tipo: 'password', obrigatorio: true }] })}`}`)}`;
}

// ---------- ações sobre uma escola ----------

async function identidade(c: Ctx) {
  const o = await obterOrg(c);
  const nome = obrigatorio(campo(c, 'nome'), 'Nome da escola', 120);
  const documento = soDigitos(campo(c, 'documento')) || null;
  exigir(!documento || cpfValido(documento) || cnpjValido(documento), 'CNPJ ou CPF inválido.');
  const email = campo(c, 'contato_email').toLowerCase() || null;
  exigir(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'E-mail inválido.');
  const padrao = campo(c, 'padrao') === '1';
  const cores = padrao ? [null, null] : [campo(c, 'cor1').toLowerCase(), campo(c, 'cor2').toLowerCase()];
  exigir(padrao || cores.every((x) => COR.test(x!)), 'Cor inválida.');
  const dominio = campo(c, 'dominio').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') || null;
  exigir(!dominio || (/^(?=.{4,120}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(dominio) && dominio !== c.app.config.appUrl.hostname), 'Endereço inválido. Ex.: portal.suaescola.com.br');
  const arq = c.form!.get('logo');
  let logo: { mime: string; dados: string } | null = null;
  if (arq && typeof arq !== 'string' && arq.size > 0) {
    exigir(arq.size <= 300 * 1024, 'A logo passa de 300 KB.');
    const b = Buffer.from(await arq.arrayBuffer());
    const mime = b.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png' : b.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : '';
    exigir(mime, 'A logo precisa ser PNG ou JPG.');
    logo = { mime, dados: b.toString('base64') };
  }
  await mudarOrg(c, o, 'nome = $2, documento = $3, contato_email = $4, cor_principal = $5, cor_secundaria = $6, dominio = $7, versao = versao + 1, gateway_cliente_id = case when documento is distinct from $3 then null else gateway_cliente_id end',
    [nome, documento, email, cores[0], cores[1], dominio], 'identidade');
  await sistema(c, async (q) => {
    if (logo) await q('insert into logos (organizacao_id, mime, dados) values ($1,$2,$3) on conflict (organizacao_id) do update set mime = $2, dados = $3', [o.id, logo.mime, logo.dados]);
    else if (campo(c, 'tirar_logo') === '1') await q('delete from logos where organizacao_id = $1', [o.id]);
  });
  await bancoDa(c, o.slug).run('system', (q) => q('update configuracoes set nome_instituicao = $1', [nome]));
  return voltar(o);
}

async function modulos(c: Ctx) {
  const o = await obterOrg(c);
  const escolhidos = c.form!.getAll('m').map(String).filter((m) => m in MODULOS);
  await mudarOrg(c, o, 'modulos = $2::text[]', [escolhidos], 'modulos', { modulos: escolhidos });
  return voltar(o);
}

export async function aplicarPlano(c: Ctx, o: { id: string; slug: string }, planoId: string) {
  const [p] = await sistema(c, (q) => q('select * from planos where id = $1', [planoId]));
  exigir(p, 'Plano não encontrado.');
  await mudarOrg(c, o as Org & Row, 'plano_id = $2, modulos = $3::text[], mensalidade_centavos = $4', [p.id, p.modulos, p.mensalidade_centavos], 'plano', { plano: p.nome });
  await bancoDa(c, o.slug).run('system', (q) => q('update configuracoes set limite_alunos = $1, limite_armazenamento_mb = $2', [p.limite_alunos, p.limite_mb]));
}

async function cobranca(c: Ctx) {
  const o = await obterOrg(c);
  const valor = campo(c, 'mensalidade') ? paraCentavos(campo(c, 'mensalidade')) : 0;
  exigir(valor !== null, 'Mensalidade inválida.');
  const [aviso, consulta, suspensao] = [inteiro(c, 'aviso', 1, 365, 'Aviso'), inteiro(c, 'consulta', 1, 365, 'Só consulta'), inteiro(c, 'suspensao', 1, 365, 'Suspensão')];
  exigir(aviso < consulta && consulta < suspensao, 'Os prazos precisam crescer: aviso, depois consulta, depois suspensão.');
  const teste = campo(c, 'teste_ate') ? data(campo(c, 'teste_ate'), 'data do teste') : null;
  await mudarOrg(c, o, 'mensalidade_centavos = $2, dia_vencimento = $3, teste_ate = $4, aviso_dias = $5, consulta_dias = $6, suspensao_dias = $7, bloqueio_automatico = $8',
    [valor, inteiro(c, 'dia', 1, 28, 'Dia'), teste, aviso, consulta, suspensao, campo(c, 'automatico') === '1'], 'cobranca', { valor });
  await recalcularBloqueio(c.app, o.id);
  return voltar(o);
}

async function novaFatura(c: Ctx) {
  const o = await obterOrg(c);
  const f = await gerarFatura(c.app, o);
  exigir(f, 'Nada a gerar: a mensalidade é zero, a escola está em teste, não está ativa ou a fatura do mês já existe.');
  await sistema(c, (q) => auditar(q, c, 'plataforma.fatura', 'organizacoes', o.id));
  return voltar(o, 'criado');
}

async function acaoFatura(c: Ctx) {
  const o = await obterOrg(c);
  const fid = uuid(c.params.fid!, 'fatura');
  const acao = umDe(campo(c, 'acao'), ['paga', 'cancelada', 'cobrar']);
  if (acao === 'cobrar') await cobrarNoAsaas(c.app, fid);
  else {
    const r = await sistema(c, (q) => q(`update faturas set status = $3, pago_em = case when $3 = 'paga' then $4::date end where id = $1 and organizacao_id = $2 and status = 'aberta' returning 1`, [fid, o.id, acao, hoje()]));
    exigir(r.length, 'A situação desta fatura mudou.');
  }
  await sistema(c, (q) => auditar(q, c, `plataforma.fatura_${acao}`, 'organizacoes', o.id, { fatura: fid }));
  await recalcularBloqueio(c.app, o.id);
  return voltar(o);
}

async function entrarSuporte(c: Ctx) {
  const o = await obterOrg(c);
  exigir(o.suporte_ate && new Date(o.suporte_ate) > new Date() && o.status === 'ativa', 'A escola não autorizou o suporte.');
  const escola = contextoOrg(c.app, o);
  const cookie = await escola.db.run('system', async (q) => {
    let [u] = await q('select id from usuarios where email = $1', [EMAIL_SUPORTE]);
    u ??= (await q("insert into usuarios (nome, email, papel) values ('Suporte da plataforma', $1, 'secretaria') returning id", [EMAIL_SUPORTE]))[0]!;
    await q("update usuarios set ativo = true, papel = 'secretaria', senha_hash = null where id = $1", [u.id]);
    await auditar(q, null, 'suporte.entrar', 'usuarios', u.id, {}, u.id);
    await alertar(escola, q, 'suporte', 'O suporte da plataforma entrou na escola.');
    return criarSessao(q, escola, u.id, c.ip);
  });
  await sistema(c, (q) => auditar(q, c, 'plataforma.suporte', 'organizacoes', o.id));
  return redirecionar('/', [cookie]);
}

async function encerrar(c: Ctx) {
  const o = await obterOrg(c);
  await mudarOrg(c, o, "status = 'encerrada', encerrada_em = now()", [], 'escola_encerrada');
  await bancoDa(c, o.slug).run('system', (q) => q('delete from sessoes'));
  return voltar(o);
}

async function excluir(c: Ctx) {
  const o = await obterOrg(c);
  exigir(o.status === 'encerrada', 'Encerre o contrato antes de excluir.');
  exigir(campo(c, 'codigo') === o.slug, 'O código digitado não confere.');
  await confirmarSenha(c);
  const { backupKey, dataDir } = c.app.config;
  if (backupKey) await fazerBackup(c.app.raiz, dataDir, backupKey, join(dataDir, 'backups'));
  await sistema(c, async (q) => {
    await q('delete from organizacoes where id = $1', [o.id]);
    await auditar(q, c, 'plataforma.escola_excluida', 'organizacoes', o.id, { slug: o.slug });
  });
  await c.app.raiz.script(`drop schema if exists ${esquemaDe(o.slug)} cascade`);
  await rm(join(dataDir, 'orgs', o.slug), { recursive: true, force: true });
  return ok('/plataforma', 'removido');
}

// ---------- planos ----------

async function planos(c: Ctx) {
  const lista = await sistema(c, (q) => q('select * from planos order by mensalidade_centavos, nome'));
  const form = (p?: Row) => html`<form method="post" action="/plataforma/planos" class="grade compacto">${csrf(c)}<input type="hidden" name="id" value="${p?.id ?? ''}">
    <label class="campo"><span>Nome do plano</span><input name="nome" value="${p?.nome ?? ''}" required maxlength="60"></label>
    <label class="campo"><span>Mensalidade (R$)</span><input name="preco" inputmode="decimal" value="${p ? (p.mensalidade_centavos / 100).toFixed(2).replace('.', ',') : ''}" required></label>
    <label class="campo"><span>Limite de alunos</span><input type="number" name="alunos" value="${p?.limite_alunos ?? 500}" required></label>
    <label class="campo"><span>Armazenamento (MB)</span><input type="number" name="mb" value="${p?.limite_mb ?? 5120}" required></label>
    <div class="largo opcoes">${Object.entries(MODULOS).map(([k, v]) => html`<label class="marcar"><input type="checkbox" name="m" value="${k}" ${!p || p.modulos.includes(k) ? 'checked' : ''}> <span>${v}</span></label>`)}</div>
    <div class="largo"><button class="btn">${p ? 'Salvar plano' : 'Criar plano'}</button></div></form>`;
  return pagina(c, 'Planos', html`<p>Mudar um plano vale para quem você aplicar de novo; escolas já configuradas não mudam sozinhas.</p>
    ${lista.map((p) => cartao(`${p.nome} — ${moeda(p.mensalidade_centavos)}`, form(p)))}${cartao('Novo plano', form())}`);
}

async function salvarPlano(c: Ctx) {
  const preco = paraCentavos(campo(c, 'preco'));
  exigir(preco !== null, 'Preço inválido.');
  const v = [obrigatorio(campo(c, 'nome'), 'Nome', 60), c.form!.getAll('m').map(String).filter((m) => m in MODULOS), inteiro(c, 'alunos', 1, 100_000, 'Alunos'), inteiro(c, 'mb', 50, 1_000_000, 'Armazenamento'), preco];
  const id = campo(c, 'id');
  await sistema(c, async (q) => {
    if (id) await q('update planos set nome=$1, modulos=$2::text[], limite_alunos=$3, limite_mb=$4, mensalidade_centavos=$5 where id=$6', [...v, uuid(id, 'plano')]);
    else await q('insert into planos (nome, modulos, limite_alunos, limite_mb, mensalidade_centavos) values ($1,$2::text[],$3,$4,$5)', v);
    await auditar(q, c, 'plataforma.plano', 'planos', id || null);
  });
  return ok('/plataforma/planos');
}

// ---------- avisos gerais e alertas ----------

async function avisos(c: Ctx) {
  const lista = await sistema(c, (q) => q('select * from avisos_gerais order by id desc limit 30'));
  return pagina(c, 'Aviso a todas as escolas', html`
    ${cartao('Novo aviso', formulario(c, { acao: '/plataforma/avisos', botao: 'Publicar', campos: [
      { nome: 'titulo', rotulo: 'Título', obrigatorio: true }, { nome: 'ate', rotulo: 'Mostrar até', tipo: 'date', obrigatorio: true, valor: somarDias(hoje(), 7) },
      { nome: 'corpo', rotulo: 'Mensagem (aparece no painel da equipe das escolas)', tipo: 'textarea', obrigatorio: true, max: 1000 }] }))}
    ${cartao('Publicados', tabela(['Título', 'Até', ''], lista.map((a) => [a.titulo, dataBR(a.ate), botaoPost(c, '/plataforma/avisos/remover', 'Remover', 'perigo', 'Remover este aviso?', { id: String(a.id) })]), 'Nenhum aviso.'))}`);
}

async function alertasPlataforma(c: Ctx) {
  const linhas = await sistema(c, async (q) => {
    const r = await q('select em, tipo, detalhe, lido from alertas order by id desc limit 100');
    await q('update alertas set lido = true where not lido');
    return r;
  });
  return pagina(c, 'Alertas', cartao('Últimos alertas', tabela(['Quando', 'O que houve', 'Detalhe', ''], linhas.map((a) => [dataHora(a.em), TIPOS_ALERTA[a.tipo] ?? a.tipo, a.detalhe, a.lido ? '' : selo('pendente', 'Novo')]), 'Nenhum alerta.')));
}

// ---------- sua conta de recebimento ----------

async function ajustes(c: Ctx) {
  const atual = await sistema(c, (q) => lerSegredo<{ ambiente: string }>(q, 'asaas', c.app.config.appKey, 'plataforma'));
  const producao = c.app.config.asaasPermiteProducao;
  return pagina(c, 'Ajustes', html`
    ${cartao('Sua conta Asaas (para cobrar as escolas)', html`<p>${atual ? selo('ativo', `Conectada · ${atual.ambiente}`) : selo('inativo', 'Não conectada')}</p>
      <p><small>Sem conta conectada, as faturas são geradas do mesmo jeito e você marca como pagas quando receber por fora.</small></p>
      ${formulario(c, { acao: '/plataforma/ajustes/asaas', botao: atual ? 'Trocar chave' : 'Conectar', campos: [
        { nome: 'chave', rotulo: 'Chave de API do Asaas', tipo: 'password', obrigatorio: true, max: 300 },
        { nome: 'ambiente', rotulo: 'Ambiente', tipo: 'select', obrigatorio: true, valor: atual?.ambiente ?? 'sandbox', opcoes: [{ valor: 'sandbox', texto: 'Testes (sem dinheiro real)' }, ...(producao ? [{ valor: 'producao', texto: 'Produção (cobrança real)' }] : [])] },
        { nome: 'senha', rotulo: 'Sua senha', tipo: 'password', obrigatorio: true }] })}
      ${atual ? botaoPost(c, '/plataforma/ajustes/asaas/remover', 'Desconectar', 'perigo', 'Remover a sua chave do Asaas?') : ''}`)}`);
}

async function salvarAsaas(c: Ctx) {
  const chave = campo(c, 'chave');
  exigir(chave.length >= 20 && chave.length <= 300 && !/\s/.test(chave), 'Essa não parece ser uma chave de API válida.');
  const ambiente = umDe(campo(c, 'ambiente'), ['sandbox', 'producao']);
  exigir(ambiente === 'sandbox' || c.app.config.asaasPermiteProducao, 'Cobrança real ainda não foi liberada no servidor.');
  await confirmarSenha(c);
  const webhook = token(32);
  await sistema(c, async (q) => {
    await gravarSegredo(q, 'asaas', { apiKey: chave, ambiente, webhookHash: sha256(webhook) }, c.app.config.appKey, 'plataforma');
    await auditar(q, c, 'plataforma.asaas', 'segredos', null, { ambiente });
    await alertar(c.app, q, 'integracao', 'A conta Asaas da plataforma foi alterada.');
  });
  return pagina(c, 'Conta conectada', cartao('Cadastre o aviso de pagamento no Asaas', html`
    <p>Em <b>Integrações → Webhooks</b>, use os dados abaixo. O token aparece <b>só agora</b>.</p>
    <p><b>URL</b><br><code class="texto-longo">${new URL('/plataforma/api/webhooks/asaas', c.app.config.appUrl).href}</code></p>
    <p><b>Token de autenticação</b><br><code class="chave">${webhook}</code></p>
    <p class="acoes"><button type="button" class="btn sec" data-copiar="${webhook}">Copiar token</button><a class="btn" href="/plataforma/ajustes">Concluir</a></p>`));
}

/** Aviso do Asaas sobre a mensalidade de uma escola: a situação é sempre reconsultada. */
async function webhook(c: Ctx) {
  const cfg = await asaasDaPlataforma(c.app);
  if (!cfg) throw new Erro(503, 'Integração não configurada.');
  c.app.limitador.consumir(`webhook:${c.ip}`, 300, 60_000);
  if (!iguais(sha256(c.req.headers.get('asaas-access-token') ?? ''), cfg.webhookHash)) throw new Erro(401, 'Não autorizado.');
  const corpo = (await c.req.json().catch(() => null)) as { payment?: { id?: string } } | null;
  const pid = corpo?.payment?.id;
  if (!pid || !/^[\w-]{3,60}$/.test(pid)) return new Response('ok');
  const [f] = await sistema(c, (q) => q('select id, organizacao_id, status from faturas where gateway_id = $1', [pid]));
  if (!f) return new Response('ok');
  const real = await asaas<{ status: string; paymentDate?: string; deleted?: boolean }>(cfg, `/payments/${pid}`);
  const pago = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(real.status) && !real.deleted;
  const estornado = ['REFUNDED', 'CHARGEBACK_REQUESTED'].includes(real.status);
  if ((pago && f.status === 'aberta') || (estornado && f.status === 'paga')) {
    await sistema(c, async (q) => {
      await q('update faturas set status = $2, pago_em = $3 where id = $1', [f.id, pago ? 'paga' : 'aberta', pago ? (real.paymentDate ?? hoje()) : null]);
      await auditar(q, null, 'plataforma.fatura_webhook', 'organizacoes', f.organizacao_id, { situacao: real.status });
    });
    await recalcularBloqueio(c.app, f.organizacao_id);
  }
  return new Response('ok');
}

export const rotasWebhookPlataforma: Rota[] = [rota('POST', '/api/webhooks/asaas', 'publico', webhook, { semCsrf: true })];

export const rotasGestao: Rota[] = [
  rota('POST', '/escolas/:id/identidade', 'plataforma', identidade),
  rota('POST', '/escolas/:id/modulos', 'plataforma', modulos),
  rota('POST', '/escolas/:id/plano', 'plataforma', async (c) => {
    const o = await obterOrg(c);
    await aplicarPlano(c, o, uuid(campo(c, 'plano'), 'plano'));
    return voltar(o);
  }),
  rota('POST', '/escolas/:id/cobranca', 'plataforma', cobranca),
  rota('POST', '/escolas/:id/faturas', 'plataforma', novaFatura),
  rota('POST', '/escolas/:id/faturas/:fid', 'plataforma', acaoFatura),
  rota('POST', '/escolas/:id/suporte', 'plataforma', entrarSuporte),
  rota('POST', '/escolas/:id/encerrar', 'plataforma', encerrar),
  rota('POST', '/escolas/:id/excluir', 'plataforma', excluir),
  rota('GET', '/planos', 'plataforma', planos),
  rota('POST', '/planos', 'plataforma', salvarPlano),
  rota('GET', '/avisos', 'plataforma', avisos),
  rota('POST', '/avisos', 'plataforma', async (c) => {
    const titulo = obrigatorio(campo(c, 'titulo'), 'Título', 120), corpo = obrigatorio(campo(c, 'corpo'), 'Mensagem', 1000);
    const ate = data(campo(c, 'ate'), 'data');
    await sistema(c, async (q) => {
      await q('insert into avisos_gerais (titulo, corpo, ate) values ($1,$2,$3)', [titulo, corpo, ate]);
      await auditar(q, c, 'plataforma.aviso', 'avisos_gerais', null);
    });
    return ok('/plataforma/avisos', 'enviado');
  }),
  rota('POST', '/avisos/remover', 'plataforma', async (c) => {
    await sistema(c, (q) => q('delete from avisos_gerais where id = $1', [inteiro(c, 'id', 1, 1_000_000_000, 'Aviso')]));
    return ok('/plataforma/avisos', 'removido');
  }),
  rota('GET', '/alertas', 'plataforma', alertasPlataforma),
  rota('GET', '/ajustes', 'plataforma', ajustes),
  rota('POST', '/ajustes/asaas', 'plataforma', salvarAsaas),
  rota('POST', '/ajustes/asaas/remover', 'plataforma', async (c) => {
    await sistema(c, async (q) => {
      await apagarSegredo(q, 'asaas');
      await auditar(q, c, 'plataforma.asaas_remover', 'segredos', null);
    });
    return ok('/plataforma/ajustes', 'removido');
  }),
];
