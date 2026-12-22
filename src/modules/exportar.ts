/** A escola leva os próprios dados quando quiser (LGPD e fim de contrato). */
import { Readable } from 'node:stream';
import { alertar } from '../core/alertas.ts';
import { auditar } from '../core/audit.ts';
import { conferirSenha } from '../core/crypto.ts';
import type { Row } from '../core/db.ts';
import { lerArquivo } from '../core/files.ts';
import { hoje } from '../core/format.ts';
import { html } from '../core/html.ts';
import { campo, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { montarCsv } from '../core/planilha.ts';
import { exigir } from '../core/validate.ts';
import { gerarZip } from '../core/zip.ts';
import { cartao, formulario } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

const TABELAS = [
  'configuracoes', 'alunos', 'responsaveis', 'aluno_responsaveis', 'empresas', 'professores', 'cursos', 'disciplinas', 'turmas', 'turma_disciplinas', 'matriculas',
  'aulas', 'presencas', 'avaliacoes', 'notas', 'historico_escolar', 'contratos_aprendizagem', 'comunicados', 'tipos_documento', 'documentos', 'arquivos',
  'modelos_contrato', 'contratos', 'acordos', 'cobrancas', 'solicitacoes', 'pedidos_lgpd', 'consentimentos', 'usuarios', 'auditoria',
];
const POR_PARTE = 500 * 1024 * 1024;

/** Divide os documentos em pacotes de até 500 MB. */
async function partes(c: Ctx) {
  const arquivos = await sistema(c, (q) => q('select id, nome, sha256, tamanho from arquivos order by enviado_em, id'));
  const out: Row[][] = [[]];
  let soma = 0;
  for (const a of arquivos) {
    if (soma + a.tamanho > POR_PARTE && out.at(-1)!.length) { out.push([]); soma = 0; }
    out.at(-1)!.push(a);
    soma += a.tamanho;
  }
  return out;
}

const tela = async (c: Ctx, erro = '') => {
  const p = await partes(c);
  return pagina(c, 'Exportar tudo', html`
    ${erro ? html`<p class="aviso critico" role="alert">${erro}</p>` : ''}
    <p>Os arquivos baixados têm dados pessoais: guarde em local seguro e apague o que não precisar.</p>
    ${cartao('Planilhas com todos os cadastros', formulario(c, { acao: '/exportar/dados', botao: 'Baixar planilhas (.zip)', compacto: true, baixa: true, campos: [
      { nome: 'senha', rotulo: 'Confirme sua senha', tipo: 'password', obrigatorio: true, auto: 'current-password' }] }))}
    ${cartao('Documentos enviados', formulario(c, { acao: '/exportar/documentos', botao: 'Baixar documentos (.zip)', compacto: true, baixa: true, campos: [
      { nome: 'parte', rotulo: 'Pacote', tipo: 'select', obrigatorio: true, valor: '1', opcoes: p.map((l, i) => ({ valor: String(i + 1), texto: `${i + 1} de ${p.length} (${l.length} arquivo(s))` })) },
      { nome: 'senha', rotulo: 'Confirme sua senha', tipo: 'password', obrigatorio: true, auto: 'current-password' }] }))}`, erro ? 400 : 200);
};

async function conferir(c: Ctx, oque: string) {
  c.app.limitador.consumir(`exportar:${c.user!.id}`, 10, 15 * 60_000);
  const [u] = await sistema(c, (q) => q('select senha_hash from usuarios where id = $1', [c.user!.id]));
  if (!(await conferirSenha(c.form!.get('senha')?.toString() ?? '', u!.senha_hash))) return false;
  await sistema(c, async (q) => {
    await auditar(q, c, 'exportar.tudo', 'configuracoes', null, { oque });
    await alertar(c.app, q, 'exportacao', `${c.user!.nome} baixou ${oque} da escola.`);
  });
  return true;
}

const zip = (nome: string, entradas: AsyncIterable<[string, Buffer]> | Iterable<[string, Buffer]>) =>
  new Response(Readable.toWeb(Readable.from(gerarZip(entradas))) as any, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${nome}-${hoje()}.zip"` } });

async function dados(c: Ctx) {
  if (!(await conferir(c, 'as planilhas'))) return tela(c, 'Senha incorreta.');
  const entradas: [string, Buffer][] = [];
  await sistema(c, async (q) => {
    for (const t of TABELAS) {
      const linhas = await q(`select * from ${t}`);
      if (!linhas.length) continue;
      const colunas = Object.keys(linhas[0]!).filter((k) => !['senha_hash', 'gateway_cliente_id'].includes(k));
      entradas.push([`${t}.csv`, Buffer.from(montarCsv(colunas, linhas.map((l) => colunas.map((k) => (l[k] instanceof Date ? l[k].toISOString() : l[k])))))]);
    }
  });
  return zip('dados', entradas);
}

async function documentos(c: Ctx) {
  const n = Number(campo(c, 'parte'));
  const p = await partes(c);
  exigir(Number.isInteger(n) && n >= 1 && n <= p.length, 'Pacote inválido.');
  if (!(await conferir(c, `os documentos (pacote ${n})`))) return tela(c, 'Senha incorreta.');
  const app = c.app;
  return zip(`documentos-${n}`, (async function* () {
    for (const a of p[n - 1]!) {
      const conteudo = await lerArquivo(app, a).catch(() => null);
      if (conteudo) yield [`arquivos/${a.id.slice(0, 8)}-${a.nome}`, conteudo] as [string, Buffer];
    }
  })());
}

export const rotasExportar: Rota[] = [
  rota('GET', '/exportar', 'configuracoes', (c) => tela(c)),
  rota('POST', '/exportar/dados', 'configuracoes', dados),
  rota('POST', '/exportar/documentos', 'configuracoes', documentos),
];
