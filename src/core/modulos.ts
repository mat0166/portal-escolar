/** Funções que a plataforma liga e desliga por escola. Esta é a única fonte: menu e servidor consultam aqui. */
export const MODULOS = {
  matriculas: 'Matrículas, turmas e cursos',
  documentos: 'Documentos',
  contratos: 'Contratos e declarações',
  financeiro: 'Financeiro',
  empresas: 'Empresas e aprendizagem',
  pedagogico: 'Diário, notas e frequência',
  comunicados: 'Comunicados',
  solicitacoes: 'Solicitações',
} as const;
export type Modulo = keyof typeof MODULOS;

const ROTAS_MODULO: [RegExp, Modulo[]][] = [
  [/^\/(matriculas|turmas|cursos)(\/|$)/, ['matriculas']],
  [/^\/(documentos|tipos-documento)(\/|$)|^\/relatorios\/documentos|^\/arquivos\/documento\//, ['documentos']],
  [/^\/(contratos|modelos)(\/|$)|^\/portal\/contratos/, ['contratos']],
  [/^\/portal\/documentos/, ['documentos', 'contratos']],
  [/^\/financeiro(\/|$)|^\/relatorios\/(pagamentos|inadimplencia)|^\/portal\/(pagamentos|recibo)|^\/arquivos\/boleto\//, ['financeiro']],
  [/^\/(empresas|estagios)(\/|$)/, ['empresas']],
  [/^\/(diario|disciplinas|professores)(\/|$)|^\/relatorios\/(boletim|ata|frequencia)|^\/portal\/academico/, ['pedagogico']],
  [/^\/comunicados(\/|$)/, ['comunicados']],
  [/^\/solicitacoes(\/|$)|^\/portal\/solicitacoes/, ['solicitacoes']],
];

export function liberado(org: { modulos: string[] } | null, caminho: string) {
  const regra = ROTAS_MODULO.find(([re]) => re.test(caminho));
  return !org || !regra || regra[1].some((m) => org.modulos.includes(m));
}
