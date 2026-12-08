# 🚫 Antibait

Extensión de Chrome/Brave que funciona **como un bloqueador de anuncios, pero para el bait**: oculta ragebait y clickbait en X, Reddit, YouTube y cualquier sitio que prendas, y **aprende de lo que marcás**.

- **Jev** (TypeSafe) juzga el tono de cada post con 4 preguntas sí/no: ¿busca enojo?, ¿insulta o desprecia?, ¿mala fe?, ¿cebo de interacción? En titulares y posts fuera de X suma una quinta: ¿es clickbait? (más una opcional con tu propia definición).
- **Embeddings locales** (`multilingual-e5-small`, corre en tu compu) recuerdan lo que marcaste con 🚫 / 👍.
- **Tu filtro personal**: una regresión logística chica que combina las dos cosas y se reentrena con cada marca. Cuantas más marcas, más pesa tu criterio frente al de Jev (hasta 85%).

```
página ──► content/index.js ──► background.js ─┬─► Jev (API)          → 4-6 probabilidades
           (adaptador + núcleo:                ├─► offscreen.js       → embedding (local)
            difumina)                          └─► scorer.js          → p(bait)
                  ◄── ocultar / mostrar ◄──────────  Jev + tu filtro + casi-duplicados
```

### En qué sitios corre

- **De fábrica**: X, Reddit y YouTube.
- **Cualquier otro**: desde el popup, **En este sitio** (como el interruptor de un bloqueador de anuncios). La excepción queda guardada y se ve en Ajustes → Sitios.
- **En todos los sitios** (Ajustes): corre en todos menos los **privados** (mail, documentos, bancos, chats, GitHub, etc.; ver `src/lib/sites.js`), donde queda apagado salvo que lo prendas a mano, porque el texto de la página se manda a Jev.
- Prender o apagar un sitio aplica al instante, sin recargar.
- **Si en un sitio no encuentra los posts** (TikTok, por ejemplo): clic derecho sobre uno → **Antibait: elegir posts como este**, como el «bloquear elemento» de uBlock (también desde el popup: **🎯 Elegir los posts de esta página**). Se resaltan todos los parecidos; **Más grande / Más chico** sube o baja por los contenedores y elegís si son posts, comentarios o titulares. Al guardar, ese sitio queda prendido y usa tu regla en vez de buscar solo. La regla es un selector CSS sin los hashes que cambian en cada versión del sitio (de `css-1i7ohvi-DivCommentItemContainer` queda `[class*="-DivCommentItemContainer"]`; si hay `data-e2e`, `data-testid` o `role`, usa eso; las clases tipo `kTvwbk` de styled-components se descartan). Si el post no tiene clases propias, usa el camino desde el contenedor más cercano que sí tenga (`div.module-grid > div`). De cada nivel prueba variantes (todas las clases, cada una sola) y se queda con la que encuentra más parecidos sin agarrar secciones enteras, así resalta las notas de todos los módulos de una portada y no solo las de una columna. Se borran en Ajustes → Sitios. Código: `src/content/picker.js`.

### Cómo encuentra los posts (sin saber cómo está hecho cada sitio)

`src/content/adapters/universal.js` busca **bloques hermanos que se repiten**: un feed, una lista de comentarios, los resultados de un buscador o la portada de un diario son muchos bloques con la misma etiqueta y clases, cada uno con texto y un link. Desde cada texto visible sube hasta el primer ancestro con 3 o más hermanos así; ese es el item. También cuenta como repetido el que está envuelto en divs sin clase (la celda de una grilla, como en la portada de Clarín) si sus «primos» de las otras celdas tienen la misma forma. Si un item trae dos o más notas (dos títulos con links distintos, por ejemplo una columna con dos), lo separa en una por nota. Las formas que resultan ser items se recuerdan, así una respuesta sola adentro de un comentario también se reconoce (y su texto no se mezcla con el del comentario de afuera).

- Del item saca el texto útil, sin la interfaz (botones, «Responder»), los nombres de usuario y las líneas que cambian solas («hace 3 h», «1,2 M de visualizaciones»). También el autor (perfil `@x` o `u/x`; en un diario o buscador, el dominio) y el link.
- Lo clasifica como **titular** (corto, lo domina un link o un título; se le pregunta clickbait), **comentario** (está dentro de otro item) o **post**.
- No toma los párrafos de la nota que estás leyendo, ni menús, formularios, tablas, lo que no se ve (ni los menús laterales escondidos fuera de la pantalla), el texto de los reproductores de video («0 seconds of 1 minute…») o lo que está en `nav` / `footer` / `aside`.
- Lo probé en vivo (solo lectura) en Reddit (feed y comentarios), las portadas de Infobae y Clarín y una búsqueda de Google, con 15 a 50 ms por escaneo.

X tiene su propio adaptador (`src/content/adapters/x.js`): lee datos extra para el panel (interacciones, quién lo reposteó, sección) y maneja su lista virtualizada. `src/content/core.js` es el núcleo común: estados, avisos, botones y «ocultar por completo».

## Instalar

```sh
npm install
npm run build
```

1. Abrí `chrome://extensions` (o `brave://extensions`) y activá **Modo de desarrollador**.
2. **Cargar descomprimida** → elegí la carpeta `dist/`.
3. Se abre la página de ajustes: pegá tu clave de TypeSafe y tocá **Probar**.
4. Tocá **Descargar modelo local** (~118 MB, una sola vez).
5. Entrá a x.com: debajo de cada tweet vas a ver 🚫 y 👍. En los demás sitios aparecen en la esquina de cada post al pasar el mouse.

Después de cambiar código: `npm run build` y el botón ↻ de la extensión en `chrome://extensions`.

## Cómo se usa

- Los posts se difuminan medio segundo mientras se analizan. Si superan el umbral (65% por defecto), quedan colapsados con el motivo: «Ocultado: probable ragebait de @x · 87% · Jev: busca enojo 93%…» o «probable clickbait de infobae.com». **Ver** lo muestra; **No era bait** lo marca 👍.
- **Ocultar también clickbait** (Ajustes, prendido por defecto): si lo apagás, solo se oculta el ragebait.
- **Ocultar por completo (sin aviso)**, en el popup debajo de «Filtro activado» (y en Ajustes): lo que el filtro agarra desaparece de la página sin dejar la barra «Ocultado». Si marcás 🚫 en ese modo, el post desaparece y el «Deshacer» queda unos segundos en el aviso flotante de abajo. Lo ocultado se sigue contando en el panel. Se puede prender y apagar con la página abierta, sin recargar.
- **🚫** = «no quiero ver más de esto». Se oculta al instante, y cualquier copia casi idéntica (otra cuenta pegando el mismo texto) también.
- **👍** = «esto está bien». Es importante para que no te oculte todo un tema: si marcás 🚫 posts de política con bronca y 👍 los de política informativos, aprende la diferencia de **tono**.
- El filtro personal se activa con al menos 3 🚫 y unos cuantos 👍. Además usa como referencia de «normal» los posts que viste sin marcar (con poco peso).
- En ajustes: umbral, clickbait sí/no, sitios, tu definición de ragebait, exportar/importar marcas y el gasto estimado.

## Panel de métricas

Desde el popup (**📊 Ver panel**) o desde Ajustes. Filtrable por última hora / hoy / 7 días / 30 días / todo:

- **Qué parte de lo que ves es bait**, por día y por hora.
- **Cuentas con más bait**: cuántos, qué porcentaje de lo que publican, su táctica y tema principal (en X `@cuenta`, en Reddit `u/usuario`, en diarios y buscadores el dominio).
- **Qué tipo**: la táctica que domina (enojo, desprecio, mala fe, cebo, clickbait), **de qué tema** y **contra quién** (Jev lo clasifica en la misma consulta).
- **En qué sitios**: qué parte de lo que ves en cada sitio es bait (aparece cuando usás más de uno).
- **Quién te lo trae al feed**: cuentas que seguís y repostean ragebait de otros.
- **El ratio** (X): respuestas por cada 100 likes del bait vs. el resto (leído de los botones de cada tweet).
- **Dónde aparece en X**: inicio, respuestas, búsqueda, perfiles.
- **Gasto en Jev**: cuánto gastaste y en qué sitio, y a cuánto da por mes a este ritmo. El detalle sigue al período: minuto a minuto en la última hora (se actualiza solo cada 20 segundos), por hora en hoy y 7 días, por día en 30 días y todo. Cada post guarda su parte de la consulta en la que fue; los analizados antes de la 0.2 se estiman con el promedio de entonces.
- **Tu filtro**: cuánto coincidió con tus marcas, errores corregidos, lo que se le escapó.
- **Lo último** que ocultó o marcaste, con link al post en su sitio.

Los datos quedan en tu navegador (30 días).

## Privacidad y costo

- El **texto** de cada post de los sitios donde está prendido se manda a TypeSafe (Jev). Nada más sale de tu navegador. En los sitios apagados la extensión no lee nada.
- Al instalarla, el navegador avisa que puede «leer y cambiar tus datos en todos los sitios»: es porque el script se carga en todas las páginas para poder prenderlo desde el popup, pero sale enseguida si el sitio no está prendido.
- Los embeddings, tus marcas y el modelo personal quedan en IndexedDB local.
- Jev cobra ~US$0.042 por millón de tokens de entrada. Los posts que aparecen juntos (una página que carga, un scroll) van en una sola consulta, de a hasta 8: cada consulta paga unos 260 tokens fijos y así se reparten. Medido con la API real y 32 tweets: **~620 tokens por post** en lote contra ~840 de a uno, con las mismas decisiones. 1000 posts por día son ~US$0,026, unos **US$0,80 por mes**. Más de la mitad de cada consulta son las preguntas de tema y «a quién apunta» (para el panel). Cada post se consulta una sola vez (queda en caché). En sitios genéricos hay un tope de 400 posts por página (scroll infinito). Sin clave de Jev funciona igual, solo con tus marcas.

## Landing (antibait.mormon.garden)

La página está en `site/`: HTML, CSS y JS estáticos, servidos por un Worker de Cloudflare (`site/wrangler.jsonc`). No tiene URL `*.workers.dev`, solo el dominio propio.

- `npm run landing:build`: compila la extensión, arma `site/public/antibait-<versión>.zip`, actualiza la versión y el tamaño en la página y genera `og.png`.
- `npm run landing`: lo mismo, y además la publica con `wrangler deploy`.
- Capturas del panel (datos de ejemplo): `npm run build && LANDING_IMG=/tmp/landing-img node test/dashboard.mjs`, y después pasarlas a WebP en `site/public/img/` con `cwebp -q 86`.

## Tests

```sh
npm test            # puntaje, cliente de Jev, métricas y sitios (node:test)
npm run test:embed  # modelo de embeddings real con tweets en español (descarga ~118 MB)
npm run test:e2e    # Chromium real con la extensión: x.com, un diario, una portada en grilla, un foro y comentarios tipo TikTok simulados, y un Jev simulado
npm run probar:jev  # tu clave contra la API real con 32 tweets en español (clave en .env.local)
node test/dashboard.mjs  # el panel con ~740 posts simulados (X y otros sitios), capturas en /tmp
```

## Limitaciones conocidas

- **X cambia su HTML seguido.** En diciembre de 2026 ya no usa `data-testid` ni `<time>`. La extensión soporta el DOM nuevo y el viejo (ver `src/content/adapters/x.js`), pero puede romperse con un cambio futuro.
- **El detector general es heurístico.** En sitios raros puede juntar dos notas en una tarjeta, colar una etiqueta («Top 1% en posts») o no encontrar nada. Un post que está solo (el post principal de un hilo de foro) no se analiza: necesita hermanos que se repitan.
- Ocultar un comentario oculta también sus respuestas (están adentro).
- Jev rinde mejor en inglés. La 1.14 promete mejoras en otros idiomas, pero no publica números. Probalo con tu feed y ajustá el umbral.
- Solo se analiza texto (también el de los tweets citados). Los posts que son solo imagen o video no se tocan.
- "Quién te lo trae al feed" lee el link del encabezado "Fulano reposteó"; si X cambia ese encabezado, esa sección queda vacía (el resto sigue andando).
