const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const moeda = (centavos: number | null | undefined) => BRL.format((centavos ?? 0) / 100);
export const dataBR = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');
export const dataHora = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '—';
export const competenciaBR = (c: string) => c.split('-').reverse().join('/');
export const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
export const somarDias = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const diasEntre = (de: string, ate: string) => Math.round((Date.parse(ate) - Date.parse(de)) / 86_400_000);
/** 'YYYY-MM' deslocado em n meses. */
export const somarMeses = (comp: string, n: number) => {
  const [a, m] = comp.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
/** Minimização: listas mostram o CPF mascarado. */
export const cpfMascarado = (cpf: string | null | undefined) =>
  cpf && cpf.length === 11 ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : '—';
export const nomeStatus = (s: string) =>
  ({ pre: 'Pré-matrícula', em_andamento: 'Em andamento', em_analise: 'Em análise', concluido: 'Concluído', concluida: 'Concluída' })[s] ??
  s.charAt(0).toUpperCase() + s.slice(1);

export type Encargos = { atraso: number; multa: number; juros: number; total: number };
/** Multa única + juros simples pro rata die (base 30), sobre o valor em aberto. */
export function encargos(valor: number, vencimento: string, ref: string, multaBp: number, jurosMesBp: number): Encargos {
  const atraso = Math.max(0, diasEntre(vencimento, ref));
  const multa = atraso ? Math.round((valor * multaBp) / 10_000) : 0;
  const juros = atraso ? Math.round((valor * jurosMesBp * atraso) / (10_000 * 30)) : 0;
  return { atraso, multa, juros, total: valor + multa + juros };
}
