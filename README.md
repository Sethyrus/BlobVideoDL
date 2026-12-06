# Blob Video DL

Herramienta personal para descargar vídeos que se reproducen mediante una URL `blob:` (típicamente vía `hls.js`/JWPlayer sobre HLS/MediaSource). En vez de esa URL `blob:` — que solo existe en la memoria de la pestaña que la creó y no es descargable desde fuera — se pega el enlace de la **página** que reproduce el vídeo, y la app abre esa página en un navegador real (headless) para observar qué stream pide de verdad el reproductor, y lo descarga.

## Instalación

```bash
npm install
```

Esto también descarga Chromium (solo para desarrollo; la app empaquetada usa el Chrome o Edge del sistema, o el navegador Chromium que elijas en Ajustes) y vendoriza un binario de ffmpeg en `vendor/ffmpeg/` (ver el porqué en [CLAUDE.md](./CLAUDE.md)). En Windows y Linux se descarga la variante LGPL de BtbN; en macOS se compila desde la fuente fijada un ffmpeg LGPL estático (necesita las Command Line Tools de Xcode y `pkgconf`; la primera vez tarda unos minutos y después se reutiliza).

## Uso

### Como web (navegador)

```bash
npm run dev
```

Abre `http://localhost:3000`, pega el enlace de la página del vídeo y pulsa Descargar. Verás una barra de progreso con el porcentaje real (calculado a partir de la duración del vídeo y lo que ffmpeg ya ha procesado, no una animación falsa), y un botón "Cancelar" que aborta de verdad la extracción/descarga y borra lo que se hubiera bajado hasta ese momento. El archivo terminado se descarga al navegador de la forma habitual.

### Como app de escritorio (Electron)

```bash
npm run electron:dev   # para desarrollar, con hot reload
npm run dist:win       # instalador NSIS de Windows en release/
npm run dist:linux     # AppImage + .deb en release/ (construir en Linux)
npm run dist:mac       # .dmg + .zip de macOS arm64 en release/ (construir en macOS)
```

`dist:win` produce un instalador NSIS en `release/` (`Blob Video DL Setup 1.0.0.exe`). No hay versión portable: el target `portable` de electron-builder se autoextrae entero en una carpeta temporal en cada arranque, lo que en un paquete de este tamaño supone varios minutos de espera cada vez. Para probar el paquete del sistema operativo en el que estés, sin instalador, usa `npm run electron:pack`.

En Linux, `dist:linux` genera un AppImage y un `.deb` en `release/`. El `.deb` es la opción recomendada en Ubuntu/Debian; el AppImage usa el runtime estático (sin `libfuse2`), así que funciona también en sistemas que solo traen FUSE 3 (Ubuntu 24.04+, SteamOS). Si el montaje fallara en algún equipo, `./Blob\ Video\ DL-1.0.0.AppImage --appimage-extract` una vez y luego `squashfs-root/AppRun` evita FUSE por completo. En las tres plataformas la app empaquetada usa el Chrome o Edge del sistema. En SteamOS no uses el `.deb` (es Arch): descarga el AppImage.

En macOS, `dist:mac` genera un `.dmg` y un `.zip` para **Apple Silicon (arm64)** en `release/`; no hay build para Intel. La app no está firmada con un Developer ID ni notarizada (no hay cuenta de desarrollador), así que Gatekeeper la bloqueará al descargarla: ábrela con clic derecho → **Abrir**, o tras copiarla a Aplicaciones ejecuta `xattr -cr "/Applications/Blob Video DL.app"`. El `.zip` es la vía más cómoda para aplicar ese `xattr`. La firma es *ad-hoc* (identifica el binario, no a un desarrollador) para que arranque de forma fiable en Apple Silicon.

La versión de escritorio añade un selector de carpeta nativo: ffmpeg escribe el `.mp4` directamente ahí, sin el paso intermedio de servirlo por HTTP y volver a "descargarlo" en el navegador. La última carpeta elegida se recuerda entre sesiones.

### Actualizaciones

La app de escritorio comprueba al arrancar si hay una versión más reciente en GitHub y, si la hay, muestra un aviso con **Descargar** (el archivo de tu plataforma) y **Ver release**. El aviso se puede descartar por versión. No instala nada por sí sola: en macOS la actualización silenciosa exige una firma de desarrollador (Squirrel.Mac) y la app es ad-hoc; en Windows/Linux tampoco se ha añadido un actualizador silencioso.

## Cómo funciona

1. Se abre la página en un navegador Chromium (Chrome/Edge del sistema, o el que elijas en Ajustes) en modo headless con `navigator.webdriver` camuflado (varios sitios rechazan inicializar el reproductor si detectan automatización).
2. Se observa la red hasta encontrar la primera petición a un `.m3u8`/`.mp4`.
3. Se descarga y remuxea con ffmpeg a un único `.mp4`, reenviando las cabeceras (Referer, User-Agent...) que usó el navegador — algunos CDN atan el token de acceso a ellas. El progreso se retransmite en tiempo real por Server-Sent Events mientras dura la descarga, y se puede cancelar en cualquier momento.

## Límites conocidos

- **Sin soporte para DRM** (Widevine/PlayReady/FairPlay). Si el vídeo está cifrado por DRM, no hay forma de descifrarlo sin las claves de licencia del dispositivo — esto no es una limitación técnica que se pueda arreglar con más ingeniería.
- **Frágil por diseño, como cualquier scraper de sitios de terceros** (yt-dlp incluido): un sitio puede cambiar su ofuscación o sus defensas anti-bot en cualquier momento. Ver [docs/SITES.md](./docs/SITES.md) para qué sitios están confirmados y cuáles no.
- **Uso personal**: pensado para contenido sobre el que tienes derecho a hacer una copia, no como servicio para terceros.

## Pendientes

Cabos sueltos conocidos, sin decisión o sin verificar todavía — no son bugs del código, son huecos de "alguien tiene que decidir/probar esto":

- **Empaquetado de Windows**: `npm run dist:win` se ha ejecutado con éxito en un host Windows real y genera el instalador NSIS. El flujo del asistente clásico (`oneClick: false` + elegir carpeta) todavía quiere un smoke test manual nuevo; el CI ya comprueba que el ffmpeg `lgpl-shared` empaquetado tiene los demuxers, protocolos y codecs que usa la app.
- **Empaquetado de Linux**: `npm run dist:linux` genera AppImage + `.deb` en un host Linux. El CI valida el paquete con un smoke test real bajo `xvfb` y, además, extrae y arranca el AppImage para comprobar su `.DirIcon`/`.desktop` y que el arranque no se degrada. El AppImage usa el runtime estático (sin `libfuse2`); el `.deb` no lo necesita. La publicación de un Release multi-OS sigue pendiente de decisión: de momento el workflow de Linux solo sube artifacts.
- **Empaquetado de macOS**: `npm run dist:mac` genera `.dmg` + `.zip` arm64. El CI lo valida con un smoke test real del `.app` y comprueba que el ffmpeg empaquetado es arm64 LGPL y solo enlaza librerías del sistema, además de montar el `.dmg` y verificar la firma ad-hoc. Sin Developer ID ni notarización, así que el primer arranque requiere el paso manual de Gatekeeper descrito arriba. Solo Apple Silicon.
- **Actualización automática**: hoy solo hay aviso + descarga. La instalación silenciosa (`electron-updater`) requeriría firma Developer ID y notarización en macOS; en Windows/Linux sería posible, pero añade dependencias y metadatos (`latest*.yml`/`.blockmap`) al Release.
- **Estado de los casos soportados**: ver [docs/SITES.md](./docs/SITES.md), un catálogo de comportamientos de sitios (sin nombres) con qué los resuelve y cómo probarlos en local (`npm run test:fixtures`). Es donde se mantiene esto actualizado — el estado de cada caso puede cambiar sin aviso.

## Licencia

MIT — ver [LICENSE](./LICENSE). Los binarios de ffmpeg que se vendorizan/empaquetan y la plantilla original de Expo se acreditan en [NOTICE](./NOTICE).

## Documentación

- [CLAUDE.md](./CLAUDE.md) / [AGENTS.md](./AGENTS.md) — arquitectura, decisiones técnicas y convenciones para quien (humano o agente) toque el código.
- [docs/SITES.md](./docs/SITES.md) — estado actual por sitio, y cómo comprobar uno nuevo.
