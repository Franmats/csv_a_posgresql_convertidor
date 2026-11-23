import fs from 'fs';
import path from 'path';
import { Tienda } from '../../types/tienda';
import { bulkArticulos, markAsInvoiced, deleteProducto } from '../productos';

export async function processFile(filePath: string, tienda: Tienda): Promise<void> {
  const fileName = path.basename(filePath);

  if (!fs.existsSync(filePath)) return;

  // Reconoce tanto 'articulos.csv' como los renombrados por la cola 'staging_..._articulos.csv'
  if (fileName === 'articulos.csv' || fileName.endsWith('_articulos.csv')) {
    await bulkArticulos(filePath, tienda);
  } else if (fileName.includes('delete_') && fileName.endsWith('.csv')) {
    await deleteProducto(filePath, tienda);
  } else if (fileName.includes('invoiced_') && fileName.endsWith('.txt')) {
    await markAsInvoiced(filePath, tienda);
  }

  // Elimina el archivo una vez procesado
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    // Si ya lo eliminó el finally de la cola, no genera error
  }

  console.log(`[CsvWatcher][${tienda.nombre}] ✔ ${fileName} procesado con éxito`);
}