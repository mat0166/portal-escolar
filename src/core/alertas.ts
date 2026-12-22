/** Alertas de segurança: ficam na tela do administrador e, se a escola tiver e-mail configurado, chegam por e-mail. */
import type { Query } from './db.ts';
import type { App } from './http.ts';

export const TIPOS_ALERTA: Record<string, string> = {
  novo_aparelho: 'Acesso de um aparelho novo',
  conta_bloqueada: 'Conta bloqueada por senhas erradas',
  exportacao: 'Exportação de dados',
  administrador: 'Mudança em administradores',
  integracao: 'Mudança em integrações',
  suporte: 'Acesso de suporte',
  automacao: 'Falha em automação',
  backup: 'Problema no backup',
};

export async function alertar(app: App, q: Query, tipo: keyof typeof TIPOS_ALERTA, detalhe: string, usuarioId?: string | null) {
  const [a] = await q('insert into alertas (tipo, detalhe, usuario_id) values ($1,$2,$3) returning id', [tipo, detalhe.slice(0, 300), usuarioId ?? null]);
  if (!app.org) return;
  await q(`insert into mensagens (canal, destino, nome, assunto, corpo, referencia)
      select 'email', u.email, u.nome, $1, $2, 'alerta:' || $3 || ':' || u.id from usuarios u, configuracoes c
       where c.canal_email and u.papel = 'admin' and u.ativo and u.email is not null and u.email not like '%.invalid'
    on conflict do nothing`, [`Alerta de segurança: ${TIPOS_ALERTA[tipo]}`, `${TIPOS_ALERTA[tipo]}.\n${detalhe}\n\nSe não reconhece, troque sua senha e avise a administração.`, String(a!.id)]);
}
