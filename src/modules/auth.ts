import { auditar } from '../core/audit.ts';
import { conferirSenha, hashSenha, problemaSenha, sha256, token } from '../core/crypto.ts';
import type { Query, Row } from '../core/db.ts';
import { html } from '../core/html.ts';
import { campo, Erro, ok, redirecionar, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { equipeSensivel, inicio } from '../core/permissions.ts';
import { linkAtivacao } from '../core/orgs.ts';
import { apagarSessao, criarSessao, lerCookieApp, montarCookie } from '../core/session.ts';
import { alertar } from '../core/alertas.ts';
import { exigir, soDigitos } from '../core/validate.ts';
import { cartao, csrf, formulario } from '../ui/components.ts';
import { pagina, telaAcesso } from '../ui/layout.ts';

const FALHA = 'Dados de acesso incorretos, ou conta bloqueada por alguns minutos.';

/** Link de ativação/redefinição de senha, válido por 72h e de uso único. */
export async function criarConvite(q: Query, c: Ctx, usuarioId: string): Promise<string> {
  const t = token();
  await q('delete from convites where usuario_id = $1', [usuarioId]);
  await q('delete from sessoes where usuario_id = $1', [usuarioId]);
  await q("insert into convites (token_hash, usuario_id, expira_em) values ($1, $2, now() + interval '72 hours')", [sha256(t), usuarioId]);
  return linkAtivacao(c.app.config, c.app.org?.slug ?? null, t, c.app.org?.dominio);
}

export const paginaLink = (c: Ctx, nome: string, url: string, voltar: string) =>
  pagina(c, 'Link de acesso criado', cartao(`Envie para ${nome}`, html`
    <p>Este link aparece <b>só agora</b>, vale por 72 horas e funciona uma única vez. Envie apenas para a própria pessoa.</p>
    <p class="texto-longo"><code>${url}</code></p>
    <p class="acoes"><button type="button" class="btn" data-copiar="${url}">Copiar link</button><a href="${voltar}">Voltar</a></p>`));

/** Primeiro passo quando o navegador ainda não sabe qual é a escola. */
export const escolherEscola = (c: Ctx, erro = '') => telaAcesso(c, 'Qual é a sua escola?', 'Digite o código que a secretaria enviou, ou use o link da sua escola.', html`
  ${erro ? html`<p class="aviso critico" role="alert">${erro}</p>` : ''}
  <form method="get" action="/entrar" class="grade">
    <label class="campo largo"><span>Código da escola</span><input name="e" required maxlength="32" pattern="[a-z0-9-]{2,32}" autocapitalize="none" autocomplete="organization" placeholder="ex.: colegio-exemplo"></label>
    <div class="largo"><button class="btn bloco">Continuar</button></div>
  </form>`, erro ? 404 : 200);

function formLogin(c: Ctx, erro = '') {
  const org = c.app.org;
  const res = telaAcesso(c, org ? org.nome : 'Painel da plataforma', 'Entre com sua conta para continuar.', html`
    ${erro ? html`<p class="aviso critico" role="alert">${erro}</p>` : ''}
    <form method="post" action="${c.base}/entrar${org ? `?e=${org.slug}` : ''}" class="grade" data-nativo>
      <label class="campo largo"><span>${org ? 'E-mail ou CPF' : 'E-mail'}</span><input name="identificador" required maxlength="120" autocomplete="username" autocapitalize="none"></label>
      <label class="campo largo"><span>Senha</span><input type="password" name="senha" required maxlength="200" autocomplete="current-password" data-ver></label>
      <div class="largo"><button class="btn bloco" data-carregando="Entrando…">Entrar</button></div>
    </form>
    ${org ? html`<p class="dica">Primeiro acesso ou esqueceu a senha? Peça um link à secretaria.<br><a href="/entrar?trocar=1">Não é a sua escola? Trocar</a></p>` : ''}`,
    erro ? 401 : 200);
  if (org) res.headers.append('set-cookie', montarCookie(c.app.config, 'escola', org.slug, 31_536_000));
  return res;
}

async function entrar(c: Ctx) {
  const ident = campo(c, 'identificador').toLowerCase();
  const senha = c.form!.get('senha')?.toString() ?? '';
  c.app.limitador.consumir(`login:ip:${c.ip}`, 20, 5 * 60_000);
  c.app.limitador.consumir(`login:id:${c.app.org?.slug ?? '*'}:${ident}`, 10, 15 * 60_000);

  const porEmail = ident.includes('@');
  const [u] = await sistema(c, (q) =>
    q(`select * from usuarios where ${porEmail ? 'lower(email) = $1' : 'cpf = $1'}`, [porEmail ? ident : soDigitos(ident)]));
  const bloqueado = u?.bloqueado_ate && new Date(u.bloqueado_ate) > new Date();
  const confere = await conferirSenha(senha, u?.ativo && !bloqueado ? u.senha_hash : null);

  if (!confere) {
    await sistema(c, async (q) => {
      if (u && !bloqueado) {
        const [n] = await q(`update usuarios set falhas = falhas + 1,
                   bloqueado_ate = case when falhas + 1 >= 5 then now() + interval '15 minutes' else bloqueado_ate end
                 where id = $1 returning falhas`, [u.id]);
        if (n!.falhas === 5) await alertar(c.app, q, 'conta_bloqueada', `A conta de ${u.nome} foi bloqueada por 15 minutos após 5 senhas erradas (IP ${c.ip}).`, u.id);
      }
      await auditar(q, c, 'login.falha', 'usuarios', u?.id);
    });
    return formLogin(c, FALHA);
  }

  // cookie que identifica o aparelho, para avisar a equipe quando a conta é usada em um novo
  const anterior = lerCookieApp(c.app.config, c.req, 'disp');
  const aparelho = /^[\w-]{20,80}$/.test(anterior) ? anterior : token();
  const cookie = await sistema(c, async (q) => {
    await q('update usuarios set falhas = 0, bloqueado_ate = null, ultimo_login = now() where id = $1', [u!.id]);
    await auditar(q, c, 'login.senha', 'usuarios', u!.id, {}, u!.id);
    if (equipeSensivel(u!.papel)) {
      const hash = sha256(aparelho);
      const conhecido = await q('update dispositivos set visto_em = now() where usuario_id = $1 and token_hash = $2 returning 1', [u!.id, hash]);
      if (!conhecido.length) {
        const [outros] = await q('select count(*) as n from dispositivos where usuario_id = $1', [u!.id]);
        await q('insert into dispositivos (usuario_id, token_hash) values ($1,$2)', [u!.id, hash]);
        if (outros!.n) await alertar(c.app, q, 'novo_aparelho', `${u!.nome} entrou de um aparelho ainda não conhecido (IP ${c.ip}).`, u!.id);
      }
    }
    return criarSessao(q, c.app, u!.id, c.ip);
  });
  return redirecionar(inicio(u!.papel), [cookie, montarCookie(c.app.config, 'disp', aparelho, 31_536_000)]);
}

async function convite(c: Ctx): Promise<Row> {
  const [r] = await sistema(c, (q) =>
    q(`select u.id, u.nome, u.email, u.cpf from convites v join usuarios u on u.id = v.usuario_id
        where v.token_hash = $1 and v.usado_em is null and v.expira_em > now() and u.ativo`, [sha256(c.params.token!)]));
  if (!r) throw new Erro(410, 'Este link expirou ou já foi usado. Peça um novo à secretaria.');
  return r;
}

const formAtivar = (c: Ctx, u: Row, erro = '') => telaAcesso(c, `Olá, ${String(u.nome).split(' ')[0]}`, 'Crie uma senha com pelo menos 10 caracteres, com letras e números.', html`
  ${erro ? html`<p class="aviso critico" role="alert">${erro}</p>` : ''}
  <form method="post" action="${c.base}/ativar/${c.params.token}${c.app.org ? `?e=${c.app.org.slug}` : ''}" class="grade" data-nativo>
    <label class="campo largo"><span>Nova senha</span><input type="password" name="senha" required minlength="10" maxlength="200" autocomplete="new-password" data-ver></label>
    <label class="campo largo"><span>Repita a senha</span><input type="password" name="senha2" required maxlength="200" autocomplete="new-password" data-ver></label>
    ${c.app.org ? html`<label class="marcar largo"><input type="checkbox" name="ciente" value="1" required> <span>Li a <a href="/privacidade" target="_blank">Política de Privacidade</a> e os <a href="/termos" target="_blank">Termos de Uso</a>.</span></label>`
      : html`<input type="hidden" name="ciente" value="1">`}
    <div class="largo"><button class="btn bloco">Definir senha</button></div>
  </form>`, erro ? 400 : 200);

async function ativar(c: Ctx) {
  c.app.limitador.consumir(`ativar:${c.ip}`, 20, 10 * 60_000);
  const u = await convite(c);
  const senha = c.form!.get('senha')?.toString() ?? '';
  const erro = senha !== c.form!.get('senha2')?.toString() ? 'As senhas não são iguais.'
    : !campo(c, 'ciente') ? 'Confirme a leitura da política.'
    : problemaSenha(senha, [u.email?.split('@')[0], u.cpf, u.nome.split(' ')[0]]);
  if (erro) return formAtivar(c, u, erro);
  const hash = await hashSenha(senha);
  await sistema(c, async (q) => {
    const usado = await q('update convites set usado_em = now() where token_hash = $1 and usado_em is null returning 1', [sha256(c.params.token!)]);
    exigir(usado.length, 'Este link já foi usado.');
    await q('update usuarios set senha_hash = $2, falhas = 0, bloqueado_ate = null where id = $1', [u.id, hash]);
    await q('delete from sessoes where usuario_id = $1', [u.id]);
    await q(`insert into consentimentos (usuario_id, finalidade, concedido, versao, ip)
             select $1, 'politica', true, versao_politica, $2 from configuracoes`, [u.id, c.ip]);
    await auditar(q, c, 'conta.senha_definida', 'usuarios', u.id, {}, u.id);
  });
  return redirecionar(`${c.base}/entrar?${c.app.org ? `e=${c.app.org.slug}&` : ''}m=senha`, [apagarSessao(c.app)]);
}

async function paginaConta(c: Ctx, erro = '') {
  const u = c.user!;
  return pagina(c, 'Minha conta', html`
    ${erro ? html`<p class="aviso critico" role="alert">${erro}</p>` : ''}
    ${cartao('Trocar senha', formulario(c, {
      acao: `${c.base}/conta/senha`, botao: 'Trocar senha',
      campos: [
        { nome: 'atual', rotulo: 'Senha atual', tipo: 'password', obrigatorio: true, auto: 'current-password' },
        { nome: 'nova', rotulo: 'Nova senha', tipo: 'password', obrigatorio: true, auto: 'new-password' },
      ],
    }))}
    ${cartao('Segurança', html`<p>Esqueceu a sessão aberta em outro computador ou celular? Encerre por aqui.</p>
      <form method="post" action="${c.base}/conta/encerrar-sessoes">${csrf(c)}<button class="btn sec">Sair dos outros aparelhos</button></form>`)}
    ${c.app.org ? cartao('Privacidade', html`<p><a href="/conta/privacidade">Meus dados, consentimentos e pedidos (LGPD)</a></p>`) : ''}`, erro ? 400 : 200);
}

async function trocarSenha(c: Ctx) {
  const u = c.user!;
  c.app.limitador.consumir(`senha:${u.id}`, 5, 15 * 60_000);
  const nova = c.form!.get('nova')?.toString() ?? '';
  const [r] = await sistema(c, (q) => q('select senha_hash, email, cpf from usuarios where id = $1', [u.id]));
  if (!(await conferirSenha(c.form!.get('atual')?.toString() ?? '', r!.senha_hash))) return paginaConta(c, 'A senha atual não confere.');
  const erro = problemaSenha(nova, [r!.email?.split('@')[0], r!.cpf, u.nome.split(' ')[0]!]);
  if (erro) return paginaConta(c, erro);
  const hash = await hashSenha(nova);
  await sistema(c, async (q) => {
    await q('update usuarios set senha_hash = $2 where id = $1', [u.id, hash]);
    await q('delete from sessoes where usuario_id = $1 and token_hash <> $2', [u.id, c.sessao!.tokenHash]);
    await auditar(q, c, 'conta.senha_trocada', 'usuarios', u.id);
  });
  return ok(`${c.base}/conta`);
}

export const rotasAuth: Rota[] = [
  rota('GET', '/entrar', 'publico', async (c) => (c.user ? redirecionar(inicio(c.user.papel)) : formLogin(c))),
  rota('POST', '/entrar', 'publico', entrar, { semCsrf: true }),
  rota('POST', '/sair', 'sessao', async (c) => {
    await sistema(c, async (q) => {
      await q('delete from sessoes where token_hash = $1', [c.sessao!.tokenHash]);
      await auditar(q, c, 'logout', 'usuarios', c.user!.id);
    });
    return redirecionar(`${c.base}/entrar?m=sair`, [apagarSessao(c.app)]);
  }),
  rota('GET', '/ativar/:token', 'publico', async (c) => formAtivar(c, await convite(c))),
  rota('POST', '/ativar/:token', 'publico', ativar, { semCsrf: true }),
  rota('GET', '/conta', 'sessao', (c) => paginaConta(c)),
  rota('POST', '/conta/senha', 'sessao', trocarSenha),
  rota('POST', '/conta/encerrar-sessoes', 'sessao', async (c) => {
    await sistema(c, (q) => q('delete from sessoes where usuario_id = $1 and token_hash <> $2', [c.user!.id, c.sessao!.tokenHash]));
    return ok(`${c.base}/conta`);
  }),
];
