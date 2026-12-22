import { connect } from 'node:net';

/** ClamAV (comando INSTREAM). Falha fechada: se o antivírus não responder, o arquivo não entra. */
export function verificarVirus(dados: Buffer, host: string, porta: number): Promise<'limpo' | 'infectado' | 'indisponivel'> {
  return new Promise((resolve) => {
    let resposta = '';
    const sock = connect({ host, port: porta }, () => {
      sock.write('zINSTREAM\0');
      const tam = Buffer.alloc(4);
      tam.writeUInt32BE(dados.length);
      sock.write(tam);
      sock.write(dados);
      sock.write(Buffer.alloc(4));
    });
    sock.setTimeout(15_000, () => sock.destroy());
    sock.on('data', (d) => (resposta += d.toString()));
    sock.on('error', () => resolve('indisponivel'));
    sock.on('close', () => resolve(/FOUND/.test(resposta) ? 'infectado' : /OK/.test(resposta) ? 'limpo' : 'indisponivel'));
  });
}
