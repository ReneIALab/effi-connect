import { createClient, exigirModulo } from "@/lib/supabase/server";
import { leerFiltros } from "@/lib/filtros";
import { infoCuenta } from "@/lib/paises";
import { Encabezado } from "@/components/encabezado";
import { Despachos } from "@/components/despachos";
import type { Tablero } from "@/lib/despachos";

// 📦 Despachos por bodega: remisiones sin guía, la bodega que debe despacharlas y el botón para generar la guía.
export default async function DespachosPage({ searchParams }: PageProps<"/despachos">) {
  const u = await exigirModulo("automatizacion");
  const f = leerFiltros(await searchParams);
  const cuenta = f.cuentas?.[0] ?? "TIENDA_CO";
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("despachos_tablero", { p_cuenta: cuenta });
  const pais = infoCuenta(cuenta);
  const tablero: Tablero = (data as Tablero | null) ?? { config: null, remisiones: [], stock: [] };

  return (
    <>
      <Encabezado
        titulo="📦 Despachos"
        subtitulo={`${pais.bandera} ${pais.nombre} · cada remisión sale de la bodega del departamento del cliente que tenga todos los productos.`}
        f={f}
        conFechas={false}
      />
      {error && <p className="text-sm text-red mb-4">{error.message}</p>}
      <Despachos key={cuenta} cuenta={cuenta} inicial={tablero} esOwner={u.rol === "owner"} />
    </>
  );
}
