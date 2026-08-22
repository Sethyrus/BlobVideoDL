# Estado por sitio

Este proyecto funciona con un **sniffer genérico** (`src/lib/extract/browser.ts`): abre la página en un Chromium headless real, camufla `navigator.webdriver`, y observa la primera petición de red a `.m3u8`/`.mp4` que hace el propio reproductor de la página. No hay lógica específica por sitio salvo que se indique lo contrario abajo.

Como cualquier scraper de sitios de terceros (yt-dlp incluido), esto es inherentemente frágil: un sitio puede cambiar su ofuscación, sus defensas anti-bot, o simplemente caerse, en cualquier momento. Esta tabla es el registro vivo de qué se ha comprobado y cuándo — actualízala cada vez que confirmes o rompas un sitio.

| Sitio | Estado | Método | Notas |
|---|---|---|---|
| `signed-site.example` | ✅ Confirmado (2026-08-22) | Genérico, sin cambios | Sirve un master `.m3u8` + variante 1080p vía CDN con token firmado (ligado a IP, expira ~8h). Descarga completa probada de extremo a extremo. |
| `packed-site.example` | ⚠️ Confirmado una vez (2026-08-22), luego dejó de encontrar el stream en 3 intentos seguidos (mismo día) | Genérico + camuflaje de `navigator.webdriver` | Sin camuflar `navigator.webdriver` el reproductor nunca se inicializaba (el sitio detecta automatización); con el camuflaje funcionó una vez igual que signed-site.example. Después, varios intentos contra el mismo enlace de prueba fallaron con "no se encontró .m3u8/.mp4" — probablemente por haber repetido peticiones a la misma URL muchas veces en poco tiempo (posible límite de tasa/anti-abuso), no confirmado. Pendiente: reintentar más adelante, o con un enlace distinto, antes de asumir que hace falta más que el sniffer genérico. |
| `example.net` | ⚠️ Sin confirmar | — | El enlace de prueba (`/e/<test-code>`) devolvió un 502 de Cloudflare ("Host: example.net — Error") en el momento de la prueba, es decir, el servidor de origen del propio sitio estaba caído — no es un bloqueo de nuestro método. Pendiente: reintentar con un enlace fresco para saber si el sniffer genérico basta aquí también. |

## Cómo comprobar un sitio nuevo o reintentar uno sin confirmar

1. Arranca el servidor: `npm run dev` (o `npm start` tras `npm run build`).
2. `curl -X POST http://localhost:3000/api/download -H "Content-Type: application/json" -d '{"url":"<url-de-la-página>"}' -o test.mp4`
3. Si falla con "No se encontró ninguna URL .m3u8/.mp4...": el sitio puede necesitar más tiempo de espera, un clic en un elemento concreto del reproductor, o exponer el vídeo solo dentro de un iframe anidado (revisar `page.frames()` en `browser.ts`) — no antes asumir que hace falta un extractor a medida.
4. Si el vídeo nunca se inicializa y hay señales de detección de bot: comprobar capturas de pantalla (`page.screenshot()`) y `navigator.webdriver` — puede hacer falta camuflaje adicional además del ya presente.
5. Actualiza la tabla de arriba con el resultado.
