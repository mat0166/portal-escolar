/** Troca APP_KEY, FILE_KEY e/ou BACKUP_KEY. PARE o servidor antes.
 *  Coloque as novas no .env como NOVA_APP_KEY, NOVA_FILE_KEY, NOVA_BACKUP_KEY e rode: npm run trocar-chave */
import { join } from 'node:path';
import { carregarConfig } from '../src/config.ts';
import { abrirDb } from '../src/core/db.ts';
import { fazerBackup } from '../src/core/manutencao.ts';
import { trocarChaves } from '../src/core/rotacao.ts';

const nova = (nome: string) => {
  const v = process.env[nome];
  if (!v) return null;
  const b = Buffer.from(v, 'base64');
  if (b.length !== 32) throw new Error(`${nome} precisa ter 32 bytes em base64.`);
  return b;
};
const c = carregarConfig();
const novas = { appKey: nova('NOVA_APP_KEY'), fileKey: nova('NOVA_FILE_KEY'), backupKey: nova('NOVA_BACKUP_KEY') };
if (!novas.appKey && !novas.fileKey && !novas.backupKey) throw new Error('Defina NOVA_APP_KEY, NOVA_FILE_KEY ou NOVA_BACKUP_KEY.');

const db = await abrirDb(c);
if (c.backupKey) console.log('Cópia de segurança antes da troca:', await fazerBackup(db, c.dataDir, c.backupKey, join(c.dataDir, 'backups')));
const r = await trocarChaves(db, c.dataDir, c, novas);
await db.close();
console.log(`Trocado: ${r.documentos} documento(s), ${r.segredos} segredo(s), ${r.backups} backup(s).`);
console.log('Agora, no .env, substitua os valores antigos pelos novos, apague as linhas NOVA_* e ligue o servidor.');
console.log('Guarde as chaves antigas no cofre por 15 dias, para o caso de precisar de uma cópia externa antiga.');
