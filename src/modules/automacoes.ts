/** Tela das automações: o que roda sozinho e por quais canais (as contas são da própria escola). */
import { alertar } from '../core/alertas.ts';
import { auditar } from '../core/audit.ts';
import { rodarEscola } from '../core/automacoes.ts';
import { conferirSenha } from '../core/crypto.ts';
import { dataHora } from '../core/format.ts';
import { html } from '../core/html.ts';
import { campo, Erro, ok, rota, sistema, como, type Ctx, type Rota } from '../core/http.ts';
import { apagarSegredo, gravarSegredo, lerSegredo } from '../core/segredos.ts';
import { exigir, obrigatorio, umDe, uuid } from '../core/validate.ts';
import { EMAIL, enviarEmail, PORTAS_SMTP, resolverPublico, type Smtp } from '../integrations/email.ts';
import { enviarWhatsapp, telefoneInternacional, type Zap } from '../integrations/whatsapp.ts';
import { botaoPost, cartao, csrf, formulario, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

async function tela(c: Ctx, aviso = '', erro = false) {
  const r = await sistema(c, async (q) => ({
    cfg: (await q('select * from configuracoes'))[0]!,
    smtp: await lerSegredo<Smtp>(q, 'smtp', c.app.config.appKey, c.app.org!.id),
    zap: await lerSegredo<Zap>(q, 'whatsapp', c.app.config.appKey, c.app.org!.id),
    modelos: (await q('select id, nome from modelos_contrato where excluido_em is null order by nome')).map((m) => ({ valor: m.id, texto: m.nome })),
    historico: await q('select em, nome, ok, detalhe from automacoes order by id desc limit 30'),
    fila: await q(`select status, count(*) as n from mensagens where criada_em > now() - interval '30 days' group by status`),
    rascunhos: (await q("select count(*) as n from cobrancas where status = 'rascunho'"))[0]!.n as number,
  }));
  const { cfg, smtp, zap } = r;
  const tem = (m: string) => c.app.org!.modulos.includes(m);
  const conta = (s: string) => r.fila.find((f) => f.status === s)?.n ?? 0;
  return pagina(c, 'Automações e avisos', html`
    ${aviso ? html`<p class="aviso ${erro ? 'critico' : 'bom'}" role="status">${aviso}</p>` : ''}
    ${r.rascunhos ? html`<div class="aviso atencao">${r.rascunhos} cobrança(s) aguardando sua conferência em <a href="/financeiro?status=rascunho">Cobranças</a>. As famílias ainda não veem.
      ${botaoPost(c, '/financeiro/confirmar-rascunhos', 'Liberar todas', 'sec', 'Liberar todas as cobranças em rascunho para as famílias?')}</div>` : ''}
    ${cartao('O que roda sozinho', formulario(c, { acao: '/automacoes/regras', botao: 'Salvar regras', campos: [
      ...(tem('financeiro') ? [
        { nome: 'geracao_mensalidades', rotulo: 'Gerar mensalidades todo mês', tipo: 'select' as const, obrigatorio: true, valor: cfg.geracao_mensalidades,
          opcoes: [{ valor: 'desligada', texto: 'Desligado' }, { valor: 'conferir', texto: 'Gerar e esperar minha conferência' }, { valor: 'automatica', texto: 'Gerar e liberar direto' }] },
        { nome: 'dia_geracao', rotulo: 'No dia do mês (1 a 28)', tipo: 'number' as const, valor: cfg.dia_geracao, obrigatorio: true },
        { nome: 'dia_vencimento', rotulo: 'Vencimento no dia (1 a 28)', tipo: 'number' as const, valor: cfg.dia_vencimento, obrigatorio: true },
        { nome: 'lembretes', rotulo: 'Lembrar vencimentos e atrasos', tipo: 'checkbox' as const, valor: cfg.lembretes },
        { nome: 'dias_antes', rotulo: 'Avisar quantos dias antes', tipo: 'number' as const, valor: cfg.dias_antes, obrigatorio: true },
        { nome: 'dias_depois', rotulo: 'Cobrar quantos dias depois', tipo: 'number' as const, valor: cfg.dias_depois, obrigatorio: true }] : []),
      ...(tem('documentos') ? [{ nome: 'avisar_documentos', rotulo: 'Avisar documentos faltando (1 vez por mês)', tipo: 'checkbox' as const, valor: cfg.avisar_documentos }] : []),
      ...(tem('contratos') ? [{ nome: 'avisar_contratos', rotulo: 'Lembrar contratos sem aceite', tipo: 'checkbox' as const, valor: cfg.avisar_contratos },
        { nome: 'modelo_matricula_id', rotulo: 'Contrato gerado sozinho na matrícula', tipo: 'select' as const, valor: cfg.modelo_matricula_id, opcoes: r.modelos, ajuda: 'Vazio = não gerar' }] : []),
      { nome: 'relatorio_mensal', rotulo: 'Relatório do mês por e-mail aos administradores', tipo: 'checkbox', valor: cfg.relatorio_mensal },
      { nome: 'limite_mensagens_dia', rotulo: 'Máximo de mensagens por dia', tipo: 'number', valor: cfg.limite_mensagens_dia, obrigatorio: true, ajuda: 'Freio para não gastar além do planejado' }] }),
      botaoPost(c, '/automacoes/rodar', 'Rodar agora'))}
    ${cartao('E-mail da escola', html`<p>${cfg.canal_email && smtp ? selo('ativo', `Ligado · ${smtp.remetente}`) : selo('inativo', 'Desligado')}</p>
      <p><small>Use a conta de e-mail da escola (SMTP). No Gmail e no Outlook, crie uma "senha de app".</small></p>
      ${formulario(c, { acao: '/automacoes/email', botao: 'Salvar e ligar', compacto: true, campos: [
        { nome: 'host', rotulo: 'Servidor SMTP', valor: smtp?.host, obrigatorio: true },
        { nome: 'porta', rotulo: 'Porta', tipo: 'select', valor: String(smtp?.porta ?? 587), obrigatorio: true, opcoes: PORTAS_SMTP.map((p) => ({ valor: String(p), texto: String(p) })) },
        { nome: 'usuario', rotulo: 'Usuário', valor: smtp?.usuario, obrigatorio: true },
        { nome: 'senha_canal', rotulo: smtp ? 'Senha do e-mail (digite de novo)' : 'Senha do e-mail', tipo: 'password', obrigatorio: true },
        { nome: 'remetente', rotulo: 'E-mail remetente', tipo: 'email', valor: smtp?.remetente, obrigatorio: true },
        { nome: 'senha', rotulo: 'Sua senha do portal', tipo: 'password', obrigatorio: true, auto: 'current-password' }] })}
      ${smtp ? botaoPost(c, '/automacoes/email/remover', 'Desligar e apagar a senha', 'perigo', 'Desligar os e-mails?') : ''}`)}
    ${cartao('WhatsApp da escola', html`<p>${cfg.canal_whatsapp && zap ? selo('ativo', 'Ligado') : selo('inativo', 'Desligado')}</p>
      <p><small>Usa a API oficial do WhatsApp Business (Meta), na conta da escola; a Meta cobra pelas mensagens. O modelo aprovado precisa ter dois campos: {{1}} nome e {{2}} mensagem.</small></p>
      ${formulario(c, { acao: '/automacoes/whatsapp', botao: 'Salvar e ligar', compacto: true, campos: [
        { nome: 'numeroId', rotulo: 'ID do número de telefone', valor: zap?.numeroId, obrigatorio: true },
        { nome: 'modelo', rotulo: 'Nome do modelo aprovado', valor: zap?.modelo, obrigatorio: true },
        { nome: 'idioma', rotulo: 'Idioma do modelo', valor: zap?.idioma ?? 'pt_BR', obrigatorio: true },
        { nome: 'token', rotulo: zap ? 'Token de acesso (digite de novo)' : 'Token de acesso', tipo: 'password', obrigatorio: true, max: 600 },
        { nome: 'senha', rotulo: 'Sua senha do portal', tipo: 'password', obrigatorio: true, auto: 'current-password' }] })}
      ${zap ? botaoPost(c, '/automacoes/whatsapp/remover', 'Desligar e apagar o token', 'perigo', 'Desligar o WhatsApp?') : ''}`)}
    ${smtp || zap ? cartao('Enviar um teste', html`<form method="post" action="/automacoes/testar" class="filtros">${csrf(c)}
      <select name="canal" aria-label="Canal">${smtp ? html`<option value="email">E-mail</option>` : ''}${zap ? html`<option value="whatsapp">WhatsApp</option>` : ''}</select>
      <input name="destino" required maxlength="120" placeholder="Seu e-mail ou celular" aria-label="Destino"><button class="btn sec">Enviar teste</button></form>`) : ''}
    ${cartao('Mensagens nos últimos 30 dias', html`<p>${selo('concluida', `${conta('enviada')} enviadas`)} ${selo('pendente', `${conta('pendente')} na fila`)} ${selo('vencida', `${conta('falhou')} com falha`)}</p>`)}
    ${cartao('Histórico', tabela(['Quando', 'Tarefa', 'Resultado', ''], r.historico.map((h) => [dataHora(h.em), h.nome, h.detalhe, h.ok ? selo('concluida', 'ok') : selo('vencida', 'falhou')]), 'Nada rodou ainda.'))}`, erro ? 400 : 200);
}

const dia = (c: Ctx, nome: string, atual: number, min: number, max: number) => {
  if (!c.form!.has(nome)) return atual;
  const n = Number(campo(c, nome));
  exigir(Number.isInteger(n) && n >= min && n <= max, `Use um número de ${min} a ${max}.`);
  return n;
};

async function regras(c: Ctx) {
  await como(c, async (q) => {
    const [a] = await q('select * from configuracoes');
    const fin = c.form!.has('geracao_mensalidades');
    const marcado = (nome: string, atual: boolean, mostrado: boolean) => (mostrado ? campo(c, nome) === '1' : atual);
    const tem = (m: string) => c.app.org!.modulos.includes(m);
    const modelo = campo(c, 'modelo_matricula_id');
    await q(`update configuracoes set geracao_mensalidades=$1, dia_geracao=$2, dia_vencimento=$3, lembretes=$4, dias_antes=$5, dias_depois=$6,
        avisar_documentos=$7, avisar_contratos=$8, relatorio_mensal=$9, modelo_matricula_id=$10, limite_mensagens_dia=$11`, [
      fin ? umDe(campo(c, 'geracao_mensalidades'), ['desligada', 'conferir', 'automatica']) : a!.geracao_mensalidades,
      dia(c, 'dia_geracao', a!.dia_geracao, 1, 28), dia(c, 'dia_vencimento', a!.dia_vencimento, 1, 28),
      marcado('lembretes', a!.lembretes, fin), dia(c, 'dias_antes', a!.dias_antes, 0, 30), dia(c, 'dias_depois', a!.dias_depois, 1, 60),
      marcado('avisar_documentos', a!.avisar_documentos, tem('documentos')), marcado('avisar_contratos', a!.avisar_contratos, tem('contratos')),
      campo(c, 'relatorio_mensal') === '1', tem('contratos') ? (modelo ? uuid(modelo, 'modelo') : null) : a!.modelo_matricula_id,
      dia(c, 'limite_mensagens_dia', a!.limite_mensagens_dia, 0, 10_000)]);
    await auditar(q, c, 'automacoes.regras', 'configuracoes', null);
  });
  return ok('/automacoes');
}

async function confirmarSenha(c: Ctx) {
  c.app.limitador.consumir(`senha-canal:${c.user!.id}`, 6, 15 * 60_000);
  const [u] = await sistema(c, (q) => q('select senha_hash from usuarios where id = $1', [c.user!.id]));
  return conferirSenha(c.form!.get('senha')?.toString() ?? '', u!.senha_hash);
}

async function ligar(c: Ctx, canal: 'email' | 'whatsapp', chave: string, valor: object) {
  if (!(await confirmarSenha(c))) return tela(c, 'Senha do portal incorreta.', true);
  await sistema(c, async (q) => {
    await gravarSegredo(q, chave, valor, c.app.config.appKey, c.app.org!.id);
    await q(`update configuracoes set canal_${canal} = true`);
    await auditar(q, c, `automacoes.${canal}`, 'segredos', null);
    await alertar(c.app, q, 'integracao', `${c.user!.nome} alterou a conta de ${canal === 'email' ? 'e-mail' : 'WhatsApp'} da escola.`);
  });
  return ok('/automacoes');
}

async function salvarEmail(c: Ctx) {
  const cfg: Smtp = {
    host: obrigatorio(campo(c, 'host'), 'Servidor', 120).toLowerCase(), porta: Number(campo(c, 'porta')),
    usuario: obrigatorio(campo(c, 'usuario'), 'Usuário', 200), senha: obrigatorio(c.form!.get('senha_canal')?.toString() ?? '', 'Senha do e-mail', 300),
    remetente: campo(c, 'remetente').toLowerCase(),
  };
  exigir(PORTAS_SMTP.includes(cfg.porta), 'Porta não permitida.');
  exigir(EMAIL.test(cfg.remetente), 'E-mail remetente inválido.');
  await resolverPublico(cfg.host);
  return ligar(c, 'email', 'smtp', cfg);
}

async function salvarZap(c: Ctx) {
  const cfg: Zap = { token: campo(c, 'token'), numeroId: campo(c, 'numeroId'), modelo: campo(c, 'modelo'), idioma: campo(c, 'idioma') };
  exigir(cfg.token.length >= 20 && cfg.token.length <= 600 && !/\s/.test(cfg.token), 'Token inválido.');
  exigir(/^\d{5,25}$/.test(cfg.numeroId), 'O ID do número tem só dígitos.');
  exigir(/^[a-z0-9_]{1,100}$/.test(cfg.modelo), 'Nome do modelo: letras minúsculas, números e _.');
  exigir(/^[a-z]{2}(_[A-Z]{2})?$/.test(cfg.idioma), 'Idioma: ex. pt_BR.');
  return ligar(c, 'whatsapp', 'whatsapp', cfg);
}

async function desligar(c: Ctx, canal: 'email' | 'whatsapp', chave: string) {
  await sistema(c, async (q) => {
    await apagarSegredo(q, chave);
    await q(`update configuracoes set canal_${canal} = false`);
    await q("update mensagens set status = 'falhou', erro = 'canal desligado' where canal = $1 and status = 'pendente'", [canal]);
    await auditar(q, c, `automacoes.${canal}_remover`, 'segredos', null);
  });
  return ok('/automacoes', 'removido');
}

async function testar(c: Ctx) {
  c.app.limitador.consumir(`teste-envio:${c.app.org!.id}`, 5, 10 * 60_000);
  const canal = umDe(campo(c, 'canal'), ['email', 'whatsapp']);
  const destino = campo(c, 'destino');
  const cfg = await sistema(c, (q) => lerSegredo<any>(q, canal === 'email' ? 'smtp' : 'whatsapp', c.app.config.appKey, c.app.org!.id));
  exigir(cfg, 'Configure o canal antes.');
  const texto = `Teste do portal de ${c.app.org!.nome}. Se você recebeu, está funcionando.`;
  try {
    if (canal === 'email') await enviarEmail(cfg, destino.toLowerCase(), 'Teste do portal', texto);
    else {
      const numero = telefoneInternacional(destino);
      exigir(numero, 'Celular inválido. Use DDD + número.');
      await enviarWhatsapp(cfg, numero!, c.user!.nome, texto);
    }
  } catch (e: any) {
    if (e instanceof Erro) return tela(c, e.message, true);
    return tela(c, `Não foi possível enviar: ${String(e?.message ?? e).slice(0, 160)}`, true);
  }
  await sistema(c, (q) => auditar(q, c, 'automacoes.teste', 'configuracoes', null, { canal }));
  return tela(c, 'Teste enviado. Confira a caixa de entrada ou o celular.');
}

export const rotasAutomacoes: Rota[] = [
  rota('GET', '/automacoes', 'configuracoes', (c) => tela(c)),
  rota('POST', '/automacoes/regras', 'configuracoes', regras),
  rota('POST', '/automacoes/email', 'configuracoes', salvarEmail),
  rota('POST', '/automacoes/email/remover', 'configuracoes', (c) => desligar(c, 'email', 'smtp')),
  rota('POST', '/automacoes/whatsapp', 'configuracoes', salvarZap),
  rota('POST', '/automacoes/whatsapp/remover', 'configuracoes', (c) => desligar(c, 'whatsapp', 'whatsapp')),
  rota('POST', '/automacoes/testar', 'configuracoes', testar),
  rota('POST', '/automacoes/rodar', 'configuracoes', async (c) => {
    c.app.limitador.consumir(`rodar:${c.app.org!.id}`, 3, 10 * 60_000);
    await rodarEscola(c.app);
    await sistema(c, (q) => auditar(q, c, 'automacoes.rodar', 'configuracoes', null));
    return ok('/automacoes');
  }),
];
