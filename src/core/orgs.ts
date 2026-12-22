/** Escolas clientes. Cada uma tem seu esquema no banco, sua pasta de arquivos e suas chaves derivadas. */
import { hkdfSync } from 'node:crypto';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import { auditar } from './audit.ts';
import { decifrar, sha256, token } from './crypto.ts';
import { migrar, type Query, type Row } from './db.ts';
import type { App } from './http.ts';
import { exigir } from './validate.ts';

export type Org = {
  id: string; slug: string; nome: string; status: 'ativa' | 'suspensa' | 'encerrada';
  asaas_chave: string | null; asaas_ambiente: 'sandbox' | 'producao'; asaas_webhook_hash: string | null;
  cor_principal: string | null; cor_secundaria: string | null; versao: number; tem_logo: boolean; dominio: string | null;
  modulos: string[]; bloqueio: 'nenhum' | 'aviso' | 'consulta' | 'suspensa'; suporte_ate: string | Date | null;
};
/** Conta temporária do suporte da plataforma dentro de uma escola, só com autorização dela. */
export const EMAIL_SUPORTE = 'suporte@plataforma.invalid';
const SQL_ORG = 'select o.*, exists(select 1 from logos l where l.organizacao_id = o.id) as tem_logo from organizacoes o';

export const SLUG = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
export const esquemaDe = (slug: string) => `org_${slug.replaceAll('-', '_')}`;
/** Uma chave por escola e por finalidade, todas derivadas das chaves do .env. */
export const derivar = (chave: Buffer, contexto: string) => Buffer.from(hkdfSync('sha256', chave, 'portal-escolar', contexto, 32));

const plataforma = <T>(app: App, fn: (q: Query) => Promise<T>) => app.raiz.esquema('plataforma').run('system', fn);

export async function buscarOrg(app: App, slug: string): Promise<Org | null> {
  if (!SLUG.test(slug)) return null;
  const [o] = await plataforma(app, (q) => q<Org>(`${SQL_ORG} where o.slug = $1`, [slug]));
  return o ?? null;
}
export async function buscarOrgPorDominio(app: App, dominio: string): Promise<Org | null> {
  if (!/^[a-z0-9.-]{4,120}$/.test(dominio)) return null;
  const [o] = await plataforma(app, (q) => q<Org>(`${SQL_ORG} where o.dominio = $1`, [dominio]));
  return o ?? null;
}
export const listarOrgs = (app: App) => plataforma(app, (q) => q<Org & Row>(`${SQL_ORG} order by o.nome`));

export function contextoOrg(base: App, org: Org): App {
  const config: Config = {
    ...base.config,
    dataDir: join(base.config.dataDir, 'orgs', org.slug),
    appKey: derivar(base.config.appKey, `app:${org.id}`),
    fileKey: derivar(base.config.fileKey, `arquivos:${org.id}`),
    asaas: null,
  };
  if (org.asaas_chave) {
    const producao = org.asaas_ambiente === 'producao';
    // dupla trava para cobrança real: a escola escolhe "produção" E o servidor autoriza
    if (!producao || base.config.asaasPermiteProducao)
      config.asaas = {
        apiKey: decifrar(Buffer.from(org.asaas_chave, 'base64'), config.appKey, `asaas:${org.id}`).toString(),
        baseUrl: producao ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3',
        webhookHash: org.asaas_webhook_hash ?? '',
      };
  }
  return { ...base, org, cookie: 'sid', db: base.raiz.esquema(esquemaDe(org.slug)), config };
}

export const contextoPlataforma = (base: App): App => ({ ...base, org: null, cookie: 'psid', db: base.raiz.esquema('plataforma') });

export type NovaOrg = {
  nome: string; slug: string; adminNome: string; adminEmail: string;
  limiteAlunos?: number; limiteMb?: number;
};

/** Cria a escola, o banco dela e o primeiro administrador. Devolve o link de ativação dele. */
export async function criarOrganizacao(base: App, n: NovaOrg) {
  const email = n.adminEmail.trim().toLowerCase();
  exigir(SLUG.test(n.slug), 'O código da escola aceita letras minúsculas, números e hífen (2 a 32 caracteres).');
  exigir(n.nome.trim() && n.adminNome.trim(), 'Informe o nome da escola e do administrador.');
  exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'E-mail inválido.');
  const [org] = await plataforma(base, (q) => q<Org>('insert into organizacoes (slug, nome, contato_nome, contato_email) values ($1,$2,$3,$4) returning *', [n.slug, n.nome.trim(), n.adminNome.trim(), email]));
  const esquema = esquemaDe(n.slug);
  const t = token();
  try {
    await migrar(base.raiz, esquema, 'org');
    await base.raiz.esquema(esquema).run('system', async (q) => {
      await q('update configuracoes set nome_instituicao = $1, limite_alunos = $2, limite_armazenamento_mb = $3', [n.nome.trim(), n.limiteAlunos ?? 500, n.limiteMb ?? 2048]);
      const [u] = await q("insert into usuarios (nome, email, papel) values ($1, $2, 'admin') returning id", [n.adminNome.trim(), email]);
      await q("insert into convites (token_hash, usuario_id, expira_em) values ($1, $2, now() + interval '72 hours')", [sha256(t), u!.id]);
      await auditar(q, null, 'escola.criada', 'usuarios', u!.id);
    });
  } catch (e) {
    await plataforma(base, (q) => q('delete from organizacoes where id = $1', [org!.id]));
    await base.raiz.script(`drop schema if exists ${esquema} cascade`);
    throw e;
  }
  return { org: (await buscarOrg(base, n.slug))!, link: linkAtivacao(base.config, n.slug, t) };
}

export const linkAtivacao = (cfg: Config, slug: string | null, t: string, dominio?: string | null) =>
  new URL(slug ? `/ativar/${t}?e=${slug}` : `/plataforma/ativar/${t}`, enderecoDe(cfg, dominio)).href;
/** O endereço próprio da escola, quando existe; senão o da plataforma. */
export const enderecoDe = (cfg: Config, dominio?: string | null) => (dominio ? new URL(`${cfg.appUrl.protocol}//${dominio}`) : cfg.appUrl);
