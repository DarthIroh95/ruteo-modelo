import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionCompactResult } from 'claude-code'


import type { Consumo, Modo, Stats } from '../types'

const modo = atom({ plugin: 'ruteo-modelo', key: 'modo' } as const, 'auto' as Modo, { shape: 'modo-1' })
const VACIO: Consumo = { pasos: 0, input: 0, output: 0, cacheLeido: 0, cacheEscrito: 0, usd: 0 }
const INICIAL: Stats = {
  turnosHaiku: 0, turnosSesion: 0, turnosEscalados: 0, clasificaciones: 0, ahorroEstimadoUsd: 0, haiku: VACIO, sesion: VACIO,
}
// stats-2: la forma cambió respecto de la 0.3.0, que contaba decisiones y no tokens.
const stats = atom({ plugin: 'ruteo-modelo', key: 'stats' } as const, INICIAL, { shape: 'stats-2' })

const BASICO = 'haiku'
// Un turno en Haiku que ya lleva estos pasos (rondas de herramientas) se pasa al modelo de la sesión.
const PASOS_MAX_BASICO = 3
// Solo si no se pudo medir el contexto: pasado este número de mensajes el turno se queda en la sesión.
const MENSAJES_MAX_BASICO = 30

// ---- Costo de un turno en cada modelo ----
// Precios en dólares por millón de tokens, lista oficial de Anthropic al 2026-12-10.
// Escribir en caché cuesta 1,25× la entrada (vida de 5 minutos) o 2× (1 hora).
type Precio = { entrada: number; salida: number; lectura: number }
function precio(modelo: string, contexto: number): Precio {
  const m = modelo.toLowerCase()
  if (m.includes('haiku')) {
    // Haiku 5.5 cobra cinco veces más cuando el prompt pasa de 100k tokens.
    return contexto > 100_000 ? { entrada: 0.5, salida: 2.5, lectura: 0.05 } : { entrada: 0.1, salida: 0.5, lectura: 0.01 }
  }
  if (m.includes('sonnet')) return { entrada: 2, salida: 10, lectura: 0.1 }
  if (m.includes('fable') || m.includes('mythos')) return { entrada: 8, salida: 40, lectura: 0.2 }
  return { entrada: 4, salida: 20, lectura: 0.2 } // Opus 5.5 / 5.6 y cualquier otro
}
// Salida típica de una respuesta corta (texto y razonamiento): la misma para los dos modelos.
const SALIDA_ESTIMADA = 800
// Margen para que el caché siga vivo cuando llegue el pedido.
const MARGEN_MS = 30_000
// Si al caché del modelo de la sesión le queda menos que esto, el turno es la ocasión de renovarlo.
const HORIZONTE_MS = 10 * 60_000
// Probabilidad de que el próximo turno pesado llegue después de que ese caché venza.
const PROB_PERDER_CACHE = 0.5

type EstadoCache = { tokens: number; vence: number }
type Ttl = '5m' | '1h'
const TTL_MS: Record<Ttl, number> = { '5m': 300_000, '1h': 3_600_000 }

function costoTurno(modelo: string, contexto: number, cache: EstadoCache | undefined, ahora: number, ttl: Ttl): number {
  const p = precio(modelo, contexto)
  const vivo = cache !== undefined && ahora + MARGEN_MS < cache.vence
  const leido = vivo ? Math.min(cache.tokens, contexto) : 0
  const escrito = contexto - leido
  const escritura = p.entrada * (ttl === '1h' ? 2 : 1.25)
  return (leido * p.lectura + escrito * escritura + SALIDA_ESTIMADA * p.salida) / 1e6
}

function usd(n: number): string {
  return `US$${n < 0.01 ? n.toFixed(4) : n.toFixed(3)}`
}

// Raíces: sin \b al final, para que "refactori" cubra refactoriza/refactorizar y "compara" cubra comparación.
// arregl y compar llevan la vocal del verbo: arregla/arregle/arréglalo sí, arreglo(s)/arreglado no;
// compara/compare/comparación sí, comparado(s)/comparable/compartir no.
// revis no atrapa "revista" ni migra atrapa "migraña"; revisión y migración sí cuentan.
const PESADO = /\b(implement|refactor|depur|debug|arquitectur|diseñ|migr(?:a(?!ñ)|e)|optimiz|anali[zs]|analy[sz]|revis(?!t)|audit|corrig|corregir|arr[eé]gl(?:a(?!d)|á|e)|escribe (un|una|el|la) (script|funci|clase|programa|test|mod)|crea (un|una) (app|proyecto|script|mod|api|componente)|planifi|plan\b|comp[aá]r(?:a(?!d|bl)|á|e(?![cz]))|investig|demuestr|explica (en detalle|a fondo)|paso a paso|fix|build|design|review|write (a|the) (script|function|test|class)|stack ?trace|traceback|exception)/i
const SIMPLE = /^(qu[eé]|cu[aá]l|cu[aá]ndo|d[oó]nde|qui[eé]n|c[oó]mo se (dice|escribe|llama)|traduce|define|significa|resume|hola|gracias|ok|s[ií]|no|what|which|when|where|who|translate|define)\b/i

// La app de escritorio añade avisos ocultos (<system-reminder>…) llenos de rutas: no son de la persona.
function limpiar(texto: string): string {
  return texto.replace(/<system-reminder>[\s\S]*?(<\/system-reminder>|$)/g, '').trim()
}

// Bloques de código, diffs, nombres de archivo y rutas.
const CODIGO = /```|^\s*(diff|\+\+\+|---)|\b\w+\.(ts|tsx|js|py|go|rs|java|json|ya?ml|md|sh)\b|\/[\w.-]+\//m

function puntuar(texto: string): 'simple' | 'pesado' | 'duda' {
  const t = texto.trim()
  if (t.length === 0) return 'pesado'
  if (CODIGO.test(t)) return 'pesado'
  if (PESADO.test(t)) return 'pesado'
  if (t.length > 600) return 'pesado'
  if (t.length < 160 && (SIMPLE.test(t) || t.split(/\s+/).length <= 12)) return 'simple'
  return 'duda'
}

// ---- Confirmaciones cortas ----
// "Sí, prepárala" es corto, pero aprueba lo que Claude acaba de proponer: pesa lo que pese esa propuesta.
const CONFIRMA =
  /^[¡\s]*(s[ií]p?|ok(ey|ay)?|dale|vale|bueno|claro|listo|perfecto|genial|adelante|procede|contin[uú]a|sigue|hazl[oa]s?|h[aá]gal[oa]s?|de acuerdo|por supuesto|me parece bien|yes|yep|sure|go ahead|do it|[a-zñ]*[áéí][a-zñ]*l[oa]s?)(?!\p{L})/iu
// "Ok, gracias" cierra el tema, no aprueba nada.
const CIERRA = /^\W*(ok(ey|ay)?|vale|bueno|listo|perfecto|genial)\W+(muchas )?gracias\W*$/i
// Trabajo ofrecido en la pregunta final, en primera persona o infinitivo: "¿Preparo esa versión?".
const OFRECE =
  /(?<!\p{L})(prepar|corrij|arregl|agreg|añad|aplic|escrib|program|public|sub[oa]|subir|instal|ejecut|prueb|probar|borr|elimin|cambi|mejor[oa]r?(?=\s+(el|la|los|las|es[eta]))|modific|actualiz|cre[oe]|crear|hago|constru|integr|conect|reescrib|mont[oe])/iu

function esConfirmacion(texto: string): boolean {
  return texto.length <= 80 && !texto.includes('?') && CONFIRMA.test(texto) && !CIERRA.test(texto)
}

function propuestaPesada(respuesta: string): boolean {
  // El largo de la respuesta no cuenta: una explicación larga también puede ofrecer algo liviano.
  if (CODIGO.test(respuesta) || PESADO.test(respuesta)) return true
  const pregunta = respuesta.slice(-600).split('¿').slice(1).pop()
  return pregunta !== undefined && OFRECE.test(pregunta)
}

// Se lee de la conversación y no de turn.complete, para que sirva también tras reiniciar Claude Code.
// Sin respuesta a la vista (recién compactada, por ejemplo) no se sabe qué se aprueba: va a la sesión.
async function confirmaTrabajo($: EngineInterface): Promise<boolean> {
  const filas = await $.session.messages({ last: 20 }).catch(() => undefined)
  if (filas === undefined || 'deny' in filas) return true
  const respuesta = filas.filter(f => f.role === 'assistant' && f.text.trim()).pop()?.text
  return respuesta === undefined || propuestaPesada(respuesta)
}

// ---- Medidor de contexto y memoria de sesión ----

// Pasado este tamaño, antes del siguiente mensaje se compacta la conversación (Claude Code por sí
// solo espera hasta casi llenar la ventana, ~1M en Opus, y cada mensaje relee todo eso).
const UMBRAL_COMPACTAR = 150_000
// Archivo de memoria, relativo a la carpeta del proyecto. Sobrevive a compactaciones y reinicios.
const ARCHIVO_MEMORIA = '.claude/memoria-sesion.md'
// La memoria que se inyecta en sesiones nuevas se recorta a esto, para que no pese.
const MEMORIA_MAX_CARACTERES = 12_000

const INSTRUCCIONES_MEMORIA = [
  'Escribe el resumen como la memoria de trabajo de este proyecto, en español, para seguir trabajando sin releer la conversación.',
  'Organízalo con estos títulos: Objetivo y contexto; Decisiones tomadas (y por qué); Estado actual (qué funciona, qué está a medias);',
  'Archivos y comandos clave (rutas exactas); Preferencias de la persona; Pendientes y próximos pasos.',
  'Conserva datos concretos (nombres, rutas, números, errores y su solución). Omite charla y pasos que ya no importan.',
].join(' ')

function miles(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
}

// Lo que el medidor sabe del último turno; se actualiza al terminar cada turno principal.
let medidor = ''

async function medir($: EngineInterface): Promise<number | undefined> {
  const u = await $.session.usage().catch(() => undefined)
  if (!u) return undefined
  const partes: string[] = []
  const tokens = u.context.tokens
  if (tokens !== undefined) partes.push(`ctx ${miles(tokens)}`)
  const cinco = u.rateLimits.find(r => r.kind === 'five_hour')
  if (cinco) partes.push(`5h ${Math.round(cinco.percentUsed)}%`)
  medidor = partes.join(' · ')
  return tokens
}

async function mostrar($: EngineInterface, ultimo?: string) {
  const m = await read($, modo)
  const s = await read($, stats)
  $.ui.status(`ruteo ${m}${ultimo ? ` · ${ultimo}` : ''} · H${s.turnosHaiku}/O${s.turnosSesion}/E${s.turnosEscalados}${medidor ? ` · ${medidor}` : ''}`)
}

function sumar(c: Consumo, u: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }, costo: number): Consumo {
  return {
    pasos: c.pasos + 1,
    input: c.input + u.input_tokens,
    output: c.output + u.output_tokens,
    cacheLeido: c.cacheLeido + u.cache_read_input_tokens,
    cacheEscrito: c.cacheEscrito + u.cache_creation_input_tokens,
    usd: c.usd + costo,
  }
}

function linea(nombre: string, c: Consumo): string {
  return `${nombre}: ${c.pasos} pasos · entrada ${miles(c.input)} · salida ${miles(c.output)} · caché leído ${miles(c.cacheLeido)} · caché escrito ${miles(c.cacheEscrito)} · ${usd(c.usd)}`
}

// ---- Notas que Claude decide guardar ----

// Hechos sueltos que Claude anota mientras trabaja; las compactaciones no los reescriben.
const ARCHIVO_NOTAS = '.claude/memoria-notas.md'

// Las rutas de memoria se resuelven desde la raíz del proyecto: la carpeta de trabajo puede estar
// dentro de una subcarpeta y entonces los archivos quedaban repartidos.
async function ruta($: EngineInterface, relativa: string): Promise<string> {
  const raiz = await $.session.root().catch(() => undefined)
  return raiz ? `${raiz.replace(/[\\/]+$/, '')}/${relativa}` : relativa
}
const NOTAS_MAX_CARACTERES = 8_000
const NOTA_MAX_CARACTERES = 400
const TIPOS_NOTA = ['decision', 'preferencia', 'estado', 'archivo', 'error-solucion', 'pendiente'] as const
const ENCABEZADO_NOTAS =
  '<!-- Notas de memoria de ruteo-modelo: Claude las agrega con la herramienta "recordar". Puedes editarlas o borrarlas a mano. -->\n'

const REGLA_MEMORIA = [
  '# Memoria del proyecto (mod ruteo-modelo)',
  'Tienes la herramienta `recordar`, que guarda una nota breve en .claude/memoria-notas.md. Esas notas sobreviven a las compactaciones y a las sesiones nuevas: son lo que vas a saber de este proyecto cuando el detalle de la conversación ya no esté.',
  'Úsala sin que te lo pidan, en el momento en que ocurra, cuando aparezca algo que haría falta saber dentro de días:',
  '- una decisión y su motivo (qué se eligió, qué se descartó y por qué);',
  '- una preferencia o corrección de la persona sobre cómo trabajar o cómo quiere el resultado;',
  '- cómo se resolvió un error que costó encontrar (síntoma → causa → arreglo);',
  '- dónde vive algo importante: rutas, comandos, datos, configuraciones;',
  '- un cambio de estado de una funcionalidad (terminada, a medias, bloqueada) o un pendiente acordado;',
  '- cualquier cosa que la persona pida recordar.',
  'No anotes lo que ya está en el código o en git, ni pasos intermedios, ni charla. Una nota = un hecho, autosuficiente, con nombres y rutas exactas. Si una nota anterior quedó obsoleta, pásala en `reemplaza` para quitarla. No anuncies cada nota: guárdala y sigue.',
].join('\n')

async function leerNotas($: EngineInterface): Promise<string> {
  const t = await $.fs.read(await ruta($, ARCHIVO_NOTAS)).catch(() => '')
  return typeof t === 'string' ? t : ''
}

async function recordar(
  $: EngineInterface,
  nota: string,
  tipo: string,
  reemplaza?: string,
): Promise<{ ok: boolean; mensaje: string }> {
  const texto = nota.replace(/\s+/g, ' ').trim().slice(0, NOTA_MAX_CARACTERES)
  if (!texto) return { ok: false, mensaje: 'La nota está vacía.' }
  let lineas = (await leerNotas($)).split('\n').filter(l => l.startsWith('- '))
  let quitadas = 0
  if (reemplaza?.trim()) {
    const buscar = reemplaza.trim().toLowerCase()
    const antes = lineas.length
    lineas = lineas.filter(l => !l.toLowerCase().includes(buscar))
    quitadas = antes - lineas.length
  }
  if (lineas.some(l => l.toLowerCase().endsWith(texto.toLowerCase()))) {
    return { ok: true, mensaje: 'Esa nota ya estaba guardada.' }
  }
  const fecha = new Date(await $.clock.now()).toISOString().slice(0, 10)
  const t = (TIPOS_NOTA as readonly string[]).includes(tipo) ? tipo : 'estado'
  lineas.push(`- [${fecha}] (${t}) ${texto}`)
  await $.fs.write(await ruta($, ARCHIVO_NOTAS), `${ENCABEZADO_NOTAS}\n${lineas.join('\n')}\n`)
  return { ok: true, mensaje: `Nota guardada${quitadas ? `; se quitaron ${quitadas} notas obsoletas` : ''}.` }
}

// Si en esta sesión ya hubo compactación, el resumen está en la conversación: no se repite la memoria.
let compactadaEnSesion = false
// Mientras corre la compactación que pidió este plugin (ya trae sus instrucciones y guarda la memoria).
let compactandoPropia = false

// ---- Pausas en tareas largas ----

// Pasado el umbral a mitad de una respuesta, se le pide a Claude cerrar el tramo; se vuelve a avisar
// cada vez que el contexto crece esta cantidad más.
const AVISO_CADA = 100_000
// Tras compactar por una pausa, el plugin pide seguir solo; como mucho estas veces seguidas sin que la
// persona escriba, para que una tarea no se alargue sin fin.
const MAX_CONTINUACIONES = 5
const CONTINUAR =
  'Continúa la tarea que estabas haciendo, desde donde quedó según el resumen y las notas de memoria. ' +
  'Si ya estaba terminada, di en una línea qué quedó hecho.'

function aviso(tokens: number, umbral: number): string {
  return (
    `[ruteo-modelo] El contexto de la conversación va en ${miles(tokens)} tokens (umbral ${miles(umbral)}), y cada paso relee todo. ` +
    'En el próximo punto natural de esta tarea, sin dejar a medias un cambio en curso: guarda con la herramienta `recordar` lo importante que aún no hayas anotado ' +
    '(decisiones, errores resueltos, estado, pendientes), termina tu respuesta con un resumen breve de qué hiciste y qué falta, y detente. ' +
    'La conversación se compactará y la tarea seguirá sola desde ahí.'
  )
}

// Tope a partir del cual se vuelve a avisar en la respuesta en curso.
let proximoAviso = 0
// La respuesta en curso recibió el aviso: al terminar se compacta y se continúa sola.
let pausaPorContexto = false
let continuaciones = 0
// Compactaciones que quedaron hechas en esta sesión: $.command.run no dice si /compact compactó o no.
let compactaciones = 0
let ultimaMemoria = 'todavía no se ha guardado memoria en esta sesión'

// Instrucciones de toda compactación: la memoria de trabajo, más la memoria guardada antes, para que
// lo importante no se pierda resumen tras resumen.
async function instrucciones($: EngineInterface, propias?: string): Promise<string> {
  const previa = await $.fs.read(await ruta($, ARCHIVO_MEMORIA)).catch(() => '')
  const partes = [
    propias,
    INSTRUCCIONES_MEMORIA,
    `Las notas de ${ARCHIVO_NOTAS} se conservan aparte: no hace falta repetirlas en el resumen.`,
  ]
  if (typeof previa === 'string' && previa.trim()) {
    partes.push(`Integra también esta memoria guardada antes, conservando lo que siga vigente:\n${previa.slice(0, MEMORIA_MAX_CARACTERES)}`)
  }
  return partes.filter(Boolean).join('\n\n')
}

// Guarda el resumen que dejó una compactación en el archivo de memoria del proyecto.
async function guardarMemoria($: EngineInterface, r: SessionCompactResult) {
  if (!r.messages) return
  compactadaEnSesion = true
  compactaciones += 1
  const resumen = r.messages.find(m => m.text.trim())?.text.trim()
  if (resumen) {
    const fecha = new Date(await $.clock.now()).toISOString().slice(0, 16).replace('T', ' ')
    const antes = r.tokensBefore ? ` (contexto antes: ${miles(r.tokensBefore)} tokens)` : ''
    await $.fs
      .write(await ruta($, ARCHIVO_MEMORIA), `<!-- Memoria de sesión de ruteo-modelo · ${fecha}${antes} -->\n\n${resumen}\n`)
      .then(() => {
        ultimaMemoria = `Última memoria guardada: ${fecha}${antes}`
      })
      .catch(() => {
        ultimaMemoria = 'No se pudo escribir el archivo de memoria'
      })
  }
  await medir($)
  await mostrar($, 'memoria guardada')
}

export const register: Register = on => {
  // Turnos que van a Haiku: turnId -> 'haiku'. Los demás van al modelo de la sesión.
  const porTurno = new Map<string, string>()
  // Turnos con "!h" o "/ruteo haiku": se respeta Haiku aunque la conversación sea larga.
  const pedidoExplicito = new Set<string>()
  let forzado: 'haiku' | 'opus' | undefined
  // Lo que la persona escribió, tal cual. El texto de turn.start puede llegar vacío o con contexto
  // añadido por la app (rutas, avisos), y eso hacía que una pregunta corta pareciera tarea pesada.
  let tecleado: string | undefined
  // Para /ruteo stats: por qué se decidió el último turno.
  let ultima = 'todavía no hay turnos'
  let umbral = UMBRAL_COMPACTAR
  // Lo que cada modelo tiene en caché: cuántos tokens del inicio de la conversación y hasta cuándo.
  const caches: { haiku?: EstadoCache; sesion?: EstadoCache } = {}
  // Qué modelos respondieron de verdad en cada turno.
  const usados = new Map<string, Set<'haiku' | 'sesion'>>()
  // Ahorro estimado de cada turno enviado a Haiku; se suma solo si Haiku lo responde entero.
  const ahorroPorTurno = new Map<string, number>()
  // El contexto no se pudo medir al empezar el turno: se decide en su primer paso por número de mensajes.
  const sinMedir = new Set<string>()

  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'recordar',
      title: 'Recordar',
      // La regla va también aquí: las instrucciones de base solo se recargan tras una compactación, y
      // la descripción de la herramienta la lee Claude desde que el plugin se carga.
      description: REGLA_MEMORIA.replace(/^# .*\n/, ''),
      whenToUse: 'Cuando surja algo que haría falta saber dentro de días y no está en el código ni en git.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          nota: { type: 'string', description: 'Un hecho, autosuficiente, con nombres y rutas exactas (máx. 400 caracteres).' },
          tipo: { type: 'string', enum: [...TIPOS_NOTA] },
          reemplaza: { type: 'string', description: 'Opcional: texto de una nota anterior que quedó obsoleta, para quitarla.' },
        },
        required: ['nota', 'tipo'],
      },
    })
    await $.command.register({
      name: 'ruteo',
      description: 'Ruteo de modelo y memoria: /ruteo auto | haiku | opus | off | stats | reset | umbral <miles> | memoria',
    })
    const r = await next(e)
    await mostrar($)
    return r
  })

  on('command.run', { command: 'ruteo' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'auto' || arg === 'haiku' || arg === 'opus' || arg === 'off') {
      await update($, modo, () => arg)
      await mostrar($)
      return { text: `Ruteo en modo ${arg}.` }
    }
    const umbralArg = /^umbral\s+(\d+)$/.exec(arg)
    if (umbralArg) {
      const valor = Number(umbralArg[1]) * 1000
      if (valor < 50_000) return { text: 'El umbral mínimo es 50 (50.000 tokens).' }
      umbral = valor
      return { text: `La conversación se compactará al pasar de ${miles(umbral)} tokens de contexto.` }
    }
    if (arg === 'memoria') {
      return {
        text:
          `Archivo de memoria: ${ARCHIVO_MEMORIA} (en la carpeta del proyecto). ${ultimaMemoria}.\n` +
          `Se compacta al pasar de ${miles(umbral)} tokens. Contexto ahora: ${medidor || 'sin medir todavía'}.`,
      }
    }
    const s = await read($, stats)
    const m = await read($, modo)
    if (arg === 'reset') {
      await update($, stats, () => INICIAL)
      await mostrar($)
      return { text: 'Estadísticas en cero.' }
    }
    return {
      text: [
        `Modo: ${m}.`,
        `Turnos solo en Haiku: ${s.turnosHaiku}. Solo en el modelo de la sesión: ${s.turnosSesion}. Escalados de Haiku a la sesión: ${s.turnosEscalados}.`,
        linea('Haiku', s.haiku),
        linea('Sesión', s.sesion),
        `Ahorro estimado frente a haber usado siempre el modelo de la sesión: ${usd(s.ahorroEstimadoUsd)}. Clasificaciones con Haiku: ${s.clasificaciones} (no incluidas arriba).`,
        `Último turno: ${ultima}`,
        `Contexto: ${medidor || 'sin medir todavía'}; se compacta al pasar de ${miles(umbral)} tokens.`,
        'Los dólares salen de la lista de precios oficial al 2026-12-10; tu plan puede cobrar distinto, pero la proporción entre modelos se mantiene.',
        'Uso: /ruteo auto | haiku | opus | off | stats | reset | umbral <miles> | memoria. Para un solo mensaje, empieza con "!h " (Haiku) o "!o " (Opus).',
      ].join('\n'),
    }
  })

  // Prefijos de un solo mensaje: se quitan antes de que lleguen al modelo.
  on('prompt.submit', ($, e, next) => {
    if ((e.origin as { kind?: string } | undefined)?.kind !== 'plugin') continuaciones = 0
    if (e.command || e.isMeta) return next(e)
    const m = /^!(h|o)\s+/i.exec(e.text)
    const limpio = limpiar(m ? e.text.slice(m[0].length) : e.text)
    if (limpio) tecleado = limpio
    if (!m) return next(e)
    forzado = (m[1] ?? 'o').toLowerCase() === 'h' ? 'haiku' : 'opus'
    return next({ ...e, text: e.text.slice(m[0].length) })
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    proximoAviso = 0
    pausaPorContexto = false
    const m = await read($, modo)
    const texto = tecleado ?? limpiar(e.text)
    tecleado = undefined
    const pedido = forzado
    forzado = undefined
    usados.set(e.turnId, new Set())
    let destino: 'haiku' | 'opus' = 'opus'
    let motivo: string

    if (pedido) {
      destino = pedido
      motivo = `prefijo !${pedido[0]}`
    } else if (m === 'haiku' || m === 'opus') {
      destino = m
      motivo = `modo ${m}`
    } else if (m === 'off') {
      motivo = 'modo off'
    } else {
      // 1. ¿Lo puede responder bien Haiku? Primero la heurística, que no gasta tokens.
      const p = puntuar(texto)
      if (p === 'pesado') {
        motivo = 'heurística: pesado'
      } else if (esConfirmacion(texto) && (await confirmaTrabajo($))) {
        motivo = 'confirma una propuesta de trabajo'
      } else {
        // 2. ¿Conviene en dólares? Costo del turno en cada modelo según lo que tiene en caché.
        const ahora = await $.clock.now().catch(() => Date.now())
        const u = await $.session.usage().catch(() => undefined)
        const contexto = u?.context.tokens
        const ttl: Ttl = u?.promptCache?.ttl ?? '5m'
        const modeloSesion = await $.session.model().catch(() => 'opus')
        if (modeloSesion.toLowerCase().includes('haiku')) {
          motivo = 'la sesión ya corre en Haiku'
        } else if (contexto === undefined) {
          // Sin medida: se decide por la heurística y el primer paso mira el largo de la conversación.
          sinMedir.add(e.turnId)
          destino = p === 'simple' ? 'haiku' : 'opus'
          motivo = `heurística: ${p} (contexto sin medir)`
        } else {
          // Si este registro no conoce el caché de la sesión (mod recién cargado), usa el del motor.
          const cacheSesion =
            caches.sesion ??
            (u?.promptCache?.isWarm && u.promptCache.expiresAt ? { tokens: contexto, vence: u.promptCache.expiresAt } : undefined)
          const enSesion = costoTurno(modeloSesion, contexto, cacheSesion, ahora, ttl)
          let enHaiku = costoTurno(BASICO, contexto, caches.haiku, ahora, ttl)
          const resta = cacheSesion ? cacheSesion.vence - ahora : 0
          let riesgo = 0
          if (cacheSesion && resta > MARGEN_MS && resta < HORIZONTE_MS) {
            // Mandar este turno a Haiku deja vencer el caché de la sesión, que luego habría que reescribir.
            riesgo = PROB_PERDER_CACHE * costoTurno(modeloSesion, cacheSesion.tokens, undefined, ahora, ttl)
            enHaiku += riesgo
          }
          const cifras = `sesión ${usd(enSesion)} vs Haiku ${usd(enHaiku)}${riesgo ? ' (incluye riesgo de perder el caché)' : ''}, contexto ${miles(contexto)}`
          if (enHaiku >= enSesion) {
            motivo = `heurística: ${p}; no conviene: ${cifras}`
          } else if (p === 'simple') {
            destino = 'haiku'
            motivo = `heurística: simple; conviene: ${cifras}`
          } else {
            // 3. Caso dudoso y conviene: lo decide Haiku con una clasificación mínima.
            await update($, stats, s => ({ ...s, clasificaciones: s.clasificaciones + 1 }))
            const etiqueta = await $.model
              .classify(texto.slice(0, 2000), ['simple', 'complex'], { model: BASICO })
              .catch(() => undefined)
            destino = etiqueta === 'simple' ? 'haiku' : 'opus'
            motivo = `heurística: duda, Haiku clasificó ${etiqueta ?? 'sin respuesta'}; ${cifras}`
          }
          if (destino === 'haiku') ahorroPorTurno.set(e.turnId, enSesion - enHaiku)
        }
      }
    }
    if (destino === 'haiku' && (pedido === 'haiku' || m === 'haiku')) pedidoExplicito.add(e.turnId)
    const muestra = texto.length > 60 ? `${texto.slice(0, 60)}…` : texto
    ultima = `"${muestra}" → ${motivo} → ${destino === 'haiku' ? 'Haiku' : 'modelo de la sesión'}`
    if (destino === 'haiku') porTurno.set(e.turnId, BASICO)
    await mostrar($, destino === 'haiku' ? 'Haiku' : 'sesión')
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)
    let pedido = e
    if (porTurno.get(e.turnId) === BASICO) {
      const largo = sinMedir.has(e.turnId) && e.index === 0 && e.messageCount > MENSAJES_MAX_BASICO
      if (largo && !pedidoExplicito.has(e.turnId)) {
        porTurno.delete(e.turnId)
        ahorroPorTurno.delete(e.turnId)
        await mostrar($, 'sesión (conversación larga)')
      } else if (e.index >= PASOS_MAX_BASICO) {
        // La pregunta resultó más pesada de lo previsto: el resto del turno va al modelo de la sesión.
        porTurno.delete(e.turnId)
        ahorroPorTurno.delete(e.turnId)
        await mostrar($, 'escalado')
      } else {
        pedido = { ...e, model: BASICO }
      }
    }

    const inicio = await $.clock.now().catch(() => Date.now())
    const r = yield* next(pedido)
    const uso = r.usage
    if (uso) {
      const quien = uso.model.toLowerCase().includes('haiku') ? 'haiku' : 'sesion'
      usados.get(e.turnId)?.add(quien)
      const tokens = uso.input_tokens + uso.cache_read_input_tokens + uso.cache_creation_input_tokens
      const ttl: Ttl = (await $.session.usage().catch(() => undefined))?.promptCache?.ttl ?? '5m'
      // El caché vive desde que empezó el pedido, no desde que terminó la respuesta.
      caches[quien] = { tokens, vence: inicio + TTL_MS[ttl] }
      const p = precio(uso.model, tokens)
      const escritura = p.entrada * (ttl === '1h' ? 2 : 1.25)
      const costo =
        (uso.input_tokens * p.entrada + uso.cache_read_input_tokens * p.lectura + uso.cache_creation_input_tokens * escritura + uso.output_tokens * p.salida) / 1e6
      await update($, stats, s => ({ ...s, [quien]: sumar(s[quien], uso, costo) }))
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) {
      const set = usados.get(e.turnId)
      if (set && set.size > 0) {
        const ahorro = set.size === 1 && set.has('haiku') ? (ahorroPorTurno.get(e.turnId) ?? 0) : 0
        await update($, stats, s =>
          set.size > 1
            ? { ...s, turnosEscalados: s.turnosEscalados + 1 }
            : set.has('haiku')
              ? { ...s, turnosHaiku: s.turnosHaiku + 1, ahorroEstimadoUsd: s.ahorroEstimadoUsd + ahorro }
              : { ...s, turnosSesion: s.turnosSesion + 1 },
        )
      }
      usados.delete(e.turnId)
      ahorroPorTurno.delete(e.turnId)
      sinMedir.delete(e.turnId)
      porTurno.delete(e.turnId)
      pedidoExplicito.delete(e.turnId)
      const tokens = await medir($)
      await mostrar($)
      // El turno dejó el contexto grande: se compacta ya, mientras se lee la respuesta, para que el
      // próximo mensaje no relea todo. Un turno interrumpido o con error no compacta.
      if (tokens !== undefined && tokens > umbral && !e.isAborted && e.reason === 'answer') {
        $.ui.toast(`Contexto en ${miles(tokens)} tokens: guardando memoria y compactando…`)
        compactandoPropia = true
        const r = await $.session
          .compact({ instructions: await instrucciones($) })
          .catch(() => undefined)
        compactandoPropia = false
        const enPausa = pausaPorContexto
        // Si la respuesta se detuvo por el aviso de contexto, la tarea sigue sola, ya compactada.
        const continuar = () => {
          if (!enPausa || continuaciones >= MAX_CONTINUACIONES) return
          continuaciones += 1
          forzado = 'opus'
          void $.prompt.submit({ text: CONTINUAR })
        }
        if (r) {
          await guardarMemoria($, r)
          if (r.messages) continuar()
        } else {
          // En sesiones headless (la nube, las apps, -p) el motor rechaza siempre $.session.compact, pero
          // sí corre /compact. Va sin await: el comando espera a que el turno termine, y el turno a este
          // hook. Las instrucciones y la memoria las pone el hook de session.compact.
          const antes = compactaciones
          void $.command
            .run({ command: 'compact' })
            .then(() => (compactaciones > antes ? undefined : 'el motor no compactó'), (x: unknown) => String(x))
            .then(fallo => {
              if (fallo === undefined) return continuar()
              ultimaMemoria = `La última compactación automática falló: ${fallo}`
              $.ui.toast('No se pudo compactar automáticamente. Puedes escribir /compact.')
            })
        }
      }
      // Una respuesta cortada (error, límite, interrupción) no compacta; la próxima que termine bien sí,
      // porque el contexto sigue sobre el umbral.
      pausaPorContexto = false
    }
    return r
  })

  // Toda compactación de la conversación principal (la del plugin, /compact o la automática de
  // Claude Code) se guía para producir una memoria de trabajo, que además se guarda en un archivo.
  // /compact y la compactación automática de Claude Code también producen y guardan la memoria.
  // La que dispara este plugin ya trae sus instrucciones y guarda la memoria al volver.
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined || e.trigger === 'precompute' || compactandoPropia) return next(e)
    const r = await next({ ...e, instructions: await instrucciones($, e.instructions) })
    await guardarMemoria($, r)
    return r
  })

  // A mitad de una respuesta larga: cuando el contexto pasa el umbral, el aviso llega junto al resultado
  // de una herramienta, que es lo que Claude lee entre paso y paso.
  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || r.deny !== undefined || e.tool === 'mcp__ruteo-modelo__recordar') return r
    const tokens = (await $.session.usage().catch(() => undefined))?.context.tokens
    if (tokens === undefined || tokens <= umbral || tokens < proximoAviso) return r
    proximoAviso = tokens + AVISO_CADA
    pausaPorContexto = true
    await mostrar($, 'pausa por contexto')
    return { ...r, context: [...(r.context ?? []), aviso(tokens, umbral)] }
  })

  // La herramienta solo escribe en su propio archivo de notas: se atiende aquí, sin pedir permiso cada vez.
  on('tool.call', { tool: 'mcp__ruteo-modelo__recordar' }, async ($, e) => {
    const entrada = e as unknown as { nota?: unknown; tipo?: unknown; reemplaza?: unknown }
    const r = await recordar(
      $,
      String(entrada.nota ?? ''),
      String(entrada.tipo ?? ''),
      typeof entrada.reemplaza === 'string' ? entrada.reemplaza : undefined,
    ).catch(() => ({ ok: false, mensaje: 'No se pudo escribir el archivo de notas.' }))
    if (r.ok) await mostrar($, 'nota guardada')
    return { result: r.mensaje }
  })

  // La regla de cuándo anotar va siempre; las notas, y en una sesión nueva la última memoria, también.
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    const partes = [REGLA_MEMORIA]
    const notas = (await leerNotas($)).split('\n').filter(l => l.startsWith('- '))
    if (notas.length) {
      let texto = notas.join('\n')
      // Si son muchas, entran las más nuevas.
      if (texto.length > NOTAS_MAX_CARACTERES) texto = texto.slice(texto.length - NOTAS_MAX_CARACTERES).replace(/^[^\n]*\n/, '')
      partes.push(`## Notas guardadas (${ARCHIVO_NOTAS})\n${texto}`)
    }
    if (!compactadaEnSesion) {
      const memoria = await $.fs.read(await ruta($, ARCHIVO_MEMORIA)).catch(() => '')
      if (typeof memoria === 'string' && memoria.trim()) {
        partes.push(
          `## Memoria de trabajo de sesiones anteriores (${ARCHIVO_MEMORIA})\n` +
            'Úsala como punto de partida; si algo choca con lo que ves en los archivos, manda lo que ves.\n\n' +
            memoria.slice(0, MEMORIA_MAX_CARACTERES),
        )
      }
    }
    return { ...r, sections: [...r.sections, { id: 'ruteo-modelo:memoria', text: partes.join('\n\n'), scope: 'session' }] }
  })


}
