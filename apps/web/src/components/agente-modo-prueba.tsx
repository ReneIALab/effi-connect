"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// Países donde el agente todavía no crea en Effi: el dueño puede encenderlo en modo Manual (solo muestra lo que haría,
// sin crear nada) o volverlo a dejar en prueba.
export function ModoPrueba({ cuenta, encendido }: { cuenta: string; encendido: boolean }) {
  const router = useRouter();
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cambiar() {
    setGuardando(true); setError(null);
    const { error: e } = await createClient().rpc("auto_cambiar_modo", { p_cuenta: cuenta, p_modo: encendido ? "vigilar" : "simular" });
    setGuardando(false);
    if (e) setError(e.message); else router.refresh();
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <button onClick={cambiar} disabled={guardando}
        className={encendido
          ? "rounded-full border border-line px-4 py-2 text-sm font-semibold hover:bg-tint/5 disabled:opacity-50"
          : "rounded-full bg-blue px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"}>
        {guardando ? "Guardando…" : encendido ? "Apagar modo Manual" : "Encender modo Manual"}
      </button>
      {!encendido && <span className="text-xs text-muted">Solo muestra lo que haría. No crea nada en Effi.</span>}
      {error && <span className="text-xs text-red">{error}</span>}
    </div>
  );
}
