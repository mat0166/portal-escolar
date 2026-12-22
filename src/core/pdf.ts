/** PDF mínimo: texto (recibos) e fotos JPEG (documentos fotografados pelo celular). */
function montar(objetos: (string | Buffer)[]): Buffer {
  const partes: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const pos: number[] = [];
  let tam = partes[0]!.length;
  objetos.forEach((o, i) => {
    pos.push(tam);
    const p = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n')]);
    partes.push(p);
    tam += p.length;
  });
  partes.push(Buffer.from(`xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${pos.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objetos.length + 1}/Root 1 0 R>>\nstartxref\n${tam}\n%%EOF`));
  return Buffer.concat(partes);
}
const fluxo = (cabecalho: string, dados: Buffer) => Buffer.concat([Buffer.from(`<<${cabecalho}/Length ${dados.length}>>\nstream\n`), dados, Buffer.from('\nendstream')]);
const seguro = (s: string) => s.replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\xff]/g, '').replace(/[\\()]/g, '\\$&');

export type Linha = { t: string; tam?: number; negrito?: boolean; espaco?: number };

export function pdfTexto(linhas: Linha[]): Buffer {
  let y = 790;
  const comandos = linhas.map((l) => {
    const tam = l.tam ?? 11;
    y -= (l.espaco ?? 0) + tam * 1.5;
    return `BT /${l.negrito ? 'F2' : 'F1'} ${tam} Tf 56 ${y.toFixed(0)} Td (${seguro(l.t)}) Tj ET`;
  }).join('\n');
  return montar([
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R/F2 5 0 R>>>>/Contents 6 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>',
    fluxo('', Buffer.from(comandos, 'latin1')),
  ]);
}

function dimensoes(j: Buffer) {
  let i = 2;
  while (i + 9 < j.length && j[i] === 0xff) {
    const m = j[i + 1]!;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { a: j.readUInt16BE(i + 5), l: j.readUInt16BE(i + 7), cores: j[i + 9]! };
    i += 2 + j.readUInt16BE(i + 2);
  }
  return null;
}

/** Uma página A4 por foto. Devolve null se alguma não for um JPEG utilizável. */
export function pdfDeFotos(fotos: Buffer[]): Buffer | null {
  const objs: (string | Buffer)[] = ['<</Type/Catalog/Pages 2 0 R>>', ''];
  const paginas: string[] = [];
  for (const j of fotos) {
    const d = dimensoes(j);
    if (!d || !d.l || !d.a) return null;
    const escala = Math.min(575 / d.l, 822 / d.a);
    const l = d.l * escala, a = d.a * escala;
    const n = objs.length + 1;
    objs.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</XObject<</F ${n + 1} 0 R>>>>/Contents ${n + 2} 0 R>>`,
      fluxo(`/Type/XObject/Subtype/Image/Width ${d.l}/Height ${d.a}/ColorSpace/${d.cores === 1 ? 'DeviceGray' : 'DeviceRGB'}/BitsPerComponent 8/Filter/DCTDecode`, j),
      fluxo('', Buffer.from(`q ${l.toFixed(1)} 0 0 ${a.toFixed(1)} ${((595 - l) / 2).toFixed(1)} ${((842 - a) / 2).toFixed(1)} cm /F Do Q`)),
    );
    paginas.push(`${n} 0 R`);
  }
  objs[1] = `<</Type/Pages/Kids[${paginas.join(' ')}]/Count ${paginas.length}>>`;
  return montar(objs);
}
