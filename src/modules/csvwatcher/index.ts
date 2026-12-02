import chokidar from 'chokidar';
import { pool } from '../../config/db';
import { Tienda } from '../../types/tienda';
import { enqueueFile } from './fileQueue';
import { enqueueImage } from './imageQueue';
import path from 'path';
import fs from 'fs';

export async function startCsvWatchers(): Promise<void> {
  const { rows: tiendas } = await pool.query<Tienda>(
    'SELECT * FROM tiendas WHERE activo = TRUE'
  );

  console.log(`[CsvWatcher] ${tiendas.length} tiendas activas encontradas.`);

  for (const tienda of tiendas) {
    // ── Watcher de CSVs y Facturación ─────────────────────────
    const watcher = chokidar.watch(tienda.csv_watch_dir, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 2000,
        pollInterval: 100,
      },
    });

    const handleFile = (filePath: string) => {
      // Ignora archivos temporales creados por el sistema de cola
      if (path.basename(filePath).startsWith('staging_')) return;
      enqueueFile(filePath, tienda);
    };

    // Escucha tanto creación como sobreescritura del ERP
    watcher.on('add', handleFile);
    watcher.on('change', handleFile);

    // ── Watcher de Imágenes ───────────────────────────────────
    const imageWatcher = chokidar.watch(tienda.images_dir, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 2000,
        pollInterval: 100
      },
    });

    const handleImage = (filePath: string) => enqueueImage(filePath, tienda);
    imageWatcher.on('add', handleImage);
    imageWatcher.on('change', handleImage);

    // Barrido periódico de imágenes cada 60 segundos (encola sin duplicar)
    let isSweepingImages = false;
    setInterval(() => {
      if (isSweepingImages) return;
      isSweepingImages = true;
      try {
        if (!fs.existsSync(tienda.images_dir)) return;
        const files = fs.readdirSync(tienda.images_dir);
        for (const file of files) {
          const filePath = path.join(tienda.images_dir, file);
          enqueueImage(filePath, tienda);
        }
      } catch {
      } finally {
        isSweepingImages = false;
      }
    }, 60_000);

    console.log(`[CsvWatcher][${tienda.nombre}] Vigilando CSV: ${tienda.csv_watch_dir}`);
  }
}