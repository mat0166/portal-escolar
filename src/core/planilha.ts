/** Leitura de planilhas: .xlsx (primeira aba) e .csv. Fórmulas não são executadas: só o valor salvo é lido. */
import { Erro } from './http.ts';
import { lerZip } from './zip.ts';

export function lerCsv(texto: string): string[][] {
  const sep = (texto.split('\n')[0] ?? '').includes(';') ? ';' : ',';
  const linhas: string[][] = [];
  let campoAtual = '', linha: string[] = [], aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i]!;
    if (aspas) {
      if (ch === '"' && texto[i + 1] === '"') { campoAtual += '"'; i++; }
      else if (ch === '"') aspas = false;
      else campoAtual += ch;
    } else if (ch === '"') aspas = true;
    else if (ch === sep) { linha.push(campoAtual.trim()); campoAtual = ''; }
    else if (ch === '\n') { linha.push(campoAtual.trim()); linhas.push(linha); linha = []; campoAtual = ''; }
    else if (ch !== '\r') campoAtual += ch;
  }
  if (campoAtual || linha.length) linhas.push([...linha, campoAtual.trim()]);
  return linhas.filter((l) => l.some((v) => v));
}

const entidades = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (t, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : t;
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()] ?? t;
  });
const textos = (xml: string) => entidades([...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));
const coluna = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1;

export const MAX_LINHAS_PLANILHA = 20_000;

function lerXlsx(b: Buffer): string[][] {
  const z = lerZip(b, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const comuns = [...(z.get('xl/sharedStrings.xml')?.toString() ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textos(m[1]!));
  const nome = [...z.keys()].filter((n) => n.startsWith('xl/worksheets/')).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))[0];
  if (!nome) throw new Erro(400, 'Não encontramos nenhuma aba nessa planilha.');
  const linhas: string[][] = [];
  for (const r of z.get(nome)!.toString().matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
    const linha: string[] = [];
    let pos = 0;
    for (const c of r[1]!.matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] ?? '', corpo = c[2] ?? '';
      const ref = /\sr="([A-Z]{1,3}\d+)"/.exec(attrs)?.[1];
      const i = ref ? coluna(ref) : pos;
      pos = i + 1;
      if (i > 100) continue;
      const tipo = /\st="(\w+)"/.exec(attrs)?.[1];
      const v = /<v>([^<]*)<\/v>/.exec(corpo)?.[1] ?? '';
      linha[i] = (tipo === 's' ? (comuns[Number(v)] ?? '') : tipo === 'inlineStr' ? textos(corpo) : entidades(v)).trim();
    }
    const cheia = Array.from(linha, (v) => v ?? '');
    if (cheia.some((v) => v)) linhas.push(cheia);
    if (linhas.length > MAX_LINHAS_PLANILHA + 1) break;
  }
  return linhas;
}

export function lerPlanilha(b: Buffer): string[][] {
  let linhas: string[][];
  if (b.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004') linhas = lerXlsx(b);
  else if (b.subarray(0, 4).toString('hex') === 'd0cf11e0') throw new Erro(400, 'Planilha no formato antigo (.xls). No Excel, use "Salvar como" → .xlsx.');
  else {
    let texto = new TextDecoder('utf-8').decode(b);
    if (texto.includes('\ufffd')) texto = new TextDecoder('windows-1252').decode(b); // Excel brasileiro
    linhas = lerCsv(texto.replace(/^\ufeff/, ''));
  }
  if (linhas.length < 2) throw new Erro(400, 'A planilha precisa de uma linha com os nomes das colunas e ao menos uma linha de dados.');
  if (linhas.length > MAX_LINHAS_PLANILHA + 1) throw new Erro(400, `Envie no máximo ${MAX_LINHAS_PLANILHA.toLocaleString('pt-BR')} linhas por vez.`);
  return linhas;
}

/** Célula de CSV que o Excel nunca interpreta como fórmula. */
export const celulaCsv = (v: unknown) => {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
export const montarCsv = (cabecalho: string[], linhas: unknown[][]) => '\ufeff' + [cabecalho, ...linhas].map((l) => l.map(celulaCsv).join(';')).join('\r\n');
