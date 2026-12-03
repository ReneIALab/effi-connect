// 📦 Despachos: qué bodega despacha cada remisión y con qué transportadora (lógica pura, con pruebas).
//
// Reglas (aprendidas por la función `despachos` de las guías recientes de la cuenta):
// 1. Primero la bodega que más despacha al departamento del cliente; luego las demás, de la que más guías hace a la que menos.
// 2. Se elige la primera que tenga TODOS los productos (según la hoja de inventario de la bodega).
//    Los productos que no están en la hoja (flete, combos…) no se revisan.
// 3. Si ninguna tiene todo, queda la del paso 1 con aviso de lo que falta.
// 4. Transportadora: la que más usa esa bodega, con recaudo si la remisión tiene saldo por cobrar.

export type Bodega = { nombre: string; columna: string | null; guias: number };
export type Transporte = { nombre: string; t_servicio: number; t_forma_pago: number; recaudo: boolean; guias: number };
export type Reglas = {
  bodegas: Record<string, Bodega>;
  provincias: Record<string, string[]>;
  transportes: Record<string, Transporte>;
  preferidas: Record<string, { con: string | null; sin: string | null }>;
  guias_vistas?: number;
};
export type Linea = { articulo: number; descripcion: string; cantidad: number };
export type StockFila = { bodega: string; articulo: number; nombre: string | null; stock: number };
export type Envio = {
  estado: "generando" | "hecha" | "error"; remitente: number | null; transportadora: number | null; guia: string | null;
  url: string | null; mensaje: string | null; por: string | null; en: string;
};
export type Remision = {
  sucursal: number; id: number; fecha: string; cliente: string | null; telefono: string | null; provincia: number | null;
  nombre_provincia: string | null; nombre_ciudad: string | null; direccion: string | null; total: number;
  pdte_cobro: number | null; pedido: string | null; detalles: Linea[]; guia: string | null; envio: Envio | null;
};
export type Tablero = {
  config: {
    url_inventario: string | null; inventario_en: string | null; inventario_error: string | null; reglas: Reglas | null;
    reglas_en: string | null; remisiones_en: string | null; remisiones_error: string | null;
  } | null;
  remisiones: Remision[];
  stock: StockFila[];
};

export type BodegaActiva = { remitente: string; nombre: string; columna: string; guias: number };
export type Sugerencia = {
  remitente: string | null;
  completa: boolean;                  // la bodega elegida tiene todos los productos
  motivo: string;
  faltan: Record<string, Linea[]>;    // por bodega: productos que no alcanzan
  sinHoja: Linea[];                   // productos que no están en la hoja
  transportadora: string | null;
};

// Las bodegas con columna en la hoja, de la que más guías hace a la que menos.
export function bodegasActivas(reglas: Reglas | null): BodegaActiva[] {
  if (!reglas) return [];
  return Object.entries(reglas.bodegas)
    .filter(([, b]) => b.columna)
    .map(([remitente, b]) => ({ remitente, nombre: corto(b.nombre, b.columna!), columna: b.columna!, guias: b.guias }))
    .sort((a, b) => b.guias - a.guias);
}

// "Bodega René Chardon Medellín." + columna MEDELLIN → "Medellín" (el nombre con tildes tal como está en Effi).
function corto(nombre: string, columna: string) {
  const palabras = nombre.replace(/[.,]+$/, "").split(/\s+/);
  const sinTilde = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
  const i = palabras.findIndex((p) => sinTilde(p) === columna.split(" ")[0]);
  return i >= 0 ? palabras.slice(i).join(" ") : columna.charAt(0) + columna.slice(1).toLowerCase();
}

export type IndiceStock = Map<number, Map<string, number>>;
export function indiceStock(stock: StockFila[]): IndiceStock {
  const m: IndiceStock = new Map();
  for (const s of stock) {
    const b = m.get(s.articulo) ?? new Map<string, number>();
    b.set(s.bodega, Number(s.stock));
    m.set(s.articulo, b);
  }
  return m;
}

const esFlete = (l: Linea) => /\bFLETE\b/i.test(l.descripcion ?? "");

// Unidades por artículo (una remisión puede repetir un artículo en varias líneas).
function porArticulo(lineas: Linea[]) {
  const m = new Map<number, Linea>();
  for (const l of lineas) {
    const a = m.get(l.articulo);
    m.set(l.articulo, a ? { ...a, cantidad: a.cantidad + Number(l.cantidad) } : { ...l, cantidad: Number(l.cantidad) });
  }
  return [...m.values()];
}

export function transportadoraPara(reglas: Reglas, remitente: string, conRecaudo: boolean): string | null {
  const pref = reglas.preferidas[remitente]?.[conRecaudo ? "con" : "sin"];
  if (pref && reglas.transportes[pref]) return pref;
  const otras = Object.entries(reglas.transportes).filter(([, t]) => t.recaudo === conRecaudo).sort((a, b) => b[1].guias - a[1].guias);
  return otras[0]?.[0] ?? null;
}

export function sugerir(r: Pick<Remision, "provincia" | "nombre_provincia" | "detalles" | "pdte_cobro">, reglas: Reglas | null, idx: IndiceStock): Sugerencia {
  const bodegas = bodegasActivas(reglas);
  const vacia: Sugerencia = { remitente: null, completa: false, motivo: "Aún no hay bodegas: falta la hoja de inventario o las guías para aprender", faltan: {}, sinHoja: [], transportadora: null };
  if (!reglas || !bodegas.length) return vacia;
  const lineas = porArticulo((r.detalles ?? []).filter((l) => !esFlete(l)));
  const sinHoja = lineas.filter((l) => !idx.has(l.articulo));
  const conHoja = lineas.filter((l) => idx.has(l.articulo));

  const deProv = (reglas.provincias[String(r.provincia)] ?? []).filter((x) => bodegas.some((b) => b.remitente === x));
  const orden = [...deProv, ...bodegas.map((b) => b.remitente).filter((x) => !deProv.includes(x))];
  const faltan: Record<string, Linea[]> = {};
  for (const rem of orden) {
    const col = bodegas.find((b) => b.remitente === rem)!.columna;
    faltan[rem] = conHoja.filter((l) => (idx.get(l.articulo)?.get(col) ?? 0) < l.cantidad);
  }
  const nombre = (rem: string) => bodegas.find((b) => b.remitente === rem)!.nombre;
  const depto = r.nombre_provincia ?? "ese departamento";
  const primera = orden[0]!;
  const conTodo = orden.find((rem) => faltan[rem]!.length === 0);
  const conRecaudo = Number(r.pdte_cobro ?? 0) > 0;

  let remitente: string, motivo: string;
  if (conTodo === primera) {
    remitente = primera;
    motivo = deProv.length ? `${nombre(primera)} es la bodega que despacha a ${depto} y tiene todo` : `${nombre(primera)} tiene todo`;
  } else if (conTodo) {
    remitente = conTodo;
    motivo = `${nombre(primera)} no tiene ${faltan[primera]!.map((l) => l.descripcion).join(", ")}. ${nombre(conTodo)} sí tiene todo`;
  } else {
    remitente = primera;
    motivo = `Ninguna bodega tiene todo. En ${nombre(primera)} falta ${faltan[primera]!.map((l) => l.descripcion).join(", ")}`;
  }
  return { remitente, completa: !!conTodo, motivo, faltan, sinHoja, transportadora: transportadoraPara(reglas, remitente, conRecaudo) };
}
