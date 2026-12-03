import { describe, expect, it } from "vitest";
import { bodegasActivas, indiceStock, sugerir, type Reglas } from "../src/lib/despachos";
import { aprender, cuerpoGuia, inventarioDeCsv, numero } from "../../../supabase/functions/despachos/logica.ts";

// Datos inventados: tres bodegas (norte, sur, centro) y dos departamentos.
const reglas: Reglas = {
  bodegas: {
    "10": { nombre: "Bodega Tienda Norte", columna: "NORTE", guias: 300 },
    "11": { nombre: "Bodega Tienda Sur", columna: "SUR", guias: 100 },
    "12": { nombre: "Bodega Tienda Centro", columna: "CENTRO", guias: 500 },
    "1": { nombre: "Oficina", columna: null, guias: 5 },
  },
  provincias: { "500": ["10", "12"], "600": ["11"] },
  transportes: {
    "7": { nombre: "RAPIDO | CON RECAUDO", t_servicio: 1, t_forma_pago: 1, recaudo: true, guias: 50 },
    "8": { nombre: "RAPIDO | SIN RECAUDO", t_servicio: 1, t_forma_pago: 1, recaudo: false, guias: 90 },
    "9": { nombre: "COORDINADORA | SIN RECAUDO", t_servicio: 3, t_forma_pago: 1, recaudo: false, guias: 20 },
  },
  preferidas: { "10": { con: "7", sin: "9" }, "11": { con: "7", sin: "8" }, "12": { con: "7", sin: "8" } },
};
const idx = indiceStock([
  { bodega: "NORTE", articulo: 1, nombre: "Crema", stock: 5 },
  { bodega: "NORTE", articulo: 2, nombre: "Aceite", stock: 0 },
  { bodega: "SUR", articulo: 1, nombre: "Crema", stock: 0 },
  { bodega: "SUR", articulo: 2, nombre: "Aceite", stock: 0 },
  { bodega: "CENTRO", articulo: 1, nombre: "Crema", stock: 9 },
  { bodega: "CENTRO", articulo: 2, nombre: "Aceite", stock: 3 },
]);
const linea = (articulo: number, descripcion: string, cantidad = 1) => ({ articulo, descripcion, cantidad });

describe("despachos: bodega sugerida", () => {
  it("solo cuenta como bodega a los remitentes con columna en la hoja", () => {
    expect(bodegasActivas(reglas).map((b) => b.remitente)).toEqual(["12", "10", "11"]);
    expect(bodegasActivas(reglas).find((b) => b.remitente === "10")!.nombre).toBe("Norte");
  });

  it("elige la bodega del departamento si tiene todo (el flete y lo que no está en la hoja no cuentan)", () => {
    const s = sugerir({ provincia: 500, nombre_provincia: "Depto A", pdte_cobro: 0, detalles: [linea(1, "Crema"), linea(27, "FLETE- Effi"), linea(99, "Kit")] }, reglas, idx);
    expect(s.remitente).toBe("10");
    expect(s.completa).toBe(true);
    expect(s.sinHoja.map((l) => l.articulo)).toEqual([99]);
    expect(s.transportadora).toBe("9");
  });

  it("si a la del departamento le falta algo, pasa a la siguiente que tenga todo", () => {
    const s = sugerir({ provincia: 500, nombre_provincia: "Depto A", pdte_cobro: 20000, detalles: [linea(1, "Crema"), linea(2, "Aceite")] }, reglas, idx);
    expect(s.remitente).toBe("12");
    expect(s.motivo).toContain("Norte no tiene Aceite");
    expect(s.transportadora).toBe("7");
  });

  it("suma las líneas repetidas del mismo producto", () => {
    const s = sugerir({ provincia: 500, nombre_provincia: "Depto A", pdte_cobro: 0, detalles: [linea(1, "Crema", 3), linea(1, "Crema", 3)] }, reglas, idx);
    expect(s.remitente).toBe("12");
  });

  it("si ninguna tiene todo, deja la del departamento con aviso", () => {
    const s = sugerir({ provincia: 600, nombre_provincia: "Depto B", pdte_cobro: 0, detalles: [linea(2, "Aceite", 10)] }, reglas, idx);
    expect(s.remitente).toBe("11");
    expect(s.completa).toBe(false);
    expect(s.motivo).toContain("Ninguna bodega tiene todo");
  });

  it("sin reglas no sugiere nada", () => {
    expect(sugerir({ provincia: 500, nombre_provincia: null, pdte_cobro: 0, detalles: [] }, null, idx).remitente).toBeNull();
  });
});

describe("despachos: hoja de inventario", () => {
  it("lee el CSV publicado: encabezado con ID, nombre y una columna por bodega", () => {
    const csv = [
      ',,MOV NORTE,MOV SUR',
      ',ID,ARTICULOS,NORTE,B/SUR,CENTRO',
      ',1,"Crema, 50 ml",1.234,0,-2',
      ',x,Total,,,',
      ',2,Aceite,7,,3',
    ].join('\r\n');
    const inv = inventarioDeCsv(csv);
    expect(inv.bodegas).toEqual(["NORTE", "B SUR", "CENTRO"]);
    expect(inv.filas.filter((f) => f.articulo === 1)).toEqual([
      { bodega: "NORTE", articulo: 1, nombre: "Crema, 50 ml", stock: 1234 },
      { bodega: "B SUR", articulo: 1, nombre: "Crema, 50 ml", stock: 0 },
      { bodega: "CENTRO", articulo: 1, nombre: "Crema, 50 ml", stock: -2 },
    ]);
    expect(inv.filas).toHaveLength(6);
  });

  it("sin columna ID avisa", () => {
    expect(() => inventarioDeCsv("a,b\n1,2")).toThrow(/ID/);
  });

  it("entiende números con miles y decimales", () => {
    expect(numero("12")).toBe(12);
    expect(numero("1.500")).toBe(1500);
    expect(numero("2,5")).toBe(2.5);
    expect(numero("")).toBe(0);
  });
});

describe("despachos: reglas aprendidas de las guías", () => {
  const g = (remitente: string, nombre: string, prov: string, transp: string, recaudo = 0) => ({
    remitente, nombre_remitente: nombre, provincia_destinatario: prov, transportadora: transp,
    nombre_transportadora: `T${transp}`, id_t_servicio: "3", t_forma_pago: "1", recaudo: String(recaudo), valor_recaudo: recaudo ? "1000" : null, vigente: "1",
  });
  it("une remitentes con columnas, ordena bodegas por departamento y elige transportadora con y sin recaudo", () => {
    const r = aprender([
      g("10", "Bodega Tienda Norte.", "500", "8"), g("10", "Bodega Tienda Norte.", "500", "8"), g("12", "Bodega Centro", "500", "8"),
      g("10", "Bodega Tienda Norte.", "600", "7", 1), g("1", "Oficina", "500", "8"),
    ], ["NORTE", "CENTRO"]);
    expect(r.bodegas["10"]).toMatchObject({ columna: "NORTE", guias: 3 });
    expect(r.bodegas["1"].columna).toBeNull();
    expect(r.provincias["500"]).toEqual(["10", "12", "1"]);
    expect(r.transportes["7"].recaudo).toBe(true);
    expect(r.preferidas["10"]).toEqual({ con: "7", sin: "8" });
  });

  it("arma la guía con el remitente elegido y medidas para Coordinadora", () => {
    const cuerpo = cuerpoGuia(
      { sucursal: 1, id: 55, envio_intento: 2, centro_costos: 1, cliente_codigo: "900", pais: 47, provincia: 500, ciudad: 77, direccion: "Calle 1" },
      reglas, 10, 9,
    );
    expect(cuerpo).toMatchObject({ idempotency_key: "ec-desp-1-55-2", remitente: [10], transportadora: 9, t_servicio: 3, id_ref: [55], alto: 1 });
  });
});
