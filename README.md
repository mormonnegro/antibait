# 🚫 Antibait

Extensión de Chrome/Brave que oculta el ragebait de tu feed de X y **aprende de lo que marcás**.

- **Jev** (TypeSafe) juzga el tono de cada tweet con 4 preguntas sí/no: ¿busca enojo?, ¿insulta o desprecia?, ¿mala fe?, ¿cebo de interacción? (más una opcional con tu propia definición).
- **Embeddings locales** (`multilingual-e5-small`, corre en tu compu) recuerdan lo que marcaste con 🚫 / 👍.
- **Tu filtro personal**: una regresión logística chica que combina las dos cosas y se reentrena con cada marca. Cuantas más marcas, más pesa tu criterio frente al de Jev (hasta 85%).

```
tweet en x.com ──► content.js ──► background.js ─┬─► Jev (API)          → 4-5 probabilidades
   (difumina)                                    ├─► offscreen.js       → embedding (local)
                                                 └─► scorer.js          → p(ragebait)
                  ◄── ocultar / mostrar ◄────────────  Jev + tu filtro + casi-duplicados
```

## Instalar

```sh
npm install
npm run build
```

1. Abrí `chrome://extensions` (o `brave://extensions`) y activá **Modo de desarrollador**.
2. **Cargar descomprimida** → elegí la carpeta `dist/`.
3. Se abre la página de ajustes: pegá tu clave de TypeSafe y tocá **Probar**.
4. Tocá **Descargar modelo local** (~118 MB, una sola vez).
5. Entrá a x.com. Debajo de cada tweet vas a ver 🚫 y 👍.

Después de cambiar código: `npm run build` y el botón ↻ de la extensión en `chrome://extensions`.

## Cómo se usa

- Los tweets se difuminan medio segundo mientras se analizan. Si superan el umbral (65% por defecto), quedan colapsados con el motivo: «Ocultado: probable ragebait de @x · 87% · Jev: busca enojo 93%…». **Ver** lo muestra; **No era ragebait** lo marca 👍.
- **Ocultar por completo (sin aviso)**, en el popup debajo de «Filtro activado» (y en Ajustes): lo que el filtro agarra desaparece del feed sin dejar la barra «Ocultado». Si marcás 🚫 en ese modo, el post desaparece y el «Deshacer» queda unos segundos en el aviso flotante de abajo. Lo ocultado se sigue contando en el panel. Se puede prender y apagar con X abierto, sin recargar.
- **🚫** = «no quiero ver más de esto». Se oculta al instante, y cualquier copia casi idéntica (otra cuenta pegando el mismo texto) también.
- **👍** = «esto está bien». Es importante para que no te oculte todo un tema: si marcás 🚫 tweets de política con bronca y 👍 los de política informativos, aprende la diferencia de **tono**.
- El filtro personal se activa con al menos 3 🚫 y unos cuantos 👍. Además usa como referencia de «normal» los tweets que viste sin marcar (con poco peso).
- En ajustes: umbral, tu definición de ragebait, exportar/importar marcas y el gasto estimado.

## Panel de métricas

Desde el popup (**📊 Ver panel**) o desde Ajustes. Filtrable por hoy / 7 días / 30 días / todo:

- **Qué parte de tu feed es ragebait**, por día y por hora.
- **Cuentas con más ragebait**: cuántos, qué porcentaje de lo que publican, su táctica y tema principal.
- **Qué tipo**: la táctica que domina (enojo, desprecio, mala fe, cebo), **de qué tema** y **contra quién** (Jev lo clasifica en la misma consulta).
- **Quién te lo trae al feed**: cuentas que seguís y repostean ragebait de otros.
- **El ratio**: respuestas por cada 100 likes del ragebait vs. el resto (leído de los botones de cada tweet).
- **Dónde aparece**: inicio, respuestas, búsqueda, perfiles.
- **Tu filtro**: cuánto coincidió con tus marcas, errores corregidos, lo que se le escapó.
- **Últimos ragebait**, con link al tweet.

Los datos quedan en tu navegador (30 días).

## Privacidad y costo

- El **texto** de cada tweet de tu feed se manda a TypeSafe (Jev). Nada más sale de tu navegador.
- Los embeddings, tus marcas y el modelo personal quedan en IndexedDB local.
- Jev cobra ~US$0.042 por millón de tokens de entrada. Cada tweet usa unos 550 (medido con la API real), así que 1000 tweets por día son ~US$0,02, unos **US$0,70 por mes**. Cada tweet se consulta una sola vez (queda en caché). Sin clave de Jev funciona igual, solo con tus marcas.

## Tests

```sh
npm test            # lógica de puntaje y cliente de Jev (node:test)
npm run test:embed  # modelo de embeddings real con tweets en español (descarga ~118 MB)
npm run test:e2e    # Chromium real con la extensión, un x.com simulado y un Jev simulado
npm run probar:jev  # tu clave contra la API real con 32 tweets en español (clave en .env.local)
node test/dashboard.mjs  # el panel con ~600 tweets simulados, capturas en /tmp
```

## Limitaciones conocidas

- **X cambia su HTML seguido.** En diciembre de 2026 ya no usa `data-testid` ni `<time>`. La extensión soporta el DOM nuevo y el viejo (ver `src/content.js`), pero puede romperse con un cambio futuro.
- Jev rinde mejor en inglés. La 1.14 promete mejoras en otros idiomas, pero no publica números. Probalo con tu feed y ajustá el umbral.
- Solo se analiza texto (también el de los tweets citados). Los posts que son solo imagen o video no se tocan.
- "Quién te lo trae al feed" lee el link del encabezado "Fulano reposteó"; si X cambia ese encabezado, esa sección queda vacía (el resto sigue andando).
