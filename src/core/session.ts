import type { Config } from '../config.ts';
import { sha256, token } from './crypto.ts';
import type { Query } from './db.ts';
import { lerCookie, type App, type Sessao, type Usuario } from './http.ts';
import { equipeSensivel } from './permissions.ts';

const MAX_HORAS = 10;

export function montarCookie(cfg: Config, nome: string, valor: string, maxAge: number) {
  const seguro = cfg.appUrl.protocol === 'https:';
  return `${seguro ? '__Host-' : ''}${nome}=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${seguro ? '; Secure' : ''}`;
}
export const lerCookieApp = (cfg: Config, req: Request, nome: string) => lerCookie(req, (cfg.appUrl.protocol === 'https:' ? '__Host-' : '') + nome);
export const apagarSessao = (app: App) => montarCookie(app.config, app.cookie, '', 0);

export async function criarSessao(q: Query, app: App, usuarioId: string, ip: string) {
  const t = token();
  await q('insert into sessoes (token_hash, usuario_id, csrf, ip) values ($1,$2,$3,$4)', [sha256(t), usuarioId, token(), ip]);
  // o código da escola vai no cookie só para saber onde procurar a sessão; o segredo é o token
  return montarCookie(app.config, app.cookie, app.org ? `${app.org.slug}.${t}` : t, MAX_HORAS * 3600);
}

export async function carregarSessao(app: App, req: Request): Promise<{ user: Usuario; sessao: Sessao } | null> {
  let valor = lerCookieApp(app.config, req, app.cookie);
  if (app.org) {
    const [slug, resto] = valor.split('.');
    valor = slug === app.org.slug ? (resto ?? '') : '';
  }
  if (!valor) return null;
  const tokenHash = sha256(valor);
  return app.db.run('system', async (q) => {
    const [r] = await q(
      `select s.csrf, s.criada_em, s.usada_em, u.id, u.nome, u.papel, u.email, u.empresa_id
         from sessoes s join usuarios u on u.id = s.usuario_id where s.token_hash = $1 and u.ativo`,
      [tokenHash],
    );
    if (!r) return null;
    const agora = Date.now();
    const ociosoMin = equipeSensivel(r.papel) ? 30 : 60;
    if (agora - +new Date(r.usada_em) > ociosoMin * 60_000 || agora - +new Date(r.criada_em) > MAX_HORAS * 3_600_000) {
      await q('delete from sessoes where token_hash = $1', [tokenHash]);
      return null;
    }
    await q('update sessoes set usada_em = now() where token_hash = $1', [tokenHash]);
    return {
      user: { id: r.id, nome: r.nome, papel: r.papel, email: r.email, empresaId: r.empresa_id },
      sessao: { tokenHash, csrf: r.csrf },
    };
  });
}
