import { carregarConfig } from '../src/config.ts';
import { abrirDb } from '../src/core/db.ts';
import { descartarVencidos } from '../src/core/manutencao.ts';

const db = await abrirDb(carregarConfig());
await descartarVencidos(db);
await db.close();
console.log('Dados vencidos descartados.');
