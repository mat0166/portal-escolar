/** A escola conecta a própria conta de pagamentos. A chave é gravada cifrada e nunca é exibida de volta. */
import { alertar } from '../core/alertas.ts';
import { auditar } from '../core/audit.ts';
import { cifrar, conferirSenha, sha256, token } from '../core/crypto.ts';
import { html, Html } from '../core/html.ts';
import { campo, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { exigir, umDe } from '../core/validate.ts';
import { botaoPost, cartao, formulario, selo } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

const enderecoWebhook = (c: Ctx) => new URL(`/api/webhooks/asaas?e=${c.app.org!.slug}`, c.app.config.appUrl).href;

export function cartaoGateway(c: Ctx): Html {
  const org = c.app.org!;
  const producao = c.app.config.asaasPermiteProducao;
  return cartao('Pagamentos (Asaas)', html`
    <p>${org.asaas_chave ? selo('ativo', `Configurado · ${org.asaas_ambiente}`) : selo('inativo', 'Não configurado')}</p>
    <p><small>O portal só consegue <b>criar e consultar cobranças</b>. Ele não faz saques, transferências nem compras. No painel do Asaas, ative também a restrição por IP e a confirmação de saques.</small></p>
    ${formulario(c, { acao: '/configuracoes/gateway', botao: org.asaas_chave ? 'Trocar chave' : 'Conectar', campos: [
      { nome: 'chave', rotulo: 'Chave de API do Asaas', tipo: 'password', obrigatorio: true, auto: 'off', ajuda: 'Fica cifrada. Depois de salva, ninguém consegue ver.', max: 300 },
      { nome: 'ambiente', rotulo: 'Ambiente', tipo: 'select', obrigatorio: true, valor: org.asaas_ambiente,
        opcoes: [{ valor: 'sandbox', texto: 'Testes (sem dinheiro real)' }, ...(producao ? [{ valor: 'producao', texto: 'Produção (cobrança real)' }] : [])] },
      { nome: 'senha', rotulo: 'Confirme sua senha', tipo: 'password', obrigatorio: true, auto: 'current-password' }] })}
    ${org.asaas_chave ? botaoPost(c, '/configuracoes/gateway/remover', 'Remover integração', 'perigo', 'Remover a chave do Asaas deste portal?') : ''}`);
}

async function salvar(c: Ctx) {
  const org = c.app.org!;
  c.app.limitador.consumir(`gateway:${c.user!.id}`, 5, 15 * 60_000);
  const chave = campo(c, 'chave');
  exigir(chave.length >= 20 && chave.length <= 300 && !/\s/.test(chave), 'Essa não parece ser uma chave de API válida.');
  const ambiente = umDe(campo(c, 'ambiente'), ['sandbox', 'producao']);
  exigir(ambiente === 'sandbox' || c.app.config.asaasPermiteProducao, 'Cobrança real ainda não foi liberada no servidor.');
  const [u] = await sistema(c, (q) => q('select senha_hash from usuarios where id = $1', [c.user!.id]));
  exigir(await conferirSenha(c.form!.get('senha')?.toString() ?? '', u!.senha_hash), 'Senha incorreta.');
  const webhook = token(32);
  await c.app.raiz.esquema('plataforma').run('system', (q) =>
    q('update organizacoes set asaas_chave = $2, asaas_ambiente = $3, asaas_webhook_hash = $4 where id = $1',
      [org.id, cifrar(Buffer.from(chave), c.app.config.appKey, `asaas:${org.id}`).toString('base64'), ambiente, sha256(webhook)]));
  await sistema(c, async (q) => {
    await auditar(q, c, 'gateway.configurar', 'configuracoes', null, { ambiente });
    await alertar(c.app, q, 'integracao', `${c.user!.nome} alterou a conta de pagamentos (Asaas) da escola.`);
  });
  return pagina(c, 'Gateway conectado', cartao('Cadastre o aviso de pagamento no Asaas', html`
    <p>Em <b>Integrações → Webhooks</b>, use os dados abaixo. O token aparece <b>só agora</b>.</p>
    <p><b>URL</b><br><code class="texto-longo">${enderecoWebhook(c)}</code></p>
    <p><b>Token de autenticação</b><br><code class="chave">${webhook}</code></p>
    <p class="acoes"><button type="button" class="btn sec" data-copiar="${webhook}">Copiar token</button><a class="btn" href="/configuracoes">Concluir</a></p>`));
}

export const rotasGateway: Rota[] = [
  rota('POST', '/configuracoes/gateway', 'configuracoes', salvar),
  rota('POST', '/configuracoes/gateway/remover', 'configuracoes', async (c) => {
    await c.app.raiz.esquema('plataforma').run('system', (q) => q('update organizacoes set asaas_chave = null, asaas_webhook_hash = null where id = $1', [c.app.org!.id]));
    await sistema(c, (q) => auditar(q, c, 'gateway.remover', 'configuracoes', null));
    return ok('/configuracoes', 'removido');
  }),
];
