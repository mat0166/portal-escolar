/** Envio pelo WhatsApp Cloud API (conta da própria escola). Só mensagens de modelo aprovado pela Meta. */
export type Zap = { token: string; numeroId: string; modelo: string; idioma: string };

export function telefoneInternacional(t: string | null | undefined) {
  const d = (t ?? '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) return `55${d}`;
  return (d.length === 12 || d.length === 13) && d.startsWith('55') ? d : null;
}
const parametro = (s: string) => ({ type: 'text', text: s.replace(/\s+/g, ' ').trim().slice(0, 900) || '-' });

/** O modelo precisa ter dois campos no corpo: {{1}} nome e {{2}} mensagem. */
export async function enviarWhatsapp(cfg: Zap, para: string, nome: string, texto: string, enviar: typeof fetch = fetch) {
  if (!/^\d{5,25}$/.test(cfg.numeroId) || !/^\d{12,13}$/.test(para)) throw new Error('número inválido');
  const res = await enviar(`https://graph.facebook.com/v23.0/${cfg.numeroId}/messages`, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: para, type: 'template',
      template: { name: cfg.modelo, language: { code: cfg.idioma }, components: [{ type: 'body', parameters: [parametro(nome), parametro(texto)] }] },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`o WhatsApp respondeu ${res.status}`);
}
