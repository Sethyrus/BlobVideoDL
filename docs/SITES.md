# Estado por sitio

Este proyecto funciona con un **sniffer genérico** (`src/lib/extract/browser.ts`): abre la página en un Chromium headless real, camufla `navigator.webdriver`, y observa la primera petición de red a `.m3u8`/`.mp4` que hace el propio reproductor de la página. No hay lógica específica por sitio salvo que se indique lo contrario abajo.

Como cualquier scraper de sitios de terceros (yt-dlp incluido), esto es inherentemente frágil: un sitio puede cambiar su ofuscación, sus defensas anti-bot, o simplemente caerse, en cualquier momento. Esta tabla es el registro vivo de qué se ha comprobado y cuándo — actualízala cada vez que confirmes o rompas un sitio.

| Sitio | Estado | Método | Notas |
|---|---|---|---|
| `signed-site.example` | ✅ Confirmado (2026-08-22) | Genérico, sin cambios | Sirve un master `.m3u8` + variante 1080p vía CDN con token firmado (ligado a IP, expira ~8h). Descarga completa probada de extremo a extremo. |
| `packed-site.example` | ✅ Confirmado (2026-08-23) | Genérico + camuflaje de `navigator.webdriver` + fallback por script empaquetado | La URL firmada del `.m3u8` viaja incrustada en el HTML del iframe del reproductor (`/e/<code>`), ofuscada con Dean Edwards packer (`eval(function(p,a,c,k,e,d){...})`). El setup del JWPlayer corre una carrera contra su propio `jwplayer.js` y a veces nunca arranca (`jwplayer is not defined`), así que el sniffer de red se queda sin nada que oler — esto era lo que hacía al sitio parecer intermitente (no rate-limiting, como se sospechaba antes). `browser.ts` ahora desempaca ese payload como fallback cuando el sniffing falla; verificado end-to-end con 2 descargas consecutivas del mismo enlace. |
| `example.net` | ⚠️ Sin confirmar | — | El enlace de prueba (`/e/<test-code>`) devolvió un 502 de Cloudflare ("Host: example.net — Error") en el momento de la prueba, es decir, el servidor de origen del propio sitio estaba caído — no es un bloqueo de nuestro método. Pendiente: reintentar con un enlace fresco para saber si el sniffer genérico basta aquí también. |

## Cómo comprobar un sitio nuevo o reintentar uno sin confirmar

1. Arranca el servidor: `npm run dev` (o `npm start` tras `npm run build`).
2. `curl -X POST http://localhost:3000/api/download -H "Content-Type: application/json" -d '{"url":"<url-de-la-página>"}' -o test.mp4`
3. Si falla con "No se encontró ninguna URL .m3u8/.mp4...": el sitio puede necesitar más tiempo de espera, un clic en un elemento concreto del reproductor, o exponer el vídeo solo dentro de un iframe anidado (revisar `page.frames()` en `browser.ts`) — no antes asumir que hace falta un extractor a medida.
4. Si el vídeo nunca se inicializa y hay señales de detección de bot: comprobar capturas de pantalla (`page.screenshot()`) y `navigator.webdriver` — puede hacer falta camuflaje adicional además del ya presente.
5. Actualiza la tabla de arriba con el resultado.
