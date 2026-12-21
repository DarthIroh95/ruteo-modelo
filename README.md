# ruteo-modelo

Mod para Claude Code que decide en cada turno si la pregunta va a Haiku (barato) o al modelo de la sesión (Opus).

En modo auto cada turno pasa por dos preguntas.

La primera es si Haiku lo puede responder bien. Una heurística local, que no gasta tokens, manda a la sesión los mensajes con código, rutas de archivo, verbos como implementa, depura, refactoriza o analiza, y los textos largos. Los textos cortos y las preguntas directas quedan como candidatos a Haiku. Si la heurística duda, Haiku clasifica el mensaje con una llamada mínima, pero solo cuando la segunda pregunta ya dijo que conviene.

Una confirmación corta ("sí", "dale", "hazlo", "sí, prepárala") pesa lo que pese lo último que propuso Claude. Si la respuesta anterior habla de código o archivos, o termina ofreciendo un trabajo, va a la sesión. Si ofrecía algo liviano, como otro ejemplo, puede ir a Haiku. Cuando no hay respuesta anterior a la vista, va a la sesión.

La segunda es si conviene en dólares. El mod estima el costo del turno en cada modelo con la lista de precios oficial (al 2026-12-10) y lo que cada uno tiene en caché:

- Lo que el modelo ya tiene en caché y sigue vivo se cobra como lectura de caché. El resto se cobra como escritura (1,25× la entrada con vida de 5 minutos, 2× con vida de 1 hora).
- Haiku 5.5 cuesta US$0,10 por millón de tokens de entrada hasta 100k de contexto y US$0,50 sobre eso. Opus 5.5 cuesta US$4 de entrada y US$0,20 por leer de caché.
- Si al caché del modelo de la sesión le quedan menos de 10 minutos, mandar el turno a Haiku lo deja vencer. El mod suma ese riesgo (la mitad de lo que costaría reescribirlo) al costo de Haiku, así que en ese caso el turno se queda en la sesión y lo renueva.

En la práctica, Haiku gana en conversaciones cortas y medianas, y la sesión gana cuando el contexto es grande o su caché está por vencer. Un turno de Haiku que pasa de 3 rondas de herramientas sigue en el modelo de la sesión. Si la sesión ya corre en Haiku, el mod no cambia nada.

Comandos: /ruteo auto, /ruteo haiku, /ruteo opus, /ruteo off, /ruteo stats, /ruteo reset. Para un solo mensaje, empieza con "!h " (Haiku) o "!o " (Opus). Los prefijos y los modos haiku y opus mandan sobre el cálculo.

La barra de estado muestra el modo y los turnos que respondió cada modelo: H (solo Haiku), O (solo la sesión) y E (escalados de Haiku a la sesión). /ruteo stats muestra los tokens y dólares que consumió cada modelo, medidos en cada respuesta, el ahorro estimado frente a haber usado siempre el modelo de la sesión, y la razón de la última decisión con las dos cifras. Los dólares son de la lista de precios de la API; un plan de suscripción cobra distinto, pero la proporción entre modelos sirve igual para comparar.

## Medidor de contexto y memoria de sesión

La barra de estado muestra también el tamaño del contexto y el uso del límite de 5 horas, por ejemplo `ctx 82k · 5h 42%`.

Cada mensaje hace que el modelo relea toda la conversación, y Claude Code por sí solo compacta recién cerca del máximo de la ventana (~1M tokens en Opus). Este mod compacta antes: cuando un turno termina con más de 150k tokens de contexto, resume la conversación como una memoria de trabajo (objetivo, decisiones, estado, archivos clave, preferencias, pendientes) y sigue desde ahí. Así se puede trabajar sin parar en la misma sesión sin que cada mensaje se vuelva más lento y caro.

- La memoria se guarda en `.claude/memoria-sesion.md`, en la carpeta del proyecto. En cada compactación se integra la memoria anterior, para que lo importante no se pierda resumen tras resumen.
- Una sesión nueva en el mismo proyecto parte con esa memoria en su contexto.
- `/compact` y la compactación automática de Claude Code también producen y guardan la memoria.
- En la terminal el mod compacta con la API del motor. En la nube, las apps y `claude -p` el motor rechaza esa llamada, así que el mod corre `/compact` al terminar el turno; ahí verás el comando en la conversación. Un `claude -p` de un solo mensaje que pase el umbral también compacta antes de cerrar.
- Si la compactación automática falla, `/ruteo memoria` muestra el motivo.
- `/ruteo umbral 200` cambia el umbral (en miles de tokens, mínimo 50). `/ruteo memoria` muestra dónde está el archivo y cuándo se guardó.

### Tareas largas

Compactar solo se puede entre respuestas, y una tarea larga puede seguir creciendo dentro de una sola respuesta. Por eso, si el contexto pasa el umbral a mitad de una respuesta, el mod le deja a Claude un aviso junto al resultado de una herramienta: que guarde lo importante con `recordar`, cierre el tramo con un resumen en un punto natural y se detenga. Al terminar, se compacta y el mod le pide continuar la tarea, sin que tengas que escribir nada. Avisa de nuevo cada 100k tokens más, y continúa solo hasta 5 veces seguidas; cuando escribes tú, el conteo vuelve a cero.

Si una respuesta se corta (error, límite de uso, interrupción), no compacta; lo hace la siguiente que termine bien.

### Notas que Claude decide guardar

El mod le da a Claude la herramienta `recordar` y una regla de cuándo usarla, sin que se lo pidas: decisiones con su motivo, tus preferencias o correcciones, errores resueltos (síntoma → causa → arreglo), rutas y comandos clave, cambios de estado y pendientes, o lo que pidas recordar. No anota lo que ya está en el código o en git.

- Las notas van a `.claude/memoria-notas.md`, una por línea con fecha y tipo. Las compactaciones no las reescriben, y entran en cada sesión del proyecto.
- Si una nota queda obsoleta, Claude la reemplaza; no se guardan duplicadas. Puedes editar o borrar el archivo a mano.
- La regla de cuándo anotar va en la descripción de la herramienta, así que funciona desde que el mod se carga, sin esperar una compactación.
- La herramienta solo escribe en ese archivo, así que no pide permiso cada vez.

## Instalación

En la prompt de una sesión de Claude Code (terminal o app de escritorio):

```
/plugin install ruteo-modelo --marketplace DarthIroh95/ruteo-modelo
```

Responde `y` para agregar el marketplace y elige el alcance `user`, para que el mod se cargue en todas tus sesiones y proyectos.

Desde una terminal:

```
claude plugin install ruteo-modelo --marketplace DarthIroh95/ruteo-modelo
```

Reinicia Claude Code después de instalar. En la barra de estado deberías ver `ruteo auto`.

Para actualizar a una versión nueva: `claude plugin marketplace update ruteo-modelo` y luego `claude plugin update ruteo-modelo@ruteo-modelo`.
