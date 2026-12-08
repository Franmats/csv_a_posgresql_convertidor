import { Tienda } from '../../../types/tienda';
import { WCProduct, WCVariation, WCOrder } from '../types/woocommerce';

const getBaseUrl = (tienda: Tienda) => `${tienda.wc_url}/wp-json/wc/v3`;

const getHeaders = (tienda: Tienda) => ({
  'Content-Type': 'application/json',
  'Authorization': 'Basic ' + Buffer.from(
    `${tienda.wc_consumer_key}:${tienda.wc_consumer_secret}`
  ).toString('base64'),
});

// ─── Productos simples ────────────────────────────────────────

export async function createSimpleProduct(tienda: Tienda, data: {
  codigo: string;
  nombre: string;
  descripcion: string | null;
  imagen: string | null;
  precio: number;
  precio_descuento: number | null;
  stock: number;
  sku: string | null;
  codigo_barras: string | null;
  category_id: number | null;
}): Promise<{ woocommerce_id: number }> {
  const cleanSku = (data.sku ?? data.codigo).trim();
  const res = await fetch(`${getBaseUrl(tienda)}/products`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      name: data.nombre.trim(),
      type: 'simple',
      status: 'publish',
      description: data.descripcion ?? '',
      sku: cleanSku,
      regular_price: data.precio.toString(),
      sale_price: data.precio_descuento?.toString() ?? '',
      manage_stock: true,
      stock_quantity: data.stock,
      ...(data.category_id ? { categories: [{ id: data.category_id }] } : {}),
      ...(data.imagen ? { images: [{ src: data.imagen }] } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();

    // SKU duplicado — el producto ya existe, recuperar su ID
    if (res.status === 400) {
      try {
        const errJson = JSON.parse(errText);
        if (errJson.code === 'product_invalid_sku' && errJson.data?.resource_id) {
          console.log(`[WC] Producto ${cleanSku} ya existe en WC con ID ${errJson.data.resource_id}, recuperando mapeo...`);
          return { woocommerce_id: errJson.data.resource_id };
        }
        if (errJson.code === 'woocommerce_rest_product_not_created') {
          const existing = await getProductBySku(tienda, cleanSku);
          if (existing?.id) {
            console.log(`[WC] Producto ${cleanSku} recuperado de WC (ID ${existing.id}) tras error de tabla de búsqueda.`);
            return { woocommerce_id: existing.id };
          }
        }
      } catch { }
    }

    throw new Error(`WC createSimpleProduct error: ${res.status} - ${errText}`);
  }

  const product: WCProduct = await res.json();
  return { woocommerce_id: product.id };
}
export async function updateSimpleProduct(
  tienda: Tienda,
  woocommerce_id: number,
  data: {
    precio: number;
    precio_descuento: number | null;
    stock: number;
    category_id: number | null;
    nombre: string;
    descripcion: string | null;
  }
): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      name: data.nombre,
      description: data.descripcion ?? '',
      regular_price: data.precio.toString(),
      sale_price: data.precio_descuento?.toString() ?? '',
      stock_quantity: data.stock,
      ...(data.category_id ? { categories: [{ id: data.category_id }] } : {}),
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC updateSimpleProduct error: ${res.status} - ${err}`);
  }
}
export async function updateOrderStatus(tienda: Tienda, order_id: number, status: string): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/orders/${order_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({ status }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC updateOrderStatus error: ${res.status} - ${err}`);
  }
}
// ─── Productos variables ──────────────────────────────────────

export async function createVariableProduct(tienda: Tienda, data: {
  codigo: string;
  nombre: string;
  descripcion: string | null;
  imagen: string | null;
  atributos: Record<string, string[]>;
  category_id: number | null;
}): Promise<{ woocommerce_id: number }> {
  const attributes = Object.entries(data.atributos).map(([name, options]) => ({
    name, options, variation: true, visible: true,
  }));

  const res = await fetch(`${getBaseUrl(tienda)}/products`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      name: data.nombre,
      type: 'variable',
      status: 'publish',
      description: data.descripcion ?? '',
      sku: data.codigo,
      attributes,
      ...(data.category_id ? { categories: [{ id: data.category_id }] } : {}),
      ...(data.imagen ? { images: [{ src: data.imagen }] } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();

    // SKU duplicado — recuperar ID existente
    if (res.status === 400) {
      try {
        const errJson = JSON.parse(errText);
        if (errJson.code === 'product_invalid_sku' && errJson.data?.resource_id) {
          console.log(`[WC] Producto variable ${data.codigo} ya existe en WC con ID ${errJson.data.resource_id}, recuperando mapeo...`);
          return { woocommerce_id: errJson.data.resource_id };
        }
      } catch { }
    }

    throw new Error(`WC createVariableProduct error: ${res.status} - ${errText}`);
  }

  const product: WCProduct = await res.json();
  return { woocommerce_id: product.id };
}

export async function createVariation(tienda: Tienda,
  woocommerce_id: number,
  data: {
    sku: string | null;
    atributos: Record<string, string>;
    precio: number;
    precio_descuento: number | null;
    stock: number;
  }
): Promise<{ wc_variation_id: number }> {
  const attributes = Object.entries(data.atributos).map(([name, option]) => ({
    name,
    option,
  }));

  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}/variations`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      sku: data.sku ?? '',
      regular_price: data.precio.toString(),
      sale_price: data.precio_descuento?.toString() ?? '',
      manage_stock: true,
      stock_quantity: data.stock,
      attributes,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC createVariation error: ${res.status} - ${err}`);
  }

  const variation: WCVariation = await res.json();
  return { wc_variation_id: variation.id };
}

export async function updateVariation(tienda: Tienda,
  woocommerce_id: number,
  wc_variation_id: number,
  data: {
    precio: number;
    precio_descuento: number | null;
    stock: number;
  }
): Promise<void> {
  const res = await fetch(
    `${getBaseUrl(tienda)}/products/${woocommerce_id}/variations/${wc_variation_id}`,
    {
      method: 'PUT',
      headers: getHeaders(tienda),
      body: JSON.stringify({
        regular_price: data.precio.toString(),
        sale_price: data.precio_descuento?.toString() ?? '',
        stock_quantity: data.stock,
      }),
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC updateVariation error: ${res.status} - ${err}`);
  }
}

export async function activateProduct(tienda: Tienda, woocommerce_id: number): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({ status: 'publish' }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC activateProduct error: ${res.status} - ${err}`);
  }
}

export async function deactivateProduct(tienda: Tienda, woocommerce_id: number): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({ status: 'draft' }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC deactivateProduct error: ${res.status} - ${err}`);
  }
}

export async function getOrder(tienda: Tienda, order_id: number): Promise<WCOrder> {
  const res = await fetch(`${getBaseUrl(tienda)}/orders/${order_id}`, {
    headers: getHeaders(tienda),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC getOrder error: ${res.status} - ${err}`);
  }

  return res.json();
}

// ─── Categorías ───────────────────────────────────────────────

export async function getCategoryByName(tienda: Tienda, nombre: string): Promise<number | null> {
  const res = await fetch(
    `${getBaseUrl(tienda)}/products/categories?search=${encodeURIComponent(nombre)}&per_page=10`,
    { headers: getHeaders(tienda) }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC getCategoryByName error: ${res.status} - ${err}`);
  }

  const categories = await res.json();
  const match = categories.find((c: any) => c.name.toLowerCase() === nombre.toLowerCase());
  return match ? match.id : null;
}

export async function createCategory(tienda: Tienda, nombre: string): Promise<number> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/categories`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({ name: nombre }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC createCategory error: ${res.status} - ${err}`);
  }

  const category = await res.json();
  return category.id;
}

export async function uploadProductImage(
  tienda: Tienda,
  woocommerce_id: number,
  base64: string,
  mimeType: string,
  fileName: string
): Promise<void> {
  const mediaAuth = (tienda.wp_user && tienda.wp_app_password)
    ? Buffer.from(`${tienda.wp_user}:${tienda.wp_app_password.replace(/\s+/g, '')}`).toString('base64')
    : Buffer.from(`${tienda.wc_consumer_key}:${tienda.wc_consumer_secret}`).toString('base64');

  const wpHeaders = {
    'Authorization': `Basic ${mediaAuth}`,
    'User-Agent': 'SyncTiendaVirtual/1.0',
  };

  const idsToDelete = new Set<number>();

  // 1A. Buscar en WordPress Media Library todos los archivos con "Subido a" = este producto
  const mediaListRes = await fetch(
    `${tienda.wc_url}/wp-json/wp/v2/media?parent=${woocommerce_id}&per_page=100&_=${Date.now()}`,
    {
      method: 'GET',
      headers: {
        ...wpHeaders,
        'Cache-Control': 'no-cache',
      },
      signal: AbortSignal.timeout(45_000),
    }
  );

  if (mediaListRes.ok) {
    const mediaList = await mediaListRes.json();
    if (Array.isArray(mediaList)) {
      for (const item of mediaList) {
        const id = Number(item?.id);
        if (Number.isInteger(id) && id > 0) idsToDelete.add(id);
      }
    }
  }

  // 1B. También leer las imágenes asignadas en WooCommerce por si alguna no tiene post_parent
  const currentProductRes = await fetch(
    `${getBaseUrl(tienda)}/products/${woocommerce_id}?_=${Date.now()}`,
    {
      method: 'GET',
      headers: {
        ...getHeaders(tienda),
        'User-Agent': 'SyncTiendaVirtual/1.0',
        'Cache-Control': 'no-cache',
      },
      signal: AbortSignal.timeout(45_000),
    }
  );

  if (currentProductRes.ok) {
    const currentProduct = await currentProductRes.json();
    if (Array.isArray(currentProduct.images)) {
      for (const img of currentProduct.images) {
        const id = Number(img?.id);
        if (Number.isInteger(id) && id > 0) idsToDelete.add(id);
      }
    }
  }

  // 2. Desvincular y eliminar permanentemente las imágenes anteriores ANTES de subir la nueva
  if (idsToDelete.size > 0) {
    await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
      method: 'PUT',
      headers: {
        ...getHeaders(tienda),
        'User-Agent': 'SyncTiendaVirtual/1.0',
      },
      body: JSON.stringify({ images: [] }),
      signal: AbortSignal.timeout(45_000),
    });

    for (const oldId of idsToDelete) {
      try {
        let delRes = await fetch(`${tienda.wc_url}/wp-json/wp/v2/media/${oldId}?force=true`, {
          method: 'DELETE',
          headers: wpHeaders,
          signal: AbortSignal.timeout(30_000),
        });

        // Fallback compatible con LiteSpeed/ModSecurity en Hostinger
        if (delRes.status === 403 || delRes.status === 405) {
          delRes = await fetch(`${tienda.wc_url}/wp-json/wp/v2/media/${oldId}`, {
            method: 'POST',
            headers: {
              ...wpHeaders,
              'Content-Type': 'application/json',
              'X-HTTP-Method-Override': 'DELETE',
            },
            body: JSON.stringify({ force: true }),
            signal: AbortSignal.timeout(30_000),
          });
        }

        if (delRes.ok) {
          console.log(`[ImageWatcher][${tienda.nombre}] Media anterior ${oldId} eliminada de WP.`);
        } else {
          const errBody = await delRes.text();
          console.warn(`[ImageWatcher][${tienda.nombre}] Falló borrado de media ${oldId} (${delRes.status}): ${errBody}`);
        }
      } catch (err) {
        console.warn(`[ImageWatcher][${tienda.nombre}] Error de red borrando media ${oldId}:`, err);
      }
    }
  }

  // 3. Subir la nueva imagen (ya con el nombre de archivo libre, sin "-1")
  const mediaRes = await fetch(`${tienda.wc_url}/wp-json/wp/v2/media`, {
    method: 'POST',
    headers: {
      ...wpHeaders,
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Content-Type': mimeType,
    },
    body: Buffer.from(base64, 'base64'),
    signal: AbortSignal.timeout(45_000),
  });

  if (!mediaRes.ok) {
    const err = await mediaRes.text();
    throw new Error(`WP uploadMedia error: ${mediaRes.status} - ${err}`);
  }

  const media = await mediaRes.json();

  // 4. Asignar la imagen nueva al producto en WooCommerce
  const productRes = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: {
      ...getHeaders(tienda),
      'User-Agent': 'SyncTiendaVirtual/1.0',
    },
    body: JSON.stringify({
      images: [{ id: media.id }],
    }),
    signal: AbortSignal.timeout(45_000),
  });

  if (!productRes.ok) {
    const err = await productRes.text();
    throw new Error(`WC updateProductImage error: ${productRes.status} - ${err}`);
  }
}
export async function getProductBySku(tienda: Tienda, sku: string): Promise<WCProduct | null> {
  const cleanSku = sku.trim();
  const res = await fetch(
    `${getBaseUrl(tienda)}/products?sku=${encodeURIComponent(cleanSku)}`,
    { headers: getHeaders(tienda) }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC getProductBySku error: ${res.status} - ${err}`);
  }

  const products: WCProduct[] = await res.json();
  if (products.length > 0) return products[0];

  // Si no está en publicados/borradores, buscar también en la papelera (trash)
  const trashRes = await fetch(
    `${getBaseUrl(tienda)}/products?sku=${encodeURIComponent(cleanSku)}&status=trash`,
    { headers: getHeaders(tienda) }
  );

  if (trashRes.ok) {
    const trashed: WCProduct[] = await trashRes.json();
    if (trashed.length > 0) return trashed[0];
  }

  return null;
}