export type Papel = 'operador' | 'admin' | 'secretaria' | 'financeiro' | 'professor' | 'responsavel' | 'aluno' | 'empresa';

export type Permissao =
  | 'dashboard' | 'alunos.ler' | 'alunos.editar' | 'cadastros.ler' | 'cadastros.editar' | 'empresas.ler' | 'empresas.editar'
  | 'academico' | 'diario' | 'documentos' | 'contratos' | 'solicitacoes' | 'financeiro.ler' | 'financeiro.editar'
  | 'relatorios' | 'relatorios.financeiro' | 'lgpd' | 'lgpd.anonimizar' | 'acessos' | 'usuarios' | 'auditoria' | 'configuracoes'
  | 'importar' | 'portal' | 'plataforma';

const SECRETARIA: Permissao[] = [
  'dashboard', 'alunos.ler', 'alunos.editar', 'cadastros.ler', 'cadastros.editar', 'empresas.ler', 'empresas.editar',
  'academico', 'diario', 'documentos', 'contratos', 'solicitacoes', 'financeiro.ler', 'financeiro.editar',
  'relatorios', 'relatorios.financeiro', 'lgpd', 'acessos', 'importar',
];

/** Menor privilégio: o que não está aqui é negado. */
const MATRIZ: Record<Papel, Permissao[]> = {
  operador: ['plataforma'],
  admin: [...SECRETARIA, 'lgpd.anonimizar', 'usuarios', 'auditoria', 'configuracoes'],
  secretaria: SECRETARIA,
  financeiro: ['dashboard', 'alunos.ler', 'empresas.ler', 'empresas.editar', 'financeiro.ler', 'financeiro.editar', 'relatorios.financeiro'],
  professor: ['diario'],
  responsavel: ['portal'],
  aluno: ['portal'],
  empresa: ['portal'],
};

export const pode = (papel: string, p: Permissao) => MATRIZ[papel as Papel]?.includes(p) ?? false;
/** Perfis que mexem com dados de muita gente: a sessão parada expira mais cedo. */
export const equipeSensivel = (papel: string) => papel === 'operador' || papel === 'admin' || papel === 'secretaria' || papel === 'financeiro';
export const inicio = (papel: string) => (papel === 'operador' ? '/plataforma' : pode(papel, 'portal') ? '/portal' : pode(papel, 'dashboard') ? '/' : '/diario');

export const NOME_PAPEL: Record<string, string> = {
  operador: 'Gestor da plataforma', admin: 'Administrador', secretaria: 'Secretaria', financeiro: 'Financeiro', professor: 'Professor',
  responsavel: 'Responsável', aluno: 'Aluno', empresa: 'Empresa parceira',
};
