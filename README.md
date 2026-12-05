# BacheBus València

Web app (PWA) que usa la cámara trasera y el GPS del móvil, montado junto al puesto de conducción de un autobús, para detectar baches en la calzada durante la ruta. Al terminar muestra un resumen de cada bache y el usuario decide cuáles se comunican a Ocoval (servicio 72 horas del Ajuntament de València). Funciona en móvil, tablet y PC; en PC permite además analizar vídeos grabados con su traza GPX. Cada persona puede marcar las detecciones como «sí es un bache» o «no lo es», y con esas revisiones el modelo se reentrena solo, publicándose únicamente si mejora. Solo admite baches dentro del término municipal de València.

Es una herramienta independiente: no es un servicio de Ocoval ni del Ajuntament.

## Flujo

1. **Nueva ruta con cámara y GPS**: el navegador pide permiso de cámara, ubicación y (en iPhone) movimiento.
2. **Calibración** con el autobús parado: se arrastra la línea azul hasta el horizonte de la calzada y la naranja hasta justo encima del salpicadero. La zona sombreada no se analiza.
3. **Iniciar ruta**: la pantalla queda encendida y la app analiza hasta 6 fotogramas por segundo, sin tocar nada. Cada detección se proyecta sobre la calzada (altura y campo de visión de la cámara) para estimar a cuántos metros está y su anchura, se sitúa con el GPS y el rumbo, y se agrupa con las detecciones del mismo bache. De cada bache se guarda la mejor foto.
4. **Finalizar** (mantener pulsado 1,2 s): resumen con mapa, y para cada bache la severidad, la confianza, la ubicación (coordenadas y dirección), el número de fotograma y la foto.
5. En cada bache, «✓ Sí es un bache» o «✗ No es un bache» (indicando qué era: tapa, marca vial, parche, sombra u otra cosa). Esa revisión alimenta el reentrenamiento.
6. El usuario marca qué baches enviar, revisa y confirma. **Nada se envía sin esa confirmación.**

## Publicarla

La cámara y el GPS solo funcionan en páginas HTTPS (o en `localhost`). La carpeta es una web estática: no necesita compilación.

- **GitHub Pages** (recomendado): sube el repositorio a GitHub y en *Settings → Pages* elige *Source: GitHub Actions*. El flujo `.github/workflows/pages.yml` publica la web en cada cambio de la rama `main` (en una cuenta gratuita el repositorio tiene que ser público). Pages no permite cabeceras propias, así que en CPU se usa un solo hilo; con WebGPU no se nota.
- **Netlify Drop**: arrastra la carpeta a <https://app.netlify.com/drop>. El fichero `_headers` activa el aislamiento entre orígenes para que el cálculo en CPU use varios hilos.
- **Pantalla**: en vertical y en escritorio, los datos y botones van en una banda bajo la imagen; con el móvil en horizontal, en una columna a la derecha. La imagen de la cámara no queda tapada en ningún caso.
- **Servidor propio** (UBC, UPV, Ajuntament…): cualquier servidor HTTPS. Sirve `.mjs` como `text/javascript` y `.wasm` como `application/wasm`. Opcionalmente añade las cabeceras de `_headers`.
- **Prueba local**: `python3 -m http.server 8000` y abre `http://localhost:8000` (en el móvil hace falta HTTPS).

Una vez abierta, se puede instalar como app («Añadir a pantalla de inicio») y funciona sin conexión salvo el mapa, la dirección postal y el envío.

Navegadores: Chrome o Edge en Android y escritorio (usan WebGPU si está disponible), Safari en iPhone/iPad con iOS 16.4 o posterior, Firefox (solo CPU).

## Montaje en el autobús

- Móvil en horizontal, en un soporte pegado al parabrisas, con la calzada centrada y sin reflejos del salpicadero. Conectado al cargador: la detección continua calienta el móvil; si hace falta, baja los fotogramas por segundo en Ajustes.
- *Ajustes → Montaje*: la **altura de la cámara** sobre la calzada (en autobuses urbanos de piso bajo suele estar entre 1,9 y 2,4 m) y el **campo de visión** de la cámara (60–75° en la cámara principal grabando en 16:9). De estos dos valores y del horizonte calibrado salen la distancia y la anchura estimadas.
- El conductor no debe manipular el móvil con el vehículo en marcha: la ruta se inicia y se finaliza con el autobús detenido.

## Envío a Ocoval

El formulario web de Ocoval (plataforma SIGO) exige aceptar su política de privacidad en cada aviso; esa aceptación es del usuario y la app no la automatiza. La app usa el otro canal oficial que publica Ocoval, el correo **incidencias@ocoval.es**, con los datos que pide: nombre y un correo o teléfono de contacto, ubicación exacta, si es calzada o acera, más la foto.

- **Con servidor de reenvío** (`relay/`, opcional): «Enviar» manda un correo por bache, con foto de detalle y fotograma completo, automáticamente tras la confirmación.
- **Sin servidor**: para cada bache la app abre el correo ya redactado (destinatario, asunto y texto) y permite compartir las fotos (móvil), descargarlas, copiar el texto o abrir el formulario de Ocoval. El usuario marca cada aviso como enviado.
- Cada aviso indica que se ha generado con una herramienta de detección asistida y que el remitente lo ha revisado.
- **Sin duplicados**: los baches avisados quedan registrados y, durante 30 días (ajustable), un bache detectado a menos de 10 m de uno ya avisado aparece marcado y sin seleccionar. Es importante en rutas de autobús, que pasan por el mismo sitio a diario.

Antes de usarla con una flota, conviene acordar con Ocoval (ocoval@ocoval.es, 963 37 02 28) el volumen y el formato: quizá prefieran un resumen periódico (la app exporta CSV y GeoJSON) o darte acceso directo a su plataforma.

## Solo término municipal de València

Ocoval atiende el término municipal de València, así que la app y el servidor solo aceptan ubicaciones dentro de su límite (`data/valencia-municipio.geojson`: relación 344953 de OpenStreetMap, código INE 46250, simplificado a 6 m; incluye pedanías como El Palmar, El Saler o Benifaraig y excluye Mislata, Burjassot, Alboraia, etc.).

- En la app, un bache fuera del límite aparece como «Fuera de València» y no se puede seleccionar para enviar ni compartir para reentrenar; al situar un bache a mano, no deja marcarlo fuera. El mapa del resumen dibuja el límite en discontinuo.
- El servidor rechaza (error 422) cualquier aviso o revisión con coordenadas fuera del límite o sin coordenadas, aunque alguien modifique la app.
- El reentrenamiento vuelve a filtrar por el límite.

En calles que hacen de frontera, el error del GPS (5–10 m) puede dejar un bache a uno u otro lado.

## Revisión y reentrenamiento automático

```
app (revisión sí/no) ──► servidor de BacheBus (/feedback) ──► GitHub Actions cada lunes (retrain.py)
                                                               ├─ ajuste fino desde el modelo actual
                                                               ├─ evaluación con imágenes reservadas
                                                               └─ si mejora: commit del modelo nuevo ──► GitHub Pages ──► todas las apps
```

1. **Revisión.** En el resumen, cada detección tiene «Sí es un bache» y «No es un bache» (con motivo). Enviar un bache a Ocoval cuenta como «sí».
2. **Consentimiento.** Compartir es opcional: la primera vez la app lo pregunta, y se puede cambiar en Ajustes. Solo se sube un recorte de la calzada alrededor del bache revisado (las demás detecciones sin revisar se tapan en gris), su posición redondeada a 1 m, la respuesta y un identificador aleatorio del dispositivo. Si no hay conexión, la subida queda en cola.
3. **Recogida.** El servidor (`relay/relay.py`, `POST /feedback`) valida el límite municipal, el formato y unos límites diarios por dispositivo y por IP.
4. **Reentrenamiento.** `.github/workflows/retrain.yml` ejecuta `train/retrain.py` cada lunes (y a mano desde *Actions*). Descarga las revisiones, aparta de forma estable un 20 % que nunca se usa para entrenar, hace un ajuste fino de `train/weights/current.pt` mezclando los datos base para que no olvide, y evalúa el modelo actual y el nuevo con las mismas imágenes.
5. **Compuerta de calidad.** Solo publica si el modelo nuevo mejora el AP50 en las imágenes reservadas, no pierde más de 2 puntos de precisión (la precisión es la que evita avisos falsos a Ocoval) y no empeora más de 3 puntos en los datos base. Además exige un mínimo de revisiones nuevas y de baches reservados. Si no mejora, no cambia nada; el informe queda en el resumen de la ejecución.
6. **Publicación.** Si mejora, hace commit del ONNX nuevo, `model/model.json` (con el historial de métricas), los pesos y la versión de caché, y vuelve a publicar Pages. Las apps descargan el modelo nuevo en su siguiente visita.

**Configuración en GitHub:** secretos del repositorio `FEEDBACK_URL` (dirección del servidor) y `TRAINER_TOKEN`; en `config.json`, `feedbackUrl` y `feedbackKey` para que todas las apps publicadas sepan adónde enviar las revisiones. Los ejecutores gratuitos de GitHub entrenan en CPU (con unas pocas miles de revisiones tarda 1–3 horas). Para entrenar en una GPU propia, registra un *self-hosted runner* y crea la variable `RETRAIN_RUNNER=self-hosted`.

Para reentrenar a mano: `python train/retrain.py --feedback-url https://tu-servidor --trainer-token … [--dry-run]`.

## Filtros contra falsos positivos

Antes de contar una detección, la app la pasa por tres filtros (en el worker de inferencia, unos 3–4 ms por detección):

1. **Marcas viales**: si dentro del recuadro más del 15 % de los píxeles son pintura blanca o amarilla (mucho más claros que la calzada y sin color, o amarillos saturados, formando zonas y no brillos sueltos), se descarta.
2. **Tapas y alcantarillas** (RANSAC de elipses): sobre los bordes de la imagen se busca una elipse (una tapa circular vista en perspectiva) cuyo contorno sea continuo y siga la dirección de los bordes. Si la elipse rodea el objeto casi por completo, se descarta.
3. **Formas rectas** (RANSAC secuencial de rectas): dos o más bordes rectos, nítidos y continuos que crucen la mayor parte del recuadro delatan rejillas, tapas rectangulares, parches de asfalto o bordes de marcas. Se descarta.

Un bache tiene un borde irregular. En la cámara, las detecciones descartadas se ven con un recuadro azul discontinuo y el motivo («marca», «tapa», «recto»), y el resumen de la ruta indica cuántas se descartaron.

Medido aquí: sobre 3.792 recuadros de baches reales (fotos de la web) los filtros descartan el 25 % (22 % por la regla de pintura, 2 % por rectas, 2 % por elipses); sobre negativos sintéticos descartan el 83 % de las marcas viales, el 100 % de las tapas circulares y los parches y el 32 % de las rejillas. Son cifras orientativas: las tapas y marcas eran sintéticas, y conviene ajustar los umbrales con rutas reales. La regla de pintura es la más agresiva: subirla a 0,25 en *Ajustes* reduce los baches perdidos a cerca del 10 % a cambio de dejar pasar más marcas.

## Severidad y «% de acierto»

- **Confianza**: media de las tres puntuaciones más altas del detector para ese bache (0–100 %). Es la seguridad del modelo, no una probabilidad calibrada. Un bache solo se da por **bueno** si su confianza es de al menos el **75 %** y se ha detectado en al menos 2 fotogramas (ambos ajustables); los demás aparecen como «dudosos», no se proponen para enviar y no cuentan en el marcador de la ruta.
- **Severidad** (leve / moderada / grave) a partir de la **anchura aparente** estimada sobre la calzada (por defecto < 0,30 m, 0,30–0,60 m, > 0,60 m). Si el autobús pasa por encima y el acelerómetro mide un impacto fuerte, la severidad sube. La profundidad no se puede medir con una sola cámara, así que es una estimación orientativa.
- **Ubicación**: posición GPS del autobús en el instante del fotograma, desplazada la distancia y el lado estimados en la dirección de marcha. El error típico es el del GPS del móvil (5–10 m en calles con edificios altos). La dirección postal se obtiene de OpenStreetMap (Nominatim) y puede desactivarse.
- **Fotograma**: número de fotograma analizado en la ruta (y segundo del vídeo en el modo vídeo), con la foto guardada.

## Modelo

`model/` contiene un **modelo provisional** (YOLO26n, ONNX, entrada 384×640, sin NMS), entrenado aquí en CPU durante algo más de una hora con 1.094 fotos de baches de la web (Chitale et al., IVCNZ 2020, repositorio con licencia MIT). En sus 149 imágenes de validación obtiene mAP50 0,64, precisión 0,67 y exhaustividad 0,57 (detalle en `model/model.json`); son fotos de la web, no vídeo desde un autobús. No conoce las calzadas ni las marcas viales de València, ni la vista elevada desde el autobús: **antes de enviar avisos reales hay que entrenar el modelo definitivo** con RDD2022 y con imágenes de València que la propia app recopila. Todo está en `train/` (incluye script SLURM para Narval).

Cambiar de modelo: copia el `.onnx` y `model.json` nuevos a `model/` y sube la versión de caché en `sw.js`.

## Privacidad

- No se graba vídeo. Solo se guardan los fotogramas en los que hay un bache y, si se activa, recortes de la calzada para reentrenar.
- Por defecto se pixela la parte de la imagen por encima del horizonte (fachadas, peatones en la acera).
- Todo queda en el navegador del dispositivo (IndexedDB). Solo salen datos al enviar un aviso, al pedir la dirección a OpenStreetMap y al cargar el mapa.
- Si la usa una empresa o administración (EMT, Ajuntament), consulta a su delegado de protección de datos antes del despliegue: las imágenes pueden contener matrículas o personas.

## Estructura

```
index.html, css/, js/        app (sin compilación; módulos ES)
js/detector-worker.js        inferencia con ONNX Runtime Web en un worker (WebGPU o WASM)
js/geo.js                    geometría cámara–calzada, traza GPS, agrupación y severidad
js/report.js                 texto del aviso, envío, exportaciones, ejemplos de reentrenamiento
js/geofence.js               límite del término municipal
data/                        límite municipal de València (OpenStreetMap)
config.json                  servidor de revisiones por defecto para esta publicación
model/                       modelo ONNX y metadatos
vendor/                      ONNX Runtime Web 1.31.1, Leaflet 1.9.4, fflate 0.8.3 (MIT/BSD)
sw.js, manifest.webmanifest  PWA y funcionamiento sin conexión
relay/                       servidor de BacheBus: reenvío de correo y recogida de revisiones (opcional)
train/                       preparación de datos, entrenamiento, reentrenamiento con revisiones, exportación
train/weights/current.pt     pesos del modelo actual (punto de partida del reentrenamiento)
.github/workflows/           publicación en GitHub Pages y reentrenamiento semanal
```

## Pruebas realizadas

En Chromium sin interfaz, con una cámara simulada (vídeo de baches sobre una vista de calzada) y un GPS simulado por la Gran Via de Ferran el Catòlic: carga del modelo (WASM), calibración, ruta completa, agrupación, resumen con mapa, flujo de envío sin servidor (correo preparado) y con servidor de reenvío contra un SMTP local (llegó un correo a `incidencias@ocoval.es` con texto y dos JPEG). También el modo vídeo con GPX y sin GPS (situando el bache a mano), las exportaciones CSV, GeoJSON, informe HTML y ZIP de reentrenamiento, el borrado de rutas, la maquetación en móvil y que la inferencia en WebGPU da exactamente las mismas detecciones que en CPU (WASM: unos 190 ms por fotograma en un procesador de servidor de 2 núcleos). También la revisión sí/no con subida al servidor (los recortes llegan con el recuadro y el motivo), el rechazo de rutas y revisiones fuera del término municipal (una ruta simulada en Mislata), y una pasada completa de `retrain.py` contra el servidor local: descarga, ajuste fino, evaluación, exportación, actualización de `model.json` e incremento de la versión de caché. Los flujos de GitHub Actions no se han ejecutado en GitHub. No se ha probado en un móvil real ni en un autobús, ni se ha enviado nada a Ocoval.

## Licencia

BacheBus València © 2026 Juan Pedro Carbonell-Rivera, con licencia **Creative Commons Reconocimiento-NoComercial-CompartirIgual 4.0 Internacional (CC BY-NC-SA 4.0)**: se puede usar, copiar y adaptar citando la autoría, sin fines comerciales y compartiendo las adaptaciones con la misma licencia. Detalles en `LICENSE.md`.

No cubre los componentes de terceros, que mantienen la suya: ONNX Runtime Web (MIT, Microsoft), Leaflet (BSD-2), fflate (MIT), mapas y límite municipal © colaboradores de OpenStreetMap (ODbL). Tampoco cubre el modelo de `model/`: al estar entrenado con Ultralytics YOLO se rige por la AGPL-3.0, que no admite la restricción «no comercial» (ver `model/LICENSE-MODEL.md` y cómo evitarlo entrenando con un detector de licencia permisiva).
