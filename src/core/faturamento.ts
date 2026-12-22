/** Sua mensalidade por escola: gera a fatura, cobra pela conta Asaas da plataforma e aplica o bloqueio em etapas. */
import { asaas } from '../integrations/asaas.ts';
import { alertar } from './alertas.ts';
import { auditar } from './audit.ts';
import type { Query, Row } from './db.ts';
import { competenciaBR, dataBR, diasEntre, hoje, moeda, somarMeses } from './format.ts';
import { Erro, type App } from './http.ts';
import { lerSegredo } from './segredos.ts';

export type AsaasPlataforma = { apiKey: string; ambiente: 'sandbox' | 'producao'; webhookHash: string };
const banco = <T>(app: App, fn: (q: Query) => Promise<T>) => app.raiz.esquema('plataforma').run('system', fn);

export async function asaasDaPlataforma(app: App) {
  const s = await banco(app, (q) => lerSegredo<AsaasPlataforma>(q, 'asaas', app.config.appKey, 'plataforma'));
  if (!s || (s.ambiente === 'producao' && !app.config.asaasPermiteProducao)) return null;
  return { apiKey: s.apiKey, webhookHash: s.webhookHash, baseUrl: s.ambiente === 'producao' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3' };
}

/** Uma fatura por escola por mês. Depois do dia de vencimento, já nasce a do mês seguinte (ninguém começa devendo). */
export async function gerarFatura(app: App, o: Row, h = hoje()) {
  if (o.status !== 'ativa' || !o.mensalidade_centavos || (o.teste_ate && o.teste_ate >= h)) return null;
  const comp = Number(h.slice(8, 10)) <= o.dia_vencimento ? h.slice(0, 7) : somarMeses(h.slice(0, 7), 1);
  const [f] = await banco(app, (q) => q(`insert into faturas (organizacao_id, competencia, valor_centavos, vencimento) values ($1,$2,$3,$4)
      on conflict do nothing returning *`, [o.id, comp, o.mensalidade_centavos, `${comp}-${String(o.dia_vencimento).padStart(2, '0')}`]));
  return f ?? null;
}

export async function cobrarNoAsaas(app: App, faturaId: string) {
  const cfg = await asaasDaPlataforma(app);
  if (!cfg) throw new Erro(400, 'Conecte a sua conta Asaas em Ajustes.');
  const [f] = await banco(app, (q) => q(`select f.*, o.nome, o.documento, o.contato_email, o.gateway_cliente_id from faturas f join organizacoes o on o.id = f.organizacao_id where f.id = $1`, [faturaId]));
  if (!f || f.status !== 'aberta' || f.gateway_id) throw new Erro(400, 'Esta fatura já foi cobrada ou baixada.');
  if (!f.documento) throw new Erro(400, 'Informe o CNPJ ou CPF da escola antes de cobrar pelo Asaas.');
  const reserva = `emitindo:${f.id}`;
  const r = await banco(app, (q) => q('update faturas set gateway_id = $2 where id = $1 and gateway_id is null returning 1', [f.id, reserva]));
  if (!r.length) throw new Erro(400, 'Esta fatura já está sendo cobrada.');
  try {
    const cliente = f.gateway_cliente_id ?? (await asaas<{ id: string }>(cfg, '/customers', { name: f.nome, cpfCnpj: f.documento, email: f.contato_email ?? undefined, externalReference: f.organizacao_id })).id;
    const p = await asaas<{ id: string; invoiceUrl?: string }>(cfg, '/payments', {
      customer: cliente, billingType: 'UNDEFINED', value: f.valor_centavos / 100, dueDate: f.vencimento < hoje() ? hoje() : f.vencimento,
      description: `Mensalidade do sistema ${competenciaBR(f.competencia)}`, externalReference: f.id,
    });
    await banco(app, async (q) => {
      await q('update organizacoes set gateway_cliente_id = $2 where id = $1', [f.organizacao_id, cliente]);
      await q('update faturas set gateway_id = $2, link_pagamento = $3 where id = $1', [f.id, p.id, p.invoiceUrl ?? null]);
    });
  } catch (e) {
    await banco(app, (q) => q('update faturas set gateway_id = null where id = $1 and gateway_id = $2', [f.id, reserva]));
    throw e;
  }
}

export const nivelDeBloqueio = (o: Row, vencimentoMaisAntigo: string | null, h = hoje()) => {
  if (!o.bloqueio_automatico || !vencimentoMaisAntigo) return 'nenhum';
  const atraso = diasEntre(vencimentoMaisAntigo, h);
  return atraso >= o.suspensao_dias ? 'suspensa' : atraso >= o.consulta_dias ? 'consulta' : atraso >= o.aviso_dias ? 'aviso' : 'nenhum';
};

export async function recalcularBloqueio(app: App, orgId: string, h = hoje()) {
  return banco(app, async (q) => {
    const [o] = await q('select * from organizacoes where id = $1', [orgId]);
    const [f] = await q("select vencimento from faturas where organizacao_id = $1 and status = 'aberta' and vencimento < $2 order by vencimento limit 1", [orgId, h]);
    const nivel = nivelDeBloqueio(o!, f?.vencimento ?? null, h);
    if (nivel !== o!.bloqueio) {
      await q('update organizacoes set bloqueio = $2 where id = $1', [orgId, nivel]);
      await auditar(q, null, 'plataforma.bloqueio', 'organizacoes', orgId, { nivel });
      if (nivel !== 'nenhum' && f) await alertar({ ...app, org: null }, q, 'automacao', `${o!.nome}: bloqueio "${nivel}" (fatura de ${moeda(o!.mensalidade_centavos)} vencida em ${dataBR(f.vencimento)}).`);
    }
    return nivel;
  });
}

export async function rodarFaturamento(app: App, h = hoje()) {
  const orgs = await banco(app, (q) => q('select * from organizacoes'));
  const temAsaas = !!(await asaasDaPlataforma(app));
  for (const o of orgs) {
    try {
      const f = await gerarFatura(app, o, h);
      if (f && temAsaas && o.documento) await cobrarNoAsaas(app, f.id);
      await recalcularBloqueio(app, o.id, h);
    } catch (e: any) {
      console.error(`[faturamento] ${o.slug}: ${e?.message ?? e}`);
      await banco(app, (q) => alertar({ ...app, org: null }, q, 'automacao', `Faturamento de ${o.nome} falhou: confira os dados e a conta Asaas.`));
    }
  }
}
