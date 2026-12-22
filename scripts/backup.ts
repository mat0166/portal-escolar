// Com o banco embutido, pare o servidor antes. Com Postgres, pode rodar com tudo ligado.
import { join } from 'node:path';
import { carregarConfig } from '../src/config.ts';
import { abrirDb } from '../src/core/db.ts';
import { fazerBackup } from '../src/core/manutencao.ts';

const c = carregarConfig();
if (!c.backupKey) throw new Error('Defina BACKUP_KEY no .env.');
const db = await abrirDb(c);
console.log('Backup cifrado em', await fazerBackup(db, c.dataDir, c.backupKey, join(c.dataDir, 'backups')));
await db.close();
