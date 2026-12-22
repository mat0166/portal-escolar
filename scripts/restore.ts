// Uso: npm run restore -- data/backups/backup-....bin   (em um banco vazio)
import { carregarConfig } from '../src/config.ts';
import { abrirDb } from '../src/core/db.ts';
import { restaurar } from '../src/core/manutencao.ts';

const arquivo = process.argv[2];
const c = carregarConfig();
if (!arquivo || !c.backupKey) throw new Error('Informe o arquivo e defina BACKUP_KEY no .env.');
const db = await abrirDb(c);
await restaurar(db, c.dataDir, c.backupKey, arquivo);
console.log('Restaurado.');
await db.close();
