import { resolve } from 'node:path';

export type Config = {
  producao: boolean;
  porta: number;
  appUrl: URL;
  databaseUrl: string | null;
  dataDir: string;
  appKey: Buffer;
  fileKey: Buffer;
  backupKey: Buffer | null;
  trustProxy: boolean;
  /** Preenchido por escola, a partir da chave cifrada dela. Nunca vem do código. */
  asaas: { apiKey: string; baseUrl: string; webhookHash: string } | null;
  asaasPermiteProducao: boolean;
  plataformaIps: string[];
  clamav: { host: string; porta: number } | null;
  /** Cópia do backup para fora do servidor. */
  backupCopiaPasta: string | null;
  backupCopiaUrl: string | null;
  /** Leitura de texto de documentos escaneados, feita no próprio servidor. */
  ocr: boolean;
};

function chave(env: NodeJS.ProcessEnv, nome: string, obrigatoria: boolean): Buffer | null {
  const v = env[nome]?.trim();
  if (!v) {
    if (obrigatoria) throw new Error(`Falta ${nome} no .env. Rode: npm run setup`);
    return null;
  }
  const b = Buffer.from(v, 'base64');
  if (b.length !== 32) throw new Error(`${nome} precisa ter 32 bytes em base64.`);
  return b;
}

function urlSegura(v: string | undefined) {
  if (!v) return null;
  if (!/^https:\/\//.test(v)) throw new Error('BACKUP_COPIA_URL precisa ser https://');
  return v;
}

/** Lê e valida o ambiente. Em produção recusa subir com configuração insegura. */
export function carregarConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const producao = env.NODE_ENV === 'production';
  const appUrl = new URL(env.APP_URL || 'http://localhost:3000');
  if (producao && appUrl.protocol !== 'https:') throw new Error('Em produção, APP_URL precisa ser https://');
  return {
    producao,
    porta: Number(env.PORT || 3000),
    appUrl,
    databaseUrl: env.DATABASE_URL?.trim() || null,
    dataDir: resolve(env.DATA_DIR || './data'),
    appKey: chave(env, 'APP_KEY', true)!,
    fileKey: chave(env, 'FILE_KEY', true)!,
    backupKey: chave(env, 'BACKUP_KEY', producao),
    trustProxy: env.TRUST_PROXY === '1',
    asaas: null,
    asaasPermiteProducao: env.ASAAS_PERMITIR_PRODUCAO === 'sim',
    plataformaIps: (env.PLATAFORMA_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    clamav: env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, porta: Number(env.CLAMAV_PORT || 3310) } : null,
    backupCopiaPasta: env.BACKUP_COPIA_PASTA?.trim() || null,
    backupCopiaUrl: urlSegura(env.BACKUP_COPIA_URL?.trim()),
    ocr: env.OCR === 'sim',
  };
}
