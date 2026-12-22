/** Fila de e-mails e WhatsApp da escola: sem envio em dobro, com teto diário e registro do que falhou. */
import { enviarEmail, type Smtp } from '../integrations/email.ts';
import { enviarWhatsapp, telefoneInternacional, type Zap } from '../integrations/whatsapp.ts';
import { alertar } from './alertas.ts';
import type { Query, Row } from './db.ts';
import type { App } from './http.ts';
import { lerSegredo } from './segredos.ts';

export type Envio = { email?: (cfg: Smtp, para: string, assunto: string, corpo: string) => Promise<void>; whatsapp?: (cfg: Zap, para: string, nome: string, texto: string) => Promise<void> };
export type Pessoa = { nome: string; email?: string | null; telefone?: string | null; usuario_id?: string | null };

/** Coloca na fila de cada canal que a escola ligou. A "referência" impede repetir o mesmo aviso. */
export async function avisar(q: Query, cfg: Row, p: Pessoa, assunto: string, corpo: string, referencia: string) {
  if (p.usuario_id) {
    const [c] = await q("select concedido from consentimentos where usuario_id = $1 and finalidade = 'comunicacoes' order by id desc limit 1", [p.usuario_id]);
    if (c && !c.concedido) return 0; // a pessoa pediu para não receber
  }
  let n = 0;
  const zap = telefoneInternacional(p.telefone);
  for (const [ligado, canal, destino] of [[cfg.canal_email, 'email', p.email], [cfg.canal_whatsapp, 'whatsapp', zap]] as const) {
    if (!ligado || !destino) continue;
    n += (await q('insert into mensagens (canal, destino, nome, assunto, corpo, referencia) values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning 1',
      [canal, destino, p.nome, assunto, corpo, referencia])).length;
  }
  return n;
}

export async function entregar(app: App, envio: Envio = {}) {
  const org = app.org!;
  const { smtp, zap, pendentes } = await app.db.run('system', async (q) => {
    const [c] = await q('select limite_mensagens_dia, canal_email, canal_whatsapp from configuracoes');
    const [u] = await q("select count(*) as n from mensagens where enviada_em > now() - interval '24 hours'");
    const resta = Math.min(100, Math.max(0, c!.limite_mensagens_dia - u!.n)); // freio de custo
    return {
      smtp: c!.canal_email ? await lerSegredo<Smtp>(q, 'smtp', app.config.appKey, org.id) : null,
      zap: c!.canal_whatsapp ? await lerSegredo<Zap>(q, 'whatsapp', app.config.appKey, org.id) : null,
      pendentes: await q("select * from mensagens where status = 'pendente' and tentativas < 3 order by criada_em limit $1", [resta]),
    };
  });
  let enviadas = 0, falhas = 0;
  for (const m of pendentes) {
    const cfg = m.canal === 'email' ? smtp : zap;
    if (!cfg) continue;
    // reserva antes de enviar: duas execuções ao mesmo tempo não mandam a mesma mensagem
    const reservada = await app.db.run('system', (q) => q('update mensagens set tentativas = tentativas + 1 where id = $1 and tentativas = $2 returning 1', [m.id, m.tentativas]));
    if (!reservada.length) continue;
    try {
      if (m.canal === 'email') await (envio.email ?? enviarEmail)(cfg as Smtp, m.destino, m.assunto, m.corpo);
      else await (envio.whatsapp ?? enviarWhatsapp)(cfg as Zap, m.destino, m.nome ?? '', m.corpo);
      await app.db.run('system', (q) => q("update mensagens set status = 'enviada', enviada_em = now(), erro = null where id = $1", [m.id]));
      enviadas++;
    } catch (e: any) {
      falhas++;
      await app.db.run('system', async (q) => {
        const acabou = m.tentativas + 1 >= 3;
        await q('update mensagens set status = $2, erro = $3 where id = $1', [m.id, acabou ? 'falhou' : 'pendente', String(e?.message ?? e).slice(0, 200)]);
        if (acabou && !m.referencia.startsWith('alerta:')) await alertar(app, q, 'automacao', `Não conseguimos enviar uma mensagem por ${m.canal}. Confira a configuração.`);
      });
    }
  }
  return { enviadas, falhas };
}
