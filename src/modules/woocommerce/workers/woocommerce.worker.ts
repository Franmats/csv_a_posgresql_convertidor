import { pool } from '../../../config/db';
import { Tienda } from '../../../types/tienda';
import { syncPendingProducts } from '../services/sync.service';

const runningMap = new Map<number, boolean>();
const START_STAGGER_MS = 20_000; // escalona el arranque para no pegarle a todos los WordPress a la vez

async function tick(tienda: Tienda): Promise<void> {
  if (runningMap.get(tienda.id)) {
    console.log(`[WCWorker][${tienda.nombre}] Sync anterior corriendo, saltando...`);
    return;
  }

  runningMap.set(tienda.id, true);

  try {
    await syncPendingProducts(tienda);
    console.log(`[WCWorker][${tienda.nombre}] Sync completado.`);
  } catch (err) {
    console.error(`[WCWorker][${tienda.nombre}] Error inesperado:`, err);
  } finally {
    runningMap.set(tienda.id, false);
  }
}

export async function startWCWorkers(): Promise<void> {
  const { rows: tiendas } = await pool.query<Tienda>(
    'SELECT * FROM tiendas WHERE activo = TRUE AND tiene_woocommerce = TRUE'
  );

  console.log(`[WCWorker] ${tiendas.length} tiendas activas encontradas.`);

  tiendas.forEach((tienda, i) => {
    setTimeout(() => {
      tick(tienda);
      setInterval(() => tick(tienda), 2 * 60_000);
    }, i * START_STAGGER_MS);
  });
}