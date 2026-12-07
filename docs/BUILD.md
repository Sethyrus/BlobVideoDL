# Ejecutar y compilar Blob Video DL

Si solo quieres usar la app, baja un instalador desde [Releases](https://github.com/Sethyrus/BlobVideoDL/releases/latest). Esta guía es para quien trabaja con el código o necesita resolver un problema con un paquete.

## Desarrollo local

```bash
npm ci
npm run dev
```

Abre <http://localhost:3000>. Para trabajar con la ventana de Electron, ejecuta `npm run electron:dev` en lugar de `npm run dev`.

La instalación prepara Chromium para desarrollo y FFmpeg en `vendor/ffmpeg/`. En Windows y Linux usa un binario LGPL de BtbN; en macOS lo compila y necesita las Command Line Tools de Xcode y `pkgconf`. El paquete de escritorio usa el navegador instalado en el sistema, no el Chromium de desarrollo.

## Paquetes de escritorio

Ejecuta el comando desde el sistema para el que quieres generar el paquete. Los archivos quedan en `release/`.

| Plataforma | Comando | Resultado |
| --- | --- | --- |
| Windows | `npm run dist:win` | Instalador NSIS |
| Linux | `npm run dist:linux` | AppImage y paquete `.deb` |
| macOS | `npm run dist:mac` | `.dmg` y `.zip` para Apple Silicon |

Usa `npm run electron:pack` si quieres probar el paquete del sistema actual sin generar un instalador. La app comprueba si hay una versión nueva en GitHub y avisa, pero no la instala por su cuenta.

### Linux

En SteamOS usa el AppImage, no el `.deb`. Si el AppImage no se monta, dale permiso de ejecución y extráelo con `./archivo.AppImage --appimage-extract` (sustituye `archivo.AppImage` por el nombre descargado). Después puedes abrir `squashfs-root/AppRun`.

### macOS

La app se firma de forma ad hoc, pero no está notarizada. Si macOS la bloquea y confías en la descarga, intenta abrirla y ve a **Ajustes del Sistema → Privacidad y seguridad → Abrir igualmente**. No hace falta desactivar Gatekeeper. [Guía de Apple](https://support.apple.com/es-es/102445).

## Comprobar un cambio

```bash
npm run test:unit
```

Para probar con páginas locales, deja `npm run dev` arrancado en `localhost:3000` y ejecuta `npm run test:fixtures` en otra terminal. Si estás cambiando el empaquetado, revisa también [el workflow de build](../.github/workflows/build.yml) y arranca el paquete de la plataforma correspondiente. Para las decisiones de arquitectura, consulta [AGENTS.md](../AGENTS.md).
