import { Erro } from './http.ts';

/** Janela deslizante em memória. Para várias instâncias, troque por um armazenamento compartilhado. */
export class Limitador {
  mapa = new Map<string, number[]>();
  maximo: number;
  constructor(maximo = 50_000) {
    this.maximo = maximo;
  }
  consumir(chave: string, max: number, janelaMs: number) {
    const agora = Date.now();
    const marcas = (this.mapa.get(chave) ?? []).filter((t) => agora - t < janelaMs);
    // reinsere no fim: com a memória cheia sai só a chave parada há mais tempo, nunca todas de uma vez
    this.mapa.delete(chave);
    this.mapa.set(chave, marcas);
    if (this.mapa.size > this.maximo) this.mapa.delete(this.mapa.keys().next().value!);
    if (marcas.length >= max) throw new Erro(429, 'Muitas tentativas. Aguarde alguns minutos e tente de novo.');
    marcas.push(agora);
  }
}
