/** Ícones de traço, desenhados aqui mesmo: nada é carregado de fora. */
import { Html } from '../core/html.ts';

const P = {
  inicio: 'M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10',
  alunos: 'M2 9l10-5 10 5-10 5zM6 11.5V16c0 1.5 2.7 3 6 3s6-1.500 6-3v-4.500M22 9v6',
  matricula: 'M14 3H6v18h12V7zM14 3v4h4M12 11v6M9 14h6',
  familia: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.500 20c0-3.600 2.900-6 6.500-6s6.500 2.400 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M17.500 14.500c2.400.6 4 2.700 4 5.500',
  pasta: 'M3 6h6l2 2.500h10V19H3z',
  contrato: 'M14 3H6v18h12V7zM14 3v4h4M9 12h6M9 16h4',
  balao: 'M4 5h16v11H9l-5 4z',
  dinheiro: 'M3 6h18v12H3zM12 14.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM6 9v6M18 9v6',
  predio: 'M4 21V4h10v17M14 9h6v12M2 21h20M7 8h4M7 12h4M7 16h4M17 13v0M17 17v0',
  maleta: 'M3 8h18v12H3zM9 8V5h6v3M3 13h18',
  grafico: 'M4 4v16h16M8 16v-5M12.500 16V8M17 16v-3',
  caderno: 'M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM4 17h15M9 7h6',
  turma: 'M4 5h16v10H4zM8 20h8M12 15v5',
  livro: 'M12 6c-2-1.500-5-2-9-1v14c4-1 7-.5 9 1 2-1.500 5-2 9-1V5c-4-1-7-.5-9 1zM12 6v14',
  megafone: 'M3 10v4h4l9 5V5l-9 5zM19 9a4 4 0 0 1 0 6',
  importar: 'M12 3v11M8 10l4 4 4-4M4 17v4h16v-4',
  usuario: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.600-6.500 8-6.500s8 2.500 8 6.500',
  escudo: 'M12 3l8 3v6c0 4.500-3.200 7.800-8 9-4.800-1.200-8-4.500-8-9V6zM8.500 12l2.500 2.500 4.500-5',
  relogio: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.500 2',
  ajustes: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4',
  lupa: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.500 4.500',
  menu: 'M4 7h16M4 12h16M4 17h16',
  sol: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500 19 19M5 19l1.500-1.500M17.500 6.500 19 5',
  sair: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  mais: 'M12 5v14M5 12h14',
  alerta: 'M12 4 2.500 20h19zM12 10v4M12 17.200v.1',
  check: 'M4 12.500 9.500 18 20 6.500',
  cadeado: 'M6 11h12v10H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3',
  vazio: 'M4 13l3-8h10l3 8v6H4zM4 13h5l1 3h4l1-3h5',
} as const;
export type Icone = keyof typeof P;

export const icone = (nome: Icone, classe = 'ico') =>
  new Html(`<svg class="${classe}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[nome]}"/></svg>`);
