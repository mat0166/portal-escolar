/** Identidade visual de cada escola: folha de estilo e ícone gerados a partir de duas cores. */
import { crc32, deflateSync } from 'node:zlib';

export const COR = /^#[0-9a-f]{6}$/;
export const COR_PADRAO = '#3457e0';
export const COR2_PADRAO = '#6d47e8';

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');
const mistura = (a: string, b: string, t: number) => hex(rgb(a).map((x, i) => x + (rgb(b)[i]! - x) * t));
const luz = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contraste = (a: string, b: string) => (Math.max(luz(a), luz(b)) + 0.05) / (Math.min(luz(a), luz(b)) + 0.05);

/** Ajusta a cor escolhida até dar para ler (contraste mínimo 4,5:1). A escola escolhe qualquer cor sem quebrar a tela. */
export function legivel(cor: string, fundo: string) {
  const alvo = luz(fundo) > 0.5 ? '#000000' : '#ffffff';
  let c = cor;
  for (let i = 0; i < 25 && contraste(c, fundo) < 4.5; i++) c = mistura(c, alvo, 0.1);
  return c;
}

export function cssTema(principal: string, secundaria: string) {
  const claro = `--marca:${legivel(principal, '#ffffff')};--marca2:${legivel(secundaria, '#ffffff')};--marca-texto:#ffffff;--foco:${principal}47;--lat:${mistura(principal, '#000000', 0.72)};--lat2:${mistura(principal, '#000000', 0.55)}`;
  const escuro = `--marca:${legivel(principal, '#151a2e')};--marca2:${legivel(secundaria, '#151a2e')};--marca-texto:#0b1028;--foco:${principal}59;--lat:${mistura(principal, '#000000', 0.86)};--lat2:${mistura(principal, '#000000', 0.72)}`;
  // cores de destaque sobre o menu escuro e a tela de login: sempre legíveis com texto branco
  const destaque = `--d1:${legivel(principal, '#ffffff')};--d2:${legivel(secundaria, '#ffffff')}`;
  return `:root{${destaque}}\n:root{${claro}}\n@media (prefers-color-scheme:dark){:root:not([data-tema=claro]){${escuro}}}\n:root[data-tema=escuro]{${escuro}}\n`;
}

function bloco(tipo: string, dados: Buffer) {
  const corpo = Buffer.concat([Buffer.from(tipo), dados]);
  const out = Buffer.alloc(corpo.length + 8);
  out.writeUInt32BE(dados.length, 0);
  corpo.copy(out, 4);
  out.writeUInt32BE(crc32(corpo), corpo.length + 4);
  return out;
}

/** Ícone para instalar no celular: capelo branco sobre a cor da escola. */
export function iconePng(lado: number, cor: string): Buffer {
  const fundo = rgb(legivel(cor, '#ffffff'));
  const linhas = Buffer.alloc(lado * (lado * 3 + 1));
  for (let y = 0; y < lado; y++) {
    for (let x = 0; x < lado; x++) {
      const u = x / lado - 0.5, v = y / lado - 0.5;
      const topo = Math.abs(u) / 0.3 + Math.abs(v + 0.08) / 0.15 <= 1;
      const base = Math.abs(u) <= 0.17 && v >= 0 && v <= 0.17 - u * u;
      const cordao = u >= 0.23 && u <= 0.26 && v >= -0.08 && v <= 0.17;
      linhas.set(topo || base || cordao ? [255, 255, 255] : fundo, y * (lado * 3 + 1) + 1 + x * 3);
    }
  }
  const cab = Buffer.alloc(13);
  cab.writeUInt32BE(lado, 0);
  cab.writeUInt32BE(lado, 4);
  cab.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), bloco('IHDR', cab), bloco('IDAT', deflateSync(linhas)), bloco('IEND', Buffer.alloc(0))]);
}
