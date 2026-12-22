/** Documentos em quantidade: vários arquivos de uma vez, fotos pelo celular e fila "a classificar". */
import { auditar } from '../core/audit.ts';
import type { Query, Row } from '../core/db.ts';
import { apagarArquivo, gravarArquivo, lerArquivo, MAX_ARQUIVO, receberArquivo, respostaArquivo, tratarArquivo, type ArquivoRecebido } from '../core/files.ts';
import { dataHora } from '../core/format.ts';
import { html } from '../core/html.ts';
import { campo, Erro, naoEncontrado, ok, rota, sistema, como, type Ctx, type Rota } from '../core/http.ts';
import { pdfDeFotos } from '../core/pdf.ts';
import { exigir, obrigatorio, soDigitos, uuid, UUID } from '../core/validate.ts';
import { lerTexto } from '../integrations/ocr.ts';
import { alunoEscolhido, botaoPost, cartao, csrf, entrada, link, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';
import { normalizar } from './importar.ts';

type Aluno = { id: string; matricula: number; cpf: string | null; nome: string };
type Tipo = { id: string; nome: string };

/** Como a secretaria costuma chamar os documentos. */
const APELIDOS: Record<string, string> = { rg: 'identidade', endereco: 'residencia' };

/** "1234_rg.pdf" ou "000.000.000-00 comprovante.jpg" → aluno e tipo de documento. */
export function casarNome(nome: string, alunos: Aluno[], tipos: Tipo[]) {
  const base = nome.replace(/\.[^.]+$/, '').trim();
  const m = /^(\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{1,9})(?![\d])[\s_.\-]*(.*)$/.exec(base);
  if (!m) return { aluno: null as Aluno | null, tipo: null as Tipo | null };
  const digitos = soDigitos(m[1]!);
  const aluno = alunos.find((a) => (digitos.length === 11 ? a.cpf === digitos : String(a.matricula) === String(Number(digitos)))) ?? null;
  const escrito = normalizar(m[2]!);
  const resto = APELIDOS[escrito] ?? escrito;
  const iguais = tipos.filter((t) => normalizar(t.nome) === resto);
  const parecidos = resto.length >= 3 ? tipos.filter((t) => normalizar(t.nome).includes(resto)) : [];
  return { aluno, tipo: iguais[0] ?? (parecidos.length === 1 ? parecidos[0]! : null) };
}

/** Procura CPF, nome do aluno e tipo do documento no texto lido pelo OCR. */
export function casarTexto(texto: string, alunos: Aluno[], tipos: Tipo[]) {
  const cpfs = (texto.match(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/g) ?? []).map(soDigitos);
  const t = normalizar(texto);
  const porCpf = alunos.filter((a) => a.cpf && cpfs.includes(a.cpf));
  const porNome = alunos.filter((a) => normalizar(a.nome).length > 8 && t.includes(normalizar(a.nome)));
  return {
    aluno: porCpf.length === 1 ? porCpf[0]! : porNome.length === 1 ? porNome[0]! : null,
    tipo: tipos.find((x) => normalizar(x.nome).length > 3 && t.includes(normalizar(x.nome))) ?? null,
  };
}

const carregar = async (q: Query) => ({
  alunos: (await q('select id, matricula, cpf, nome from alunos where excluido_em is null')) as Aluno[],
  tipos: (await q('select id, nome from tipos_documento order by nome')) as Tipo[],
});

async function criarDocumento(q: Query, c: Ctx, o: { aluno: string; tipo: string; titulo: string; arquivo: string; visivel: boolean }) {
  const [d] = await q(`insert into documentos (aluno_id, tipo_id, arquivo_id, titulo, visivel_portal, enviado_por) values ($1,$2,$3,$4,$5,$6) returning id`,
    [o.aluno, o.tipo, o.arquivo, o.titulo, o.visivel, c.user!.id]);
  await auditar(q, c, 'documentos.enviar', 'documentos', d!.id);
}

/** Um arquivo do lote: arquiva direto quando dá para saber de quem é; senão vai para a fila. */
export async function receberDoLote(c: Ctx, a: ArquivoRecebido, nomeOriginal: string, tipoPadrao: string | null, visivel: boolean) {
  const base = await como(c, carregar);
  let { aluno, tipo } = casarNome(nomeOriginal, base.alunos, base.tipos);
  tipo ??= base.tipos.find((t) => t.id === tipoPadrao) ?? null;
  if (!aluno && c.app.config.ocr) {
    const lido = casarTexto(await lerTexto(a.dados, a.mime), base.alunos, base.tipos);
    // o que o OCR acha é só sugestão: a pessoa confirma na fila
    return guardarNaFila(c, a, nomeOriginal, lido.aluno?.id ?? null, tipo?.id ?? lido.tipo?.id ?? null);
  }
  if (!aluno || !tipo) return guardarNaFila(c, a, nomeOriginal, aluno?.id ?? null, tipo?.id ?? null);
  await como(c, async (q) => criarDocumento(q, c, { aluno: aluno!.id, tipo: tipo!.id, titulo: tipo!.nome, arquivo: await gravarArquivo(q, c, a), visivel }));
  return `Arquivado: ${aluno.nome} — ${tipo.nome}`;
}

async function guardarNaFila(c: Ctx, a: ArquivoRecebido, nome: string, aluno: string | null, tipo: string | null) {
  await como(c, async (q) => {
    const arquivo = await gravarArquivo(q, c, a);
    await q('insert into fila_documentos (arquivo_id, nome_original, aluno_sugerido, tipo_sugerido, enviado_por) values ($1,$2,$3,$4,$5)',
      [arquivo, nome.slice(0, 120), aluno, tipo, c.user!.id]);
    await auditar(q, c, 'documentos.fila', 'arquivos', arquivo);
  });
  return 'Foi para "a classificar"';
}

const json = (dados: object, status = 200) => new Response(JSON.stringify(dados), { status, headers: { 'content-type': 'application/json' } });

async function umDoLote(c: Ctx) {
  const querJson = c.req.headers.get('accept')?.includes('json');
  try {
    c.app.limitador.consumir(`lote:${c.user!.id}`, 300, 10 * 60_000);
    const f = c.form!.get('arquivo');
    const nome = f && typeof f !== 'string' ? f.name : '';
    const a = await receberArquivo(c, 'arquivo');
    const tipo = campo(c, 'tipo');
    const texto = await receberDoLote(c, a, nome, UUID.test(tipo) ? tipo : null, campo(c, 'visivel') === '1');
    return querJson ? json({ ok: true, texto }) : ok('/documentos/fila', 'enviado');
  } catch (e: any) {
    if (querJson && e instanceof Erro) return json({ ok: false, texto: e.message }, e.status);
    throw e;
  }
}

async function fotos(c: Ctx) {
  const aluno = uuid(campo(c, 'aluno'), 'aluno'), tipo = uuid(campo(c, 'tipo'), 'tipo');
  const titulo = obrigatorio(campo(c, 'titulo'), 'Título', 120);
  const lista = c.form!.getAll('foto').filter((f): f is File => typeof f !== 'string' && f.size > 0);
  exigir(lista.length >= 1 && lista.length <= 12, 'Envie de 1 a 12 fotos.');
  const tratadas = [];
  for (const f of lista) {
    const a = await tratarArquivo(c, f);
    exigir(a.mime === 'image/jpeg', 'Use fotos (JPG).');
    tratadas.push(a.dados);
  }
  const pdf = pdfDeFotos(tratadas);
  exigir(pdf, 'Não conseguimos ler uma das fotos. Tire de novo.');
  exigir(pdf!.length <= MAX_ARQUIVO, 'As fotos juntas passam de 10 MB. Envie menos por vez.');
  await como(c, async (q) => {
    const arquivo = await gravarArquivo(q, c, { nome: `${titulo.replace(/[^\p{L}\p{N} _-]+/gu, '_').slice(0, 60)}.pdf`, mime: 'application/pdf', dados: pdf! });
    await criarDocumento(q, c, { aluno, tipo, titulo, arquivo, visivel: campo(c, 'visivel') === '1' });
  });
  return ok(`/documentos?aluno=${aluno}`, 'enviado');
}

async function tela(c: Ctx) {
  const r = await como(c, async (q) => ({ tipos: (await carregar(q)).tipos, fila: (await q('select count(*) as n from fila_documentos'))[0]!.n as number }));
  const tipos = r.tipos.map((t) => ({ valor: t.id, texto: t.nome }));
  return pagina(c, 'Documentos em lote', html`
    <p>${link('/documentos', '← Documentos')} · ${link('/documentos/fila', `A classificar (${r.fila})`)}</p>
    ${cartao('Vários arquivos de uma vez', html`
      <p><small>Dê ao arquivo o nome <b>matrícula_tipo</b> ou <b>CPF_tipo</b> (ex.: <code>1234_rg.pdf</code>) e ele vai direto para a ficha. Os demais ficam em "a classificar".</small></p>
      <form method="post" action="/documentos/lote/arquivo" enctype="multipart/form-data" class="grade" data-lote>${csrf(c)}
        <label class="campo largo"><span>Arquivos (PDF, PNG ou JPG, até 10 MB cada)</span><input type="file" name="arquivo" accept=".pdf,.png,.jpg,.jpeg" multiple required></label>
        ${entrada({ nome: 'tipo', rotulo: 'Tipo, quando o nome não disser', tipo: 'select', opcoes: tipos })}
        ${entrada({ nome: 'visivel', rotulo: 'Visível no portal da família', tipo: 'checkbox', valor: true })}
        <div class="largo"><button class="btn">Enviar arquivos</button></div></form>
      <div class="envio-lote" hidden><progress max="1" value="0"></progress><p role="status"></p><ul></ul></div>`)}
    ${cartao('Fotografar documento com o celular', html`
      <form method="post" action="/documentos/fotos" enctype="multipart/form-data" class="grade">${csrf(c)}
        ${entrada({ nome: 'aluno', rotulo: 'Aluno', tipo: 'busca', fonte: 'alunos', obrigatorio: true, ...(await como(c, (q) => alunoEscolhido(q, c.url.searchParams.get('aluno') ?? ''))) })}
        ${entrada({ nome: 'tipo', rotulo: 'Tipo', tipo: 'select', obrigatorio: true, opcoes: tipos })}
        ${entrada({ nome: 'titulo', rotulo: 'Título', obrigatorio: true })}
        <label class="campo largo"><span>Fotos das páginas (viram um único PDF)</span><input type="file" name="foto" accept="image/jpeg,image/png" capture="environment" multiple required data-reduzir></label>
        ${entrada({ nome: 'visivel', rotulo: 'Visível no portal da família', tipo: 'checkbox', valor: true })}
        <div class="largo"><button class="btn">Enviar fotos</button></div></form>`)}`);
}

async function fila(c: Ctx) {
  const r = await como(c, async (q) => {
    const itens = await q(`select f.id, f.nome_original, f.enviado_em, f.aluno_sugerido, f.tipo_sugerido from fila_documentos f order by f.enviado_em limit 20`);
    const nomes = new Map<string, { valor: string; texto: string }>();
    for (const i of itens) nomes.set(i.id, await alunoEscolhido(q, i.aluno_sugerido ?? ''));
    return { itens, nomes, tipos: (await carregar(q)).tipos.map((t) => ({ valor: t.id, texto: t.nome })), total: (await q('select count(*) as n from fila_documentos'))[0]!.n as number };
  });
  return pagina(c, 'Documentos a classificar', html`<p>${link('/documentos/lote', '← Envio em lote')} · ${r.total} arquivo(s) na fila</p>
    ${!r.itens.length ? html`<p class="aviso bom">Nada para classificar.</p>` : r.itens.map((i: Row) => cartao(i.nome_original, html`
      <p><small>Enviado em ${dataHora(i.enviado_em)}</small></p>
      <form method="post" action="/documentos/fila/${i.id}" class="grade compacto">${csrf(c)}
        ${entrada({ nome: 'aluno', rotulo: 'Aluno', tipo: 'busca', fonte: 'alunos', obrigatorio: true, ...r.nomes.get(i.id)! })}
        ${entrada({ nome: 'tipo', rotulo: 'Tipo', tipo: 'select', obrigatorio: true, opcoes: r.tipos, valor: i.tipo_sugerido })}
        ${entrada({ nome: 'visivel', rotulo: 'Visível no portal', tipo: 'checkbox', valor: true })}
        <div class="largo"><button class="btn">Arquivar na ficha</button></div></form>
      <div class="acoes">${link(`/documentos/fila/${i.id}/ver`, 'Abrir arquivo', 'btn sec mini')}${botaoPost(c, `/documentos/fila/${i.id}/descartar`, 'Descartar', 'perigo', 'Apagar este arquivo?')}</div>`))}`);
}

async function obterDaFila(q: Query, id: string) {
  const [f] = await q('select f.*, a.nome, a.mime, a.sha256 from fila_documentos f join arquivos a on a.id = f.arquivo_id where f.id = $1', [id]);
  if (!f) throw naoEncontrado();
  return f;
}

async function classificar(c: Ctx) {
  const aluno = uuid(campo(c, 'aluno'), 'aluno'), tipo = uuid(campo(c, 'tipo'), 'tipo');
  await como(c, async (q) => {
    const f = await obterDaFila(q, c.params.id!);
    const [t] = await q('select nome from tipos_documento where id = $1', [tipo]);
    exigir(t, 'Tipo inválido.');
    await criarDocumento(q, c, { aluno, tipo, titulo: t!.nome, arquivo: f.arquivo_id, visivel: campo(c, 'visivel') === '1' });
    await q('delete from fila_documentos where id = $1', [f.id]);
  });
  return ok('/documentos/fila');
}

async function descartar(c: Ctx) {
  const f = await como(c, (q) => obterDaFila(q, c.params.id!));
  await sistema(c, async (q) => {
    await q('delete from fila_documentos where id = $1', [f.id]);
    await q('delete from arquivos where id = $1', [f.arquivo_id]);
    await auditar(q, c, 'documentos.fila_descartar', 'arquivos', f.arquivo_id);
  });
  await apagarArquivo(c.app, f.arquivo_id);
  return ok('/documentos/fila', 'removido');
}

export const rotasLote: Rota[] = [
  rota('GET', '/documentos/lote', 'documentos', tela),
  rota('POST', '/documentos/lote/arquivo', 'documentos', umDoLote),
  rota('POST', '/documentos/fotos', 'documentos', fotos),
  rota('GET', '/documentos/fila', 'documentos', fila),
  rota('GET', '/documentos/fila/:id/ver', 'documentos', async (c) => {
    const f = await como(c, async (q) => {
      const r = await obterDaFila(q, c.params.id!);
      await auditar(q, c, 'documento.baixar', 'arquivos', r.arquivo_id);
      return r;
    });
    return respostaArquivo(f, await lerArquivo(c.app, { ...f, id: f.arquivo_id }));
  }),
  rota('POST', '/documentos/fila/:id', 'documentos', classificar),
  rota('POST', '/documentos/fila/:id/descartar', 'documentos', descartar),
];
