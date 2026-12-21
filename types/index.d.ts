export type Modo = 'auto' | 'haiku' | 'opus' | 'off'
export type Consumo = { pasos: number; input: number; output: number; cacheLeido: number; cacheEscrito: number; usd: number }
export type Stats = {
  // Turnos del bucle principal según el modelo que de verdad respondió.
  turnosHaiku: number
  turnosSesion: number
  turnosEscalados: number
  // Veces que se le pidió a Haiku clasificar un mensaje dudoso (no entran en los tokens de abajo).
  clasificaciones: number
  // Diferencia estimada entre lo que habría costado el turno en el modelo de la sesión y en Haiku.
  ahorroEstimadoUsd: number
  haiku: Consumo
  sesion: Consumo
}

declare module 'claude-code' {
  interface PluginState {
    'ruteo-modelo': { modo: Shaped<Modo>; stats: Shaped<Stats> }
  }
}
