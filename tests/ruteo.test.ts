import { expect, test } from 'claude-code/testing'

async function correr($: any, on: any, texto: string, pasos = 1, mensajes = 2) {
  const modelos: string[] = []
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  ;(on as any)('turn.step', async function* (_: any, e: any) {
    modelos.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] }
  })
  on('turn.complete', () => ({ text: '' }))
  on('model.classify', () => ({ value: 'complex' }))
  on('ui.status', () => ({ value: undefined }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  if (texto.startsWith('!')) {
    await ($ as any).prompt.submit({ text: texto })
    texto = texto.replace(/^!\w\s+/, '')
  }
  const t = { turnId: 't1' }
  await $.turn.start({ text: texto, turnId: 't1' })
  for (let i = 0; i < pasos; i++) {
    for await (const _ of $.turn.step({ turnId: t.turnId, index: i, model: 'opus', messageCount: mensajes })) { /* */ }
  }
  return modelos
}

test('una pregunta corta va a Haiku', async ($, on) => {
  expect(await correr($, on, '¿Qué hora es en Tokio?')).toEqual(['haiku'])
})

test('una tarea de código se queda en el modelo de la sesión', async ($, on) => {
  expect(await correr($, on, 'Refactoriza src/app.ts para separar la lógica de red')).toEqual(['opus'])
})

test('un turno de Haiku que se alarga escala', async ($, on) => {
  expect(await correr($, on, '¿Qué es un mutex?', 5)).toEqual(['haiku', 'haiku', 'haiku', 'opus', 'opus'])
})

test('las palabras conjugadas cuentan como tarea pesada', async ($, on) => {
  expect(await correr($, on, 'Avísame cuando termine la comparación')).toEqual(['opus'])
})

test('refactorizar en infinitivo se queda en el modelo de la sesión', async ($, on) => {
  expect(await correr($, on, 'Hay que refactorizar el panel')).toEqual(['opus'])
})

test('"arreglos" como sustantivo no cuenta como tarea pesada', async ($, on) => {
  expect(await correr($, on, '¿Cuánto duran los arreglos florales?')).toEqual(['haiku'])
})

test('"comparadas" como adjetivo no cuenta como tarea pesada', async ($, on) => {
  expect(await correr($, on, '¿Qué ciudad es más cara, comparadas Lima y Quito?')).toEqual(['haiku'])
})

test('"revista" como sustantivo no cuenta como tarea pesada', async ($, on) => {
  expect(await correr($, on, '¿Qué es una revista científica?')).toEqual(['haiku'])
})

test('"migraña" como sustantivo no cuenta como tarea pesada', async ($, on) => {
  expect(await correr($, on, '¿Qué causa la migraña?')).toEqual(['haiku'])
})

for (const texto of ['Revisa el panel', 'Haz una revisión del menú', 'Haz la migración a Postgres', 'Hay que migrar la base de datos', 'Arregla el filtro','Arréglalo por favor', 'Hay que arreglar el panel', 'Quiero que arregles el menú', 'Compara las dos opciones', 'Compáralos', 'Hay que comparar precios', 'Haz una comparación']) {
  test(`el verbo de tarea sigue contando como pesado: ${texto}`, async ($, on) => {
    expect(await correr($, on, texto)).toEqual(['opus'])
  })
}

test('en una conversación larga una pregunta corta no cambia de modelo', async ($, on) => {
  expect(await correr($, on, '¿Qué hora es en Tokio?', 1, 40)).toEqual(['opus'])
})

test('con !h se respeta Haiku aunque la conversación sea larga', async ($, on) => {
  expect(await correr($, on, '!h ¿Qué hora es en Tokio?', 1, 40)).toEqual(['haiku'])
})

test('se clasifica lo que se escribió aunque el turno traiga contexto añadido', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  ;(on as any)('turn.step', async function* (_: any, e: any) {
    vistos.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] }
  })
  on('ui.status', () => ({ value: undefined }))
  const vistos: string[] = []
  await ($ as any).prompt.submit({ text: 'que hora es en londres?' })
  await ($ as any).turn.start({ text: 'que hora es en londres?\n<contexto> C:/Users/x/AppData/Local/archivo.md </contexto>', turnId: 't9' })
  for await (const _ of ($ as any).turn.step({ turnId: 't9', index: 0, model: 'opus', messageCount: 2 })) { /* */ }
  expect(vistos).toEqual(['haiku'])
})

test('los avisos ocultos de la app no cuentan como parte del mensaje', async ($, on) => {
  const aviso = '<system-reminder>\\nTu carpeta es C:/Users/x/AppData/Local/Claude-Data/scratch/abc. ' + 'texto '.repeat(600) + '\\n</system-reminder>\\n\\n'
  expect(await correr($, on, aviso + 'que hora es en singapur')).toEqual(['haiku'])
})

test('un aviso enviado por separado no tapa lo que se escribió', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  const vistos: string[] = []
  ;(on as any)('turn.step', async function* (_: any, e: any) {
    vistos.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] }
  })
  on('ui.status', () => ({ value: undefined }))
  await ($ as any).prompt.submit({ text: 'que hora es en singapur' })
  await ($ as any).prompt.submit({ text: '<system-reminder>ruta C:/Users/x/AppData/archivo.md</system-reminder>' })
  await ($ as any).turn.start({ text: '', turnId: 't8' })
  for await (const _ of ($ as any).turn.step({ turnId: 't8', index: 0, model: 'opus', messageCount: 2 })) { /* */ }
  expect(vistos).toEqual(['haiku'])
})

// ---- Medidor de contexto y memoria de sesión ----

const AHORA = Date.UTC(2026, 11, 19, 15, 30)
const MIN = 60_000

function motor(on: any, opciones: { tokens: number; memoria?: string; notas?: string; cacheVenceEn?: number; ttl?: '5m' | '1h'; headless?: boolean; respuesta?: string; compactar?: () => Promise<unknown> }) {
  const registro = { clasificaciones: 0, modelos: [] as string[], enviados: [] as string[], comandos: [] as string[], herramientas: [] as any[], compactaciones: [] as string[], escrituras: [] as { path: string; text: string }[], estado: [] as string[], avisos: [] as string[] }
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: opciones.tokens, window: 1_000_000 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 42 }],
      promptCache:
        opciones.cacheVenceEn === undefined
          ? undefined
          : { isWarm: true, expiresAt: AHORA + opciones.cacheVenceEn, ttl: opciones.ttl ?? '1h' },
    },
  }))
  on('fs.read', (_: any, e: any) => {
    const valor = String(e.path).endsWith('memoria-notas.md') ? opciones.notas : opciones.memoria
    return valor === undefined ? { deny: 'ENOENT' } : { value: valor }
  })
  on('fs.write', (_: any, e: any) => {
    registro.escrituras.push({ path: e.path, text: e.content ?? e.text ?? e.data })
    return { value: { version: 1 } }
  })
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'Implementa el filtro del panel', toolUses: [] },
      ...(opciones.respuesta === undefined ? [] : [{ role: 'assistant', text: opciones.respuesta, toolUses: [] }]),
      // El motor puede dejar filas sin texto o de comandos después de la respuesta.
      { role: 'user', text: '<command-name>/model</command-name>', toolUses: [] },
    ],
  }))
  on('clock.now', () => ({ value: AHORA }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('model.classify', () => {
    registro.clasificaciones++
    return { value: 'simple' }
  })
  on('ui.status', (_: any, e: any) => {
    registro.estado.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', (_: any, e: any) => {
    registro.avisos.push(e.text)
    return { value: undefined }
  })
  // Como el motor en una sesión headless (nube, apps, -p): rechaza $.session.compact, pero /compact corre.
  on('command.run', { command: 'compact' }, async () => {
    registro.comandos.push('compact')
    await opciones.compactar?.()
    return {}
  })
  on('session.compact', (_: any, e: any) => {
    if (opciones.headless && e.trigger !== 'manual') throw new Error('not available in a headless (-p / SDK) session yet')
    registro.compactaciones.push(e.instructions ?? '')
    return { messages: [{ role: 'user', text: 'RESUMEN: el panel usa datos/jugadores.json', toolUses: [] }], tokensBefore: opciones.tokens, tokensAfter: 12_000 }
  })
  on('prompt.submit', (_: any, e: any) => {
    if (e.origin?.kind === 'plugin') registro.enviados.push(e.text)
    return { text: e.text }
  })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: { stdout: 'ok' } }))
  on('tool.register', (_: any, e: any) => {
    registro.herramientas.push(e)
    return { value: { tool: 'mcp__ruteo-modelo__' + e.name } }
  })
  on('command.register', () => ({ value: { command: 'ruteo' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  ;(on as any)('turn.step', async function* (_: any, e: any) {
    registro.modelos.push(e.model)
    const model = e.model === 'haiku' ? 'claude-haiku-5-5' : 'claude-opus-5-5'
    const usage = { model, input_tokens: 200, output_tokens: 500, cache_read_input_tokens: opciones.tokens - 200, cache_creation_input_tokens: 0 }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  return registro
}

async function turno($: any, texto: string, id: string) {
  await $.prompt.submit({ text: texto })
  await $.turn.start({ text: texto, turnId: id })
  for await (const _ of $.turn.step({ turnId: id, index: 0, model: 'opus', messageCount: 50 })) { /* */ }
  await $.turn.complete({ turnId: id, reason: 'answer', answer: '', durationMs: 1, isAborted: false })
}

test('un turno interrumpido no compacta', async ($, on) => {
  const r = motor(on, { tokens: 180_000 })
  await ($ as any).turn.start({ text: 'sigue', turnId: 't5' })
  await ($ as any).turn.complete({ turnId: 't5', reason: 'aborted', answer: '', durationMs: 1, isAborted: true })
  expect(r.compactaciones).toEqual([])
})

test('la barra muestra el contexto y el límite de 5 horas', async ($, on) => {
  const r = motor(on, { tokens: 82_000 })
  await turno($, 'Implementa el filtro del panel', 't1')
  expect(r.estado.at(-1)).toContain('ctx 82k · 5h 42%')
  expect(r.compactaciones).toEqual([])
})

test('pasado el umbral, se compacta al terminar el turno y se guarda la memoria', async ($, on) => {
  const r = motor(on, { tokens: 180_000 })
  await turno($, 'Implementa el filtro del panel', 't1')
  expect(r.compactaciones.length).toBe(1)
  expect(r.avisos).toEqual(['Contexto en 180k tokens: guardando memoria y compactando…'])
  expect(r.compactaciones[0]).toContain('memoria de trabajo')
  expect(r.escrituras[0]?.path).toMatch(/[\\/].claude[\\/]memoria-sesion.md$/)
  expect(r.escrituras[0]?.text).toContain('RESUMEN: el panel usa datos/jugadores.json')
})

// La compactación por comando corre después de que el hook de turn.complete termina.
const manual = ($: any) => () => $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'Implementa el filtro', toolUses: [] }] })
const asentar = async ($: any) => {
  for (let i = 0; i < 30; i++) await $.command.run({ command: 'ruteo', args: 'memoria' })
}

test('en una sesión headless, donde $.session.compact se rechaza, se compacta con /compact', async ($, on) => {
  const r = motor(on, { tokens: 180_000, headless: true, compactar: manual($) })
  await turno($, 'Implementa el filtro del panel', 't1')
  await asentar($)
  expect(r.comandos).toEqual(['compact'])
  expect(r.compactaciones.length).toBe(1)
  expect(r.compactaciones[0]).toContain('memoria de trabajo')
  expect(r.escrituras[0]?.text).toContain('RESUMEN: el panel usa datos/jugadores.json')
  expect(r.enviados).toEqual([])
})

test('en una sesión headless, tras la pausa por contexto la tarea sigue sola', async ($, on) => {
  const r = motor(on, { tokens: 180_000, headless: true, compactar: manual($) })
  await ($ as any).turn.start({ text: 'Revisa todas las pantallas', turnId: 'h1' })
  await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
  await terminar($, 'h1')
  await asentar($)
  expect(r.compactaciones.length).toBe(1)
  expect(r.enviados.length).toBe(1)
  expect(r.enviados[0]).toContain('Continúa la tarea')
})

test('si tampoco se puede con /compact, lo dice con el motivo y no continúa sola', async ($, on) => {
  const r = motor(on, { tokens: 180_000, headless: true })
  await ($ as any).turn.start({ text: 'Revisa todas las pantallas', turnId: 'h2' })
  await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
  await terminar($, 'h2')
  await asentar($)
  expect(r.compactaciones).toEqual([])
  expect(r.enviados).toEqual([])
  expect(r.avisos.at(-1)).toContain('No se pudo compactar')
  const m = await ($ as any).command.run({ command: 'ruteo', args: 'memoria' })
  expect(m.text).toContain('La última compactación automática falló')
})

test('la compactación integra la memoria guardada antes', async ($, on) => {
  const r = motor(on, { tokens: 180_000, memoria: 'Decisión vieja: los colores del club son rojo y negro' })
  await turno($, 'Implementa el filtro del panel', 't1')
  expect(r.compactaciones[0]).toContain('Decisión vieja: los colores del club son rojo y negro')
})

test('con el contexto sobre 100k y el caché de la sesión vivo, una pregunta corta no conviene en Haiku', async ($, on) => {
  const r = motor(on, { tokens: 120_000, cacheVenceEn: 50 * MIN })
  await ($ as any).turn.start({ text: 'que hora es en tokio', turnId: 't3' })
  for await (const _ of ($ as any).turn.step({ turnId: 't3', index: 0, model: 'opus', messageCount: 4 })) { /* */ }
  expect(r.modelos).toEqual(['opus'])
})

test('una sesión nueva recibe la memoria guardada del proyecto', async ($, on) => {
  motor(on, { tokens: 5_000, memoria: 'Estado: el panel de plantilla ya filtra por posición' })
  on('prompt.compose', () => ({ sections: [] }))
  const r = await ($ as any).prompt.compose({ model: 'opus', promptModel: 'opus', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(r.sections.at(-1)?.text).toContain('el panel de plantilla ya filtra por posición')
})

// ---- Notas que Claude decide guardar ----

async function anotar($: any, entrada: Record<string, string>) {
  return $.tool.call({ tool: 'mcp__ruteo-modelo__recordar', ...entrada })
}

test('recordar guarda la nota en el archivo de notas', async ($, on) => {
  const r = motor(on, { tokens: 5_000 })
  const res = await anotar($, { nota: 'Los datos de jugadores salen de datos/jugadores.json', tipo: 'archivo' })
  expect(String(res.result)).toContain('Nota guardada')
  expect(r.escrituras[0]?.path).toMatch(/memoria-notas\.md$/)
  expect(r.escrituras[0]?.text).toContain('- [2026-12-19] (archivo) Los datos de jugadores salen de datos/jugadores.json')
})

test('recordar quita la nota obsoleta que se indica', async ($, on) => {
  const r = motor(on, { tokens: 5_000, notas: '- [2026-12-10] (decision) El panel usa tema claro\n- [2026-12-11] (archivo) Config en config.json\n' })
  const res = await anotar($, { nota: 'El panel usa tema oscuro por pedido de la persona', tipo: 'preferencia', reemplaza: 'tema claro' })
  expect(String(res.result)).toContain('se quitaron 1')
  const texto = r.escrituras[0]?.text ?? ''
  expect(texto).not.toContain('tema claro')
  expect(texto).toContain('Config en config.json')
  expect(texto).toContain('tema oscuro')
})

test('recordar no duplica una nota que ya existe', async ($, on) => {
  const r = motor(on, { tokens: 5_000, notas: '- [2026-12-10] (archivo) Config en config.json\n' })
  const res = await anotar($, { nota: 'Config en config.json', tipo: 'archivo' })
  expect(String(res.result)).toContain('ya estaba')
  expect(r.escrituras).toEqual([])
})

test('las instrucciones llevan la regla de cuándo anotar y las notas guardadas', async ($, on) => {
  motor(on, { tokens: 5_000, notas: '- [2026-12-10] (preferencia) Responder siempre en español\n' })
  on('prompt.compose', () => ({ sections: [] }))
  const r = await ($ as any).prompt.compose({ model: 'opus', promptModel: 'opus', surfaces: [], tools: [], outputStyle: null, traits: [] })
  const texto = r.sections.at(-1)?.text ?? ''
  expect(texto).toContain('Úsala sin que te lo pidan')
  expect(texto).toContain('Responder siempre en español')
})

// ---- Pausas en tareas largas ----

async function terminar($: any, id: string, reason = 'answer') {
  await $.turn.complete({ turnId: id, reason, answer: '', durationMs: 1, isAborted: reason === 'aborted' })
}

test('a mitad de una respuesta sobre el umbral, Claude recibe el aviso una sola vez', async ($, on) => {
  motor(on, { tokens: 180_000 })
  await ($ as any).turn.start({ text: 'Revisa todas las pantallas', turnId: 'p1' })
  const primero = await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
  const segundo = await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
  expect((primero.context ?? []).join(' ')).toContain('[ruteo-modelo] El contexto de la conversación va en 180k tokens')
  expect((primero.context ?? []).join(' ')).toContain('recordar')
  expect(segundo.context ?? []).toEqual([])
})

test('bajo el umbral no hay aviso', async ($, on) => {
  motor(on, { tokens: 90_000 })
  await ($ as any).turn.start({ text: 'Revisa todas las pantallas', turnId: 'p2' })
  const r = await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
  expect(r.context ?? []).toEqual([])
})

test('tras la pausa por contexto se compacta y la tarea sigue sola', async ($, on) => {
  const r = motor(on, { tokens: 180_000 })
  await ($ as any).turn.start({ text: 'Revisa todas las pantallas', turnId: 'p3' })
  await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
  await terminar($, 'p3')
  expect(r.compactaciones.length).toBe(1)
  expect(r.enviados.length).toBe(1)
  expect(r.enviados[0]).toContain('Continúa la tarea')
})

test('una compactación sin pausa no continúa sola', async ($, on) => {
  const r = motor(on, { tokens: 180_000 })
  await ($ as any).turn.start({ text: 'gracias', turnId: 'p4' })
  await terminar($, 'p4')
  expect(r.compactaciones.length).toBe(1)
  expect(r.enviados).toEqual([])
})

test('las continuaciones automáticas se detienen tras 5 seguidas', async ($, on) => {
  const r = motor(on, { tokens: 180_000 })
  for (let i = 0; i < 7; i++) {
    await ($ as any).turn.start({ text: 'sigue', turnId: 'c' + i })
    await ($ as any).tool.call({ tool: 'Bash', command: 'ls' })
    await terminar($, 'c' + i)
  }
  expect(r.enviados.length).toBe(5)
})

test('si una respuesta se corta, la siguiente que termina bien compacta', async ($, on) => {
  const r = motor(on, { tokens: 260_000 })
  await ($ as any).turn.start({ text: 'Revisa todas las pantallas', turnId: 'x1' })
  await terminar($, 'x1', 'error')
  expect(r.compactaciones).toEqual([])
  await ($ as any).turn.start({ text: 'continúa', turnId: 'x2' })
  await terminar($, 'x2')
  expect(r.compactaciones.length).toBe(1)
})

test('la regla de memoria va en la descripción de la herramienta recordar', async ($, on) => {
  const r = motor(on, { tokens: 5_000 })
  await ($ as any).session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const recordar = r.herramientas.find((h: any) => h.name === 'recordar')
  expect(recordar?.description).toContain('Úsala sin que te lo pidan')
  expect(recordar?.description).toContain('cómo se resolvió un error')
})

// ---- Decisión por costo ----

async function pasos($: any, texto: string, id: string, n = 1) {
  await $.prompt.submit({ text: texto })
  await $.turn.start({ text: texto, turnId: id })
  for (let i = 0; i < n; i++) {
    for await (const _ of $.turn.step({ turnId: id, index: i, model: 'opus', messageCount: 10 })) { /* */ }
  }
  await $.turn.complete({ turnId: id, reason: 'answer', answer: '', durationMs: 1, isAborted: false })
}

test('con contexto mediano y caché de la sesión vivo, una pregunta corta conviene en Haiku', async ($, on) => {
  const r = motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN })
  await pasos($, 'que hora es en tokio', 't1')
  expect(r.modelos).toEqual(['haiku'])
})

test('si el caché de la sesión está por vencer, el turno se queda en la sesión para renovarlo', async ($, on) => {
  const r = motor(on, { tokens: 60_000, cacheVenceEn: 5 * MIN })
  await pasos($, 'que hora es en tokio', 't1')
  expect(r.modelos).toEqual(['opus'])
})

test('un mensaje dudoso no se clasifica si Haiku no conviene', async ($, on) => {
  const r = motor(on, { tokens: 150_000, cacheVenceEn: 50 * MIN })
  await pasos($, 'Me gustaría entender mejor cómo funcionan las listas enlazadas frente a los vectores dinámicos en memoria', 't1')
  expect(r.clasificaciones).toBe(0)
  expect(r.modelos).toEqual(['opus'])
})

test('un mensaje dudoso se clasifica cuando Haiku conviene', async ($, on) => {
  const r = motor(on, { tokens: 20_000, cacheVenceEn: 50 * MIN })
  await pasos($, 'Me gustaría entender mejor cómo funcionan las listas enlazadas frente a los vectores dinámicos en memoria', 't1')
  expect(r.clasificaciones).toBe(1)
  expect(r.modelos).toEqual(['haiku'])
})

test('!o en modo auto se respeta y no se reclasifica', async ($, on) => {
  const r = motor(on, { tokens: 20_000, cacheVenceEn: 50 * MIN })
  await pasos($, '!o hola', 't1')
  expect(r.modelos).toEqual(['opus'])
  expect(r.clasificaciones).toBe(0)
})

test('stats cuenta por el modelo que respondió y mide tokens, costo y ahorro', async ($, on) => {
  motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN })
  await pasos($, 'que hora es en tokio', 't1')
  await pasos($, 'que es un mutex', 't2', 5)
  await pasos($, 'Implementa el filtro del panel', 't3')
  const r = await ($ as any).command.run({ command: 'ruteo', args: 'stats' })
  expect(r.text).toContain('Turnos solo en Haiku: 1. Solo en el modelo de la sesión: 1. Escalados de Haiku a la sesión: 1.')
  expect(r.text).toMatch(/Haiku: 4 pasos · entrada 800 · salida 2k/)
  expect(r.text).toMatch(/Sesión: 3 pasos/)
  expect(r.text).toMatch(/Ahorro estimado .*US\$0\.0\d/)
})

test('reset deja las estadísticas en cero', async ($, on) => {
  motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN })
  await pasos($, 'que hora es en tokio', 't1')
  await ($ as any).command.run({ command: 'ruteo', args: 'reset' })
  const r = await ($ as any).command.run({ command: 'ruteo', args: 'stats' })
  expect(r.text).toContain('Turnos solo en Haiku: 0.')
})

test('las notas se guardan en la raíz del proyecto aunque se trabaje en una subcarpeta', async ($, on) => {
  const r = motor(on, { tokens: 5_000 })
  on('session.root', () => ({ value: '/proyecto' }))
  await ($ as any).tool.call({ tool: 'mcp__ruteo-modelo__recordar', nota: 'Dato de prueba', tipo: 'estado' })
  expect(r.escrituras[0]?.path).toBe('/proyecto/.claude/memoria-notas.md')
})

// ---- Confirmaciones cortas: pesan lo que pesaba la propuesta ----

const PROPUESTA_CODIGO = 'La tabla está entera en memoria.\n\n¿Preparo esa versión de la sonda en la copia de trabajo para que la pruebes?'
const PROPUESTA_CHARLA = 'Un mutex es un candado: solo un hilo entra a la vez.\n\n¿Quieres otro ejemplo?'

for (const texto of ['Sí, prepárala', 'sí', 'si', 'dale', 'Ok', 'Hazlo', 'Prepárala por favor', 'adelante', 'De acuerdo, súbelo', 'yes']) {
  test(`una confirmación de una tarea va al modelo de la sesión: ${texto}`, async ($, on) => {
    const r = motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN, respuesta: PROPUESTA_CODIGO })
    await pasos($, texto, 't1')
    expect(r.modelos).toEqual(['opus'])
  })
}

test('una confirmación hereda el peso aunque la tarea se nombre antes de la pregunta', async ($, on) => {
  const r = motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN, respuesta: 'Haría falta implementar el filtro.\n\n¿Seguimos?' })
  await pasos($, 'sí', 't1')
  expect(r.modelos).toEqual(['opus'])
})

test('una confirmación sin respuesta anterior a la vista va al modelo de la sesión', async ($, on) => {
  const r = motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN })
  await pasos($, 'sí', 't1')
  expect(r.modelos).toEqual(['opus'])
})

test('una confirmación de algo liviano sigue yendo a Haiku', async ($, on) => {
  const r = motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN, respuesta: PROPUESTA_CHARLA })
  await pasos($, 'sí', 't1')
  expect(r.modelos).toEqual(['haiku'])
})

for (const texto of ['lo hago ahora?', '¿Qué hora es en Tokio?', 'ok, gracias', 'gracias', 'no', 'Silvia vive en Lima']) {
  test(`lo que no es una confirmación no hereda el peso de la propuesta: ${texto}`, async ($, on) => {
    const r = motor(on, { tokens: 40_000, cacheVenceEn: 50 * MIN, respuesta: PROPUESTA_CODIGO })
    await pasos($, texto, 't1')
    expect(r.modelos).toEqual(['haiku'])
  })
}
