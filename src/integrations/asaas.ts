/** Cliente do gateway Asaas. A chave de cada escola fica cifrada no banco e nunca volta para a tela. */
import type { Config } from '../config.ts';
import { Erro } from '../core/http.ts';

export type Asaas = NonNullable<Config['asaas']>;

/** O portal só consegue criar cobranças, notas fiscais e consultá-las. Transferência, saque, cartão ou compra: impossível pelo código. */
const PERMITIDO: [string, RegExp][] = [
  ['POST', /^\/customers$/], ['POST', /^\/payments$/], ['POST', /^\/invoices$/], ['GET', /^\/payments\/[\w-]+$/], ['GET', /^\/payments\/[\w-]+\/pixQrCode$/],
];

export async function asaas<T = any>(cfg: Asaas, caminho: string, corpo?: object, enviar: typeof fetch = fetch): Promise<T> {
  const metodo = corpo ? 'POST' : 'GET';
  if (!PERMITIDO.some(([m, r]) => m === metodo && r.test(caminho))) throw new Erro(500, 'Operação de pagamento não permitida.');
  const res = await enviar(cfg.baseUrl + caminho, {
    method: metodo,
    redirect: 'error',
    headers: { access_token: cfg.apiKey, 'content-type': 'application/json', 'user-agent': 'portal-escolar' },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    console.error(`[asaas] ${caminho.split('?')[0]} respondeu ${res.status}`);
    throw new Erro(502, 'O gateway de pagamento recusou a operação. Confira CPF/CNPJ do pagador e a configuração.');
  }
  return (await res.json()) as T;
}
