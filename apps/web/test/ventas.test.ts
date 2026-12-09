import { describe, expect, it } from "vitest";
import { csvArticulos, csvVentas, filtrarVentas, type Venta } from "../src/lib/ventas";

const v: Venta[] = [
  { sucursal: 1, id: 701, fecha: "2026-12-08T15:00:00Z", cliente: "Ana; Pérez", ciudad: "Cali", pedido: "#EC1", vendedor: null, tienda: "René Chardon Shopify - Effi", quien: "Shopify", total: 1000, unidades: 3,
    bruto: 700, descuento: 50, iva: 150, flete_cobrado: 200, flete: 250, flete_asumido: 50, devolucion: 0,
    lineas: [{ articulo: 235, descripcion: "Combo Full", cantidad: 1, combo: true }, { articulo: 3, descripcion: "Crema", cantidad: 2, combo: false }] },
  { sucursal: 1, id: 702, fecha: "2026-12-08T16:00:00Z", cliente: "Luis", ciudad: "Bogotá", pedido: null, vendedor: "Laura Salazar", tienda: null, quien: "Laura Salazar", total: 500, unidades: 0, lineas: [] },
];

describe("ventas por artículo", () => {
  it("CSV de ventas: una fila por artículo, con ; y comillas donde hace falta", () => {
    const filas = csvVentas(v, () => "08 dic").replace(/^﻿/, "").split("\r\n");
    expect(filas).toHaveLength(4);
    expect(filas[1]).toBe('701;08 dic;#EC1;Shopify;"Ana; Pérez";Cali;1000;700;50;150;200;250;50;0;3;235;Combo Full;1;Combo');
    expect(filas[2]).toMatch(/;3;Crema;2;Individual$/);
    expect(filas[3]).toBe("702;08 dic;;Laura Salazar;Luis;Bogotá;500;;;;;;;;0;;;;");
  });

  it("CSV de artículos", () => {
    expect(csvArticulos([{ articulo: 3, descripcion: "Crema", combo: false, tipo: null, unidades: 5, ventas: 2 }]).split("\r\n")[1]).toBe("3;Crema;Individual;5;2");
  });

  it("buscar por artículo, ítem o cliente", () => {
    expect(filtrarVentas(v, "crema").map((x) => x.id)).toEqual([701]);
    expect(filtrarVentas(v, "235").map((x) => x.id)).toEqual([701]);
    expect(filtrarVentas(v, "luis").map((x) => x.id)).toEqual([702]);
    expect(filtrarVentas(v, "laura").map((x) => x.id)).toEqual([702]);
    expect(filtrarVentas(v, " ")).toHaveLength(2);
  });
});
