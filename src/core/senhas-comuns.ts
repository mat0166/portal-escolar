/** Palavras que aparecem no topo das listas de senhas vazadas no Brasil: não valem nem com números no final. */
const COMUNS = new Set(`senha senhas minhasenha novasenha mudar mudarsenha trocar acesso entrar escola colegio professor professora aluno aluna secretaria
portal sistema admin administrador usuario teste testando bemvindo brasil amor meuamor teamo deus jesus jesuscristo familia felicidade esperanca vitoria
futebol flamengo corinthians palmeiras saopaulo santos cruzeiro atletico gremio vasco fluminense botafogo internacional
gabriel lucas mateus matheus pedro joao maria julia juliana fernanda amanda rafael felipe bruno carlos daniel eduardo gustavo leonardo rodrigo
password welcome letmein iloveyou dragon monkey master login qwerty qwertyuiop asdfgh asdfghjkl zxcvbn abcdef abcdefgh abcdefghij abc abcd`.split(/\s+/));

const TROCAS: Record<string, string> = { '@': 'a', '4': 'a', '3': 'e', '1': 'i', '!': 'i', '0': 'o', $: 's', '5': 's', '7': 't' };

export function senhaComum(senha: string) {
  const s = senha.toLowerCase();
  // "Flamengo@2026" → "flamengo"; "S3nh@123456" → "senha" (o @ pode ser a letra "a" ou só enfeite)
  const inicio = s.replace(/^[^a-z]+/, '');
  const nucleos = [inicio.replace(/[\d\W_]+$/, ''), inicio.replace(/[\d_!#*.-]+$/, ''), inicio.replace(/[^a-z]/g, '')];
  return nucleos.some((x) => COMUNS.has([...x].map((ch) => TROCAS[ch] ?? ch).join('').replace(/[^a-z]/g, ''))) || /(0123456|1234567|7654321|abcdefg|qwertyu|asdfghj)/.test(s);
}
