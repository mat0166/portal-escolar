/** ZIP mínimo (sem dependências): lê planilhas .xlsx e gera a exportação de dados. */
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { Erro } from './http.ts';

const ruim = () => new Erro(400, 'Arquivo compactado inválido ou grande demais.');

/** Lê só as entradas pedidas, com teto de tamanho descompactado (proteção contra "bomba" de compressão). */
export function lerZip(b: Buffer, querer: (nome: string) => boolean, teto = 60 * 1024 * 1024): Map<string, Buffer> {
  let fim = b.length - 22;
  while (fim >= 0 && fim > b.length - 66_000 && b.readUInt32LE(fim) !== 0x06054b50) fim--;
  if (fim < 0 || b.readUInt32LE(fim) !== 0x06054b50) throw ruim();
  const total = b.readUInt16LE(fim + 10);
  let p = b.readUInt32LE(fim + 16);
  const out = new Map<string, Buffer>();
  let soma = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw ruim();
    const metodo = b.readUInt16LE(p + 10), tam = b.readUInt32LE(p + 20), nLen = b.readUInt16LE(p + 28);
    const local = b.readUInt32LE(p + 42);
    const nome = b.subarray(p + 46, p + 46 + nLen).toString();
    p += 46 + nLen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    if (!querer(nome)) continue;
    if (local + 30 > b.length) throw ruim();
    const ini = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const bruto = b.subarray(ini, ini + tam);
    let dados: Buffer;
    try {
      dados = metodo === 0 ? Buffer.from(bruto) : inflateRawSync(bruto, { maxOutputLength: teto - soma });
    } catch {
      throw ruim();
    }
    soma += dados.length;
    if (soma >= teto) throw ruim();
    out.set(nome, dados);
  }
  return out;
}

/** Gera o ZIP aos pedaços, para não segurar tudo na memória. Até 4 GB e 65 mil arquivos. */
export async function* gerarZip(entradas: AsyncIterable<[string, Buffer]> | Iterable<[string, Buffer]>): AsyncGenerator<Buffer> {
  const indice: Buffer[] = [];
  let pos = 0, n = 0;
  for await (const [nome, dados] of entradas) {
    const nomeB = Buffer.from(nome), crc = crc32(dados);
    const comp = deflateRawSync(dados);
    const [metodo, corpo] = comp.length < dados.length ? [8, comp] : [0, dados];
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(0x800, 6); // nomes em UTF-8
    l.writeUInt16LE(metodo, 8);
    l.writeUInt16LE(0x21, 12); // data fixa (01/01/1980)
    l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(corpo.length, 18);
    l.writeUInt32LE(dados.length, 22);
    l.writeUInt16LE(nomeB.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    l.copy(c, 6, 4, 30);
    c.writeUInt32LE(pos, 42);
    indice.push(c, nomeB);
    pos += 30 + nomeB.length + corpo.length;
    n++;
    yield l;
    yield nomeB;
    yield corpo;
  }
  const central = Buffer.concat(indice);
  const f = Buffer.alloc(22);
  f.writeUInt32LE(0x06054b50, 0);
  f.writeUInt16LE(n, 8);
  f.writeUInt16LE(n, 10);
  f.writeUInt32LE(central.length, 12);
  f.writeUInt32LE(pos, 16);
  yield central;
  yield f;
}
