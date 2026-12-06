# Compatibilidad de vídeo

Estos resultados describen **casos concretos**, no webs enteras. La fecha es la de la última comprobación anotada. Las pruebas antiguas no indican número de versión; no las doy por repetidas en la versión actual.

| Qué se probó | Qué pasó | Última comprobación |
| --- | --- | --- |
| HLS con varias calidades | Descarga completa, de principio a fin | 2026-08-22 |
| HLS servido desde un reproductor incrustado | Dos descargas consecutivas del mismo enlace | 2026-08-23 |
| HLS con segmentos sin la extensión habitual | Se probó el análisis y la descarga con progreso | 2026-08-23 |
| Reproductor que necesita interacción antes de arrancar | Se probó el análisis y la descarga en ese caso | 2026-08-23 |
| Vídeo cuya dirección solo aparece al cargar el reproductor | Se probó el análisis, la miniatura y la descarga | 2026-08-23 |
| Página que no arrancaba en el análisis automático | Funcionó en una prueba manual en el sitio | 2026-11-04 |
| Servidor de vídeo con respuestas inconsistentes | Hay una comprobación anotada; no consta si incluyó una descarga completa | 2026-11-04 |
| MP4 grande que tarda en empezar | Se identificó el motivo de la demora; no consta una prueba completa | 2026-11-04 |
| HLS con manifiestos sin extensión | Análisis y descarga probados en local; falta confirmarlo en el sitio | 2026-11-05 |
| Vídeo DASH en una página que pide interacción | Detección y descarga probadas por separado; falta probar el flujo completo | Pendiente |
| Vídeo con DRM | No compatible | — |

## Anotar una nueva comprobación

Empieza con `npm run test:fixtures` para comprobar los casos locales. Si pruebas una página con contenido que tienes permiso para descargar, apunta **la versión**, **la fecha**, **lo que apareció al pulsar Buscar** y **si el MP4 terminó y se reprodujo**. Distingue una comprobación local de una en una web real. No pegues URLs privadas, credenciales ni datos de sesión.
