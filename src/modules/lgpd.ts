import { auditar } from '../core/audit.ts';
import type { Query, Row } from '../core/db.ts';
import { apagarArquivo } from '../core/files.ts';
import { dataBR, dataHora } from '../core/format.ts';
import { html, Html } from '../core/html.ts';
import { campo, como, naoEncontrado, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { exigir, umDe } from '../core/validate.ts';
import { botaoPost, cartao, formulario, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

const TIPOS = {
  acesso: 'Saber quais dados vocês têm', correcao: 'Corrigir dados', portabilidade: 'Receber meus dados (portabilidade)',
  exclusao: 'Excluir dados', revogacao: 'Retirar um consentimento',
} as const;
const FINALIDADES = { comunicacoes: 'Receber comunicados e lembretes além dos obrigatórios', imagem: 'Uso de imagem em materiais da instituição' } as const;

const instituicao = async (c: Ctx) => (await sistema(c, (q) => q('select * from configuracoes')))[0]!;

function identificacao(i: Row) {
  return html`<p><b>Controlador:</b> ${i.nome_instituicao}${i.cnpj ? ` · CNPJ ${i.cnpj}` : ''}${i.endereco ? ` · ${i.endereco}` : ''}<br>
    <b>Encarregado (DPO):</b> ${i.encarregado ?? 'a definir'} · <b>Contato:</b> ${i.email_privacidade ?? i.telefone ?? 'a definir'} · <b>Versão:</b> ${i.versao_politica}</p>`;
}

async function privacidade(c: Ctx) {
  const i = await instituicao(c);
  return pagina(c, 'Política de Privacidade', cartao('Como tratamos dados pessoais (LGPD — Lei 13.709/2018)', html`
    ${identificacao(i)}
    <h3>Quais dados e para quê</h3>
    ${tabela(['Dados', 'Finalidade', 'Base legal', 'Guarda'], [
      ['Identificação e contato de alunos e responsáveis', 'Matrícula e gestão da formação', 'Execução de contrato (art. 7º, V)', 'Vínculo + 5 anos'],
      ['Documentos enviados', 'Comprovar requisitos de matrícula e do programa de aprendizagem', 'Obrigação legal e contrato (art. 7º, II e V)', 'Vínculo + 5 anos'],
      ['Frequência e notas', 'Acompanhamento pedagógico e certificação', 'Obrigação legal (art. 7º, II)', 'Prazo da legislação educacional'],
      ['Cobranças e pagamentos', 'Cobrança, recibos e obrigações fiscais', 'Contrato e obrigação legal', '5 anos (fiscal)'],
      ['Registros de acesso (data, hora, IP)', 'Segurança e prevenção a fraudes', 'Obrigação legal (Marco Civil, art. 15) e legítimo interesse', 'No mínimo 6 meses; até 5 anos'],
      ['Uso de imagem e comunicados opcionais', 'Divulgação e lembretes', 'Consentimento (art. 7º, I)', 'Até você retirar'],
    ])}
    <h3>Crianças e adolescentes</h3><p>O tratamento observa o melhor interesse (art. 14). Menores não assinam contratos sozinhos, e consentimentos de crianças são dados pelo responsável. Não usamos dados para publicidade nem montamos perfis comerciais.</p>
    <h3>Com quem compartilhamos</h3><p>Apenas com operadores necessários (hospedagem e, quando usado, o gateway de pagamento, que recebe nome, CPF/CNPJ, e-mail e dados da cobrança; e, quando a escola envia avisos, o provedor de e-mail dela e o WhatsApp/Meta, que recebem o contato e o texto do aviso), com a empresa parceira do aprendiz (frequência e vigência do contrato) e com autoridades quando a lei exigir. Não vendemos dados.</p>
    <h3>Seus direitos</h3><p>Confirmação, acesso, correção, anonimização, portabilidade, eliminação, informação sobre compartilhamento e revogação do consentimento (art. 18). Use <b>Minha conta → Privacidade</b> ou o contato acima. Respondemos em até 15 dias. Você também pode reclamar à ANPD.</p>
    <h3>Segurança</h3><p>Conexão criptografada, senhas protegidas por Argon2id, documentos cifrados, controle de acesso por perfil e trilha de auditoria.</p>`));
}

const termos = async (c: Ctx) => pagina(c, 'Termos de Uso', cartao('Regras de uso do portal', html`
  ${identificacao(await instituicao(c))}
  <h3>Conta</h3><p>O acesso é pessoal e intransferível. Não compartilhe sua senha. Avise a secretaria se suspeitar de uso indevido.</p>
  <h3>Uso aceitável</h3><p>É proibido tentar acessar dados de outras pessoas, enviar arquivos maliciosos ou automatizar acessos.</p>
  <h3>Cobranças</h3><p>Valores, vencimentos e descontos seguem o contrato assinado. Em atraso, incidem multa e juros nos limites legais, sempre exibidos antes do pagamento. Contestações e reembolsos devem ser pedidos à secretaria pela área de Solicitações; o direito de arrependimento e as regras do Código de Defesa do Consumidor são respeitados.</p>
  <h3>Documentos</h3><p>Envie apenas documentos verdadeiros e que lhe pertençam ou pertençam ao aluno sob sua responsabilidade.</p>`));

const cookies = async (c: Ctx) => pagina(c, 'Cookies', cartao('Usamos apenas o essencial', html`
  <p>O portal usa apenas <b>dois cookies essenciais</b>: um de sessão, para manter você conectado, e um que lembra qual é a sua escola. São protegidos (HttpOnly, SameSite).</p>
  <p>Não há cookies de publicidade, rastreamento ou análise de terceiros. Por isso não existe aviso de consentimento de cookies.</p>`));

async function minhaPrivacidade(c: Ctx) {
  const r = await como(c, async (q) => ({
    cons: await q('select distinct on (finalidade) finalidade, concedido, criado_em from consentimentos where usuario_id = $1 order by finalidade, id desc', [c.user!.id]),
    pedidos: await q('select * from pedidos_lgpd where usuario_id = $1 order by criado_em desc', [c.user!.id]),
  }));
  const estado = new Map(r.cons.map((x) => [x.finalidade, x]));
  return pagina(c, 'Meus dados e privacidade', html`
    ${cartao('Baixar meus dados', html`<p>Um arquivo com os dados ligados à sua conta.</p><a class="btn sec" href="/conta/privacidade/exportar">Baixar (JSON)</a>`)}
    ${cartao('Consentimentos opcionais', tabela(['Finalidade', 'Situação', ''], Object.entries(FINALIDADES).map(([k, t]) => {
      const sim = estado.get(k)?.concedido === true;
      return [t, sim ? selo('ativo', 'Autorizado') : selo('inativo', 'Não autorizado'), botaoPost(c, '/conta/privacidade/consentimento', sim ? 'Retirar' : 'Autorizar', 'sec', undefined, { finalidade: k, concedido: sim ? '0' : '1' })];
    })))}
    ${cartao('Fazer um pedido', formulario(c, { acao: '/conta/privacidade/pedido', botao: 'Enviar pedido', campos: [
      { nome: 'tipo', rotulo: 'Pedido', tipo: 'select', obrigatorio: true, opcoes: Object.entries(TIPOS).map(([valor, texto]) => ({ valor, texto })) },
      { nome: 'detalhe', rotulo: 'Detalhes', tipo: 'textarea', max: 1000 }] }))}
    ${cartao('Meus pedidos', tabela(['Pedido', 'Aberto em', 'Prazo', 'Situação', 'Resposta'], r.pedidos.map((p) => [TIPOS[p.tipo as keyof typeof TIPOS], dataHora(p.criado_em), dataBR(p.prazo), selo(p.status), p.resposta ?? '—']), 'Nenhum pedido.'))}
    <p><a href="/privacidade">Ler a Política de Privacidade</a></p>`);
}

async function exportar(c: Ctx) {
  c.app.limitador.consumir(`exportar:${c.user!.id}`, 5, 60 * 60_000);
  const uid = c.user!.id;
  const [conta] = await sistema(c, (q) => q('select nome, email, cpf, papel, criado_em, ultimo_login from usuarios where id = $1', [uid]));
  const familia = c.user!.papel === 'aluno' || c.user!.papel === 'responsavel';
  const dados = await como(c, async (q) => {
    const out: Record<string, unknown> = {
      conta,
      consentimentos: await q('select finalidade, concedido, versao, criado_em from consentimentos where usuario_id = $1', [uid]),
      pedidos_lgpd: await q('select tipo, detalhe, status, resposta, criado_em from pedidos_lgpd where usuario_id = $1', [uid]),
    };
    if (familia) {
      const meus = 'in (select app_alunos())';
      out.cadastro_responsavel = await q('select nome, cpf, email, telefone, endereco from responsaveis where usuario_id = $1', [uid]);
      out.alunos = await q(`select nome, matricula, cpf, rg, data_nascimento, email, telefone, endereco, status from alunos where id ${meus}`);
      out.cobrancas = await q(`select descricao, competencia, valor_centavos, vencimento, status, pago_em, valor_pago_centavos, forma from cobrancas where aluno_id ${meus}`);
      out.documentos = await q(`select titulo, status, enviado_em from documentos where aluno_id ${meus}`);
      out.contratos = await q(`select titulo, corpo, status, aceito_em from contratos where aluno_id ${meus}`);
      out.solicitacoes = await q(`select tipo, mensagem, status, resposta, criada_em from solicitacoes where aluno_id ${meus}`);
      out.frequencia = await q(`select x.data, p.situacao from presencas p join aulas x on x.id = p.aula_id where p.aluno_id ${meus}`);
      out.notas = await q(`select v.titulo, n.nota, v.nota_maxima from notas n join avaliacoes v on v.id = n.avaliacao_id where n.aluno_id ${meus}`);
    }
    await auditar(q, c, 'lgpd.exportar_dados', 'usuarios', uid);
    return out;
  });
  return new Response(JSON.stringify(dados, null, 2), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="meus-dados.json"' },
  });
}

async function fila(c: Ctx) {
  const lista = await sistema(c, (q) => q(`select p.*, u.nome, u.papel from pedidos_lgpd p join usuarios u on u.id = p.usuario_id order by (p.status='aberto') desc, p.prazo limit 200`));
  return pagina(c, 'Pedidos de titulares (LGPD)', html`
    <p>Prazo de resposta: 15 dias. Para excluir dados de um aluno, abra a ficha dele e use <b>Anonimizar</b> (somente administrador).</p>
    ${lista.length ? lista.map((p) => cartao(`${TIPOS[p.tipo as keyof typeof TIPOS]} — ${p.nome}`, html`
      <p>${selo(p.status)} <small>${p.papel} · aberto em ${dataHora(p.criado_em)} · prazo ${dataBR(p.prazo)}</small></p>${p.detalhe ? html`<p class="texto-longo">${p.detalhe}</p>` : ''}
      ${p.status === 'aberto' ? formulario(c, { acao: `/lgpd/${p.id}/responder`, botao: 'Registrar resposta', compacto: true, campos: [
        { nome: 'status', rotulo: 'Resultado', tipo: 'select', obrigatorio: true, opcoes: [{ valor: 'concluido', texto: 'Atendido' }, { valor: 'recusado', texto: 'Recusado (justifique)' }] },
        { nome: 'resposta', rotulo: 'Resposta ao titular', obrigatorio: true, max: 1000 }] }) : html`<p><b>Resposta:</b> ${p.resposta}</p>`}`)) : html`<p class="vazio">Nenhum pedido.</p>`}`);
}

/** Irreversível. Mantém apenas o que a lei manda guardar (financeiro e contratos). */
export async function anonimizarAluno(q: Query, alunoId: string): Promise<string[]> {
  const [a] = await q('select id, matricula, usuario_id from alunos where id = $1 and anonimizado_em is null', [alunoId]);
  if (!a) throw naoEncontrado();
  const arquivos = (await q('select arquivo_id from documentos where aluno_id = $1', [alunoId])).map((r) => r.arquivo_id as string);
  await q("update documentos set excluido_em = coalesce(excluido_em, now()), titulo = 'removido', visivel_portal = false where aluno_id = $1", [alunoId]);
  await q("update arquivos set nome = 'removido' where id in (select arquivo_id from documentos where aluno_id = $1)", [alunoId]);
  await q('update solicitacoes set mensagem = null, resposta = null where aluno_id = $1', [alunoId]);
  const usuarios = [a.usuario_id];
  // responsáveis que só respondem por este aluno também saem
  const resp = await q(`select r.id, r.usuario_id from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id
     where ar.aluno_id = $1 and not exists (select 1 from aluno_responsaveis o join alunos x on x.id = o.aluno_id where o.responsavel_id = r.id and o.aluno_id <> $1 and x.anonimizado_em is null)`, [alunoId]);
  for (const r of resp) {
    await q("update responsaveis set nome = 'Titular anonimizado', cpf = null, email = null, telefone = null, endereco = null, usuario_id = null, excluido_em = now() where id = $1", [r.id]);
    usuarios.push(r.usuario_id);
  }
  await q(`update alunos set nome = 'Titular anonimizado (mat. ' || matricula || ')', cpf = null, rg = null, email = null, telefone = null, endereco = null,
      observacoes = null, data_nascimento = null, usuario_id = null, gateway_cliente_id = null, status = 'desligado', anonimizado_em = now() where id = $1`, [alunoId]);
  for (const u of usuarios.filter(Boolean)) {
    await q("update usuarios set nome = 'Anonimizado', email = null, cpf = null, senha_hash = null, ativo = false where id = $1", [u]);
    await q('delete from sessoes where usuario_id = $1', [u]);
    await q('delete from convites where usuario_id = $1', [u]);
  }
  return arquivos;
}

export const rotasLgpd: Rota[] = [
  rota('GET', '/privacidade', 'publico', privacidade),
  rota('GET', '/termos', 'publico', termos),
  rota('GET', '/cookies', 'publico', cookies),
  rota('GET', '/conta/privacidade', 'sessao', minhaPrivacidade),
  rota('GET', '/conta/privacidade/exportar', 'sessao', exportar),
  rota('POST', '/conta/privacidade/consentimento', 'sessao', async (c) => {
    const f = umDe(campo(c, 'finalidade'), ['comunicacoes', 'imagem']);
    await como(c, async (q) => {
      // para menor de idade, quem consente é o responsável
      if (c.user!.papel === 'aluno') {
        const [a] = await q("select 1 from alunos where usuario_id = $1 and data_nascimento > current_date - interval '18 years'", [c.user!.id]);
        exigir(!a, 'Menores de 18 anos: este consentimento é dado pelo responsável.');
      }
      await q('insert into consentimentos (usuario_id, finalidade, concedido, versao, ip) select $1, $2, $3, versao_politica, $4 from configuracoes', [c.user!.id, f, campo(c, 'concedido') === '1', c.ip]);
      await auditar(q, c, 'lgpd.consentimento', 'usuarios', c.user!.id, { finalidade: f, concedido: campo(c, 'concedido') === '1' });
    });
    return ok('/conta/privacidade');
  }),
  rota('POST', '/conta/privacidade/pedido', 'sessao', async (c) => {
    c.app.limitador.consumir(`lgpd:${c.user!.id}`, 5, 60 * 60_000);
    const tipo = umDe(campo(c, 'tipo'), Object.keys(TIPOS) as (keyof typeof TIPOS)[]);
    await como(c, async (q) => {
      await q('insert into pedidos_lgpd (usuario_id, tipo, detalhe) values ($1,$2,$3)', [c.user!.id, tipo, campo(c, 'detalhe').slice(0, 1000) || null]);
      await auditar(q, c, 'lgpd.pedido', 'usuarios', c.user!.id, { tipo });
    });
    return ok('/conta/privacidade', 'enviado');
  }),
  rota('GET', '/lgpd', 'lgpd', fila),
  rota('POST', '/lgpd/:id/responder', 'lgpd', async (c) => {
    const s = umDe(campo(c, 'status'), ['concluido', 'recusado']);
    const resposta = campo(c, 'resposta').slice(0, 1000);
    exigir(resposta, 'Escreva a resposta.');
    await como(c, async (q) => {
      await q('update pedidos_lgpd set status=$2, resposta=$3, respondido_em=now() where id=$1', [c.params.id, s, resposta]);
      await auditar(q, c, 'lgpd.responder', 'pedidos_lgpd', c.params.id, { status: s });
    });
    return ok('/lgpd');
  }),
  rota('POST', '/lgpd/anonimizar/:id', 'lgpd.anonimizar', async (c) => {
    const arquivos = await sistema(c, async (q) => {
      const [a] = await q('select matricula from alunos where id = $1', [c.params.id]);
      exigir(a && String(a.matricula) === campo(c, 'confirmacao'), 'A matrícula digitada não confere.');
      const lista = await anonimizarAluno(q, c.params.id!);
      await auditar(q, c, 'lgpd.anonimizar', 'alunos', c.params.id);
      return lista;
    });
    for (const id of arquivos) await apagarArquivo(c.app, id);
    return ok('/alunos', 'removido');
  }),
];
