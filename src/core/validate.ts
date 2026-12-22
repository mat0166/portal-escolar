import { Erro } from './http.ts';

export const soDigitos = (s: string) => s.replace(/\D/g, '');

function digito(base: string, pesos: number[]) {
  const soma = pesos.reduce((s, p, i) => s + p * Number(base[i]), 0);
  const r = soma % 11;
  return r < 2 ? 0 : 11 - r;
}

export function cpfValido(cpf: string) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1+$/.test(cpf)) return false;
  return digito(cpf, [10, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(cpf[9]) && digito(cpf, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(cpf[10]);
}

export function cnpjValido(c: string) {
  if (!/^\d{14}$/.test(c) || /^(\d)\1+$/.test(c)) return false;
  const p = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  return digito(c, p) === Number(c[12]) && digito(c, [6, ...p]) === Number(c[13]);
}

export function dataValida(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T12:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s > '1900-01-01' && s < '2200-01-01';
}

/** "1.234,56", "1234.56" ou "1234" -> centavos */
export function paraCentavos(s: string): number | null {
  let t = s.replace(/[R$\s]/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function exigir<T>(cond: T, mensagem: string): asserts cond {
  if (!cond) throw new Erro(400, mensagem);
}
export function uuid(s: string, nome = 'registro'): string {
  exigir(UUID.test(s), `Selecione um ${nome} válido.`);
  return s;
}
export function data(s: string, nome = 'data'): string {
  exigir(dataValida(s), `Informe uma ${nome} válida.`);
  return s;
}
export function centavos(s: string, nome = 'valor'): number {
  const v = paraCentavos(s);
  exigir(v !== null && v > 0, `Informe um ${nome} válido.`);
  return v;
}
export function obrigatorio(s: string, nome: string, max = 200): string {
  exigir(s.length > 0, `Preencha: ${nome}.`);
  exigir(s.length <= max, `${nome}: texto longo demais.`);
  return s;
}
export function umDe<T extends string>(s: string, opcoes: readonly T[], nome = 'opção'): T {
  exigir((opcoes as readonly string[]).includes(s), `Escolha uma ${nome} válida.`);
  return s as T;
}
