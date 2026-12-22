/** Leitura de texto em documentos escaneados (opcional, ligue com OCR=sim). Usa o Tesseract instalado no servidor. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const rodar = promisify(execFile);
const opcoes = { timeout: 25_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true };

/** Devolve '' se o programa não existir ou não conseguir ler: a pessoa classifica à mão. */
export async function lerTexto(dados: Buffer, mime: string): Promise<string> {
  const pasta = await mkdtemp(join(tmpdir(), 'ocr-'));
  try {
    let imagem = join(pasta, mime === 'application/pdf' ? 'doc.pdf' : mime === 'image/png' ? 'doc.png' : 'doc.jpg');
    await writeFile(imagem, dados, { mode: 0o600 });
    if (mime === 'application/pdf') {
      await rodar('pdftoppm', ['-r', '150', '-png', '-singlefile', '-f', '1', '-l', '1', imagem, join(pasta, 'pagina')], opcoes);
      imagem = join(pasta, 'pagina.png');
    }
    return (await rodar('tesseract', [imagem, 'stdout', '-l', 'por'], opcoes)).stdout;
  } catch {
    return '';
  } finally {
    await rm(pasta, { recursive: true, force: true }); // a cópia sem cifra não fica no disco
  }
}
