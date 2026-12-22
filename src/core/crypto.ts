import { argon2, createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { senhaComum } from './senhas-comuns.ts';

export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

export function iguais(a: string, b: string) {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
}

// ---------- senhas: Argon2id (parâmetros mínimos recomendados pela OWASP) ----------
const P = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

function derivar(senha: string, nonce: Buffer, p = P): Promise<Buffer> {
  return new Promise((res, rej) =>
    argon2('argon2id', { message: Buffer.from(senha, 'utf8'), nonce, ...p }, (e, k) => (e ? rej(e) : res(k))),
  );
}

export async function hashSenha(senha: string) {
  const nonce = randomBytes(16);
  const k = await derivar(senha, nonce);
  return `argon2id$${P.memory}$${P.passes}$${nonce.toString('base64')}$${k.toString('base64')}`;
}

export async function conferirSenha(senha: string, guardado: string | null | undefined) {
  const [alg, m, t, n, h] = (guardado ?? '').split('$');
  if (alg !== 'argon2id' || !h) {
    // gasta o mesmo tempo para não revelar se a conta existe
    await derivar(senha, randomBytes(16));
    return false;
  }
  const k = await derivar(senha, Buffer.from(n!, 'base64'), { ...P, memory: Number(m), passes: Number(t) });
  return timingSafeEqual(k, Buffer.from(h, 'base64'));
}

export function problemaSenha(senha: string, identificadores: string[] = []): string | null {
  if (senha.length < 10) return 'A senha precisa ter pelo menos 10 caracteres.';
  if (senha.length > 200) return 'Senha longa demais.';
  if (!/[a-zA-Z]/.test(senha) || !/[0-9]/.test(senha)) return 'Use letras e números na senha.';
  if (/^(.)\1+$/.test(senha) || /12345678|password|senha123|qwerty/i.test(senha)) return 'Essa senha é fácil de adivinhar.';
  if (senhaComum(senha)) return 'Essa senha é muito comum. Use uma frase ou palavras que não tenham relação entre si.';
  const s = senha.toLowerCase();
  if (identificadores.some((i) => i && i.length >= 4 && s.includes(i.toLowerCase())))
    return 'Não use seu nome, e-mail ou CPF dentro da senha.';
  return null;
}

// ---------- criptografia em repouso: AES-256-GCM ----------
export function cifrar(dados: Buffer, chave: Buffer, contexto: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', chave, iv);
  c.setAAD(Buffer.from(contexto));
  const corpo = Buffer.concat([c.update(dados), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), corpo]);
}

export function decifrar(blob: Buffer, chave: Buffer, contexto: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', chave, blob.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(contexto));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}
