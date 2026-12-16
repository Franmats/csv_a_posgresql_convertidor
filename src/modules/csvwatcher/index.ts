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
    // depth: 0 -> solo el nivel superior; nunca mira _procesadas/_duplicadas/_rechazadas
    const imageWatcher = chokidar.watch(tienda.images_dir, {
      ignoreInitial: true,
      depth: 0,
      ignored: (p: string) =>
        path
          .relative(tienda.images_dir, p)
          .split(path.sep)
          .some((segment) => segment.startsWith('_')),
      awaitWriteFinish: {
        stabilityThreshold: 2000,
        pollInterval: 100,
      },
    });

    const handleImage = (filePath: string) => enqueueImage(filePath, tienda);
    imageWatcher.on('add', handleImage);
    imageWatcher.on('change', handleImage);

    // Barrido de imágenes: al arrancar y luego cada 60 s (encola sin duplicar)
    let isSweepingImages = false;
    const sweepImages = () => {
      if (isSweepingImages) return;
      isSweepingImages = true;
      try {
        if (!fs.existsSync(tienda.images_dir)) return;
        for (const file of fs.readdirSync(tienda.images_dir)) {
          if (file.startsWith('_')) continue;
          enqueueImage(path.join(tienda.images_dir, file), tienda);
        }
      } catch (err) {
        console.error(`[ImageSweep][${tienda.nombre}] Error en barrido:`, err);
      } finally {
        isSweepingImages = false;
      }
    };

    sweepImages(); // barrido inicial
    setInterval(sweepImages, 60_000);

    console.log(`[CsvWatcher][${tienda.nombre}] Vigilando CSV: ${tienda.csv_watch_dir}`);
  }
}