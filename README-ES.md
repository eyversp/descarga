<p align="center"><img src="icon-512.png" alt="Descarga" width="96" height="96"></p>

<h1 align="center">Descarga</h1>

<p align="center">Descarga el vídeo, el audio o la transcripción de la pestaña en la que estás, desde un panel lateral de Chrome.</p>

<p align="center">
<a href="https://eyversp.github.io/descarga/es/">Sitio web</a> ·
<a href="https://github.com/eyversp/descarga/releases/latest">Descargar</a> ·
<a href="README.md">Read in English</a>
</p>

<p align="center"><img src="assets/screenshots/panel-claro.png" alt="Panel lateral de Descarga con la pestaña actual, los botones Vídeo, Audio y Texto y una cola de descargas" width="100%"></p>

Descarga es una extensión de Chrome (Manifest V3) que añade un panel lateral para guardar lo que estás viendo. Elige Vídeo, Audio o Texto y pulsa Descargar. Un pequeño motor local en Node.js ejecuta [yt-dlp](https://github.com/yt-dlp/yt-dlp) y FFmpeg en tu equipo, de modo que nada pasa por un servidor nuestro.

> **Úsala con responsabilidad.** Descarga baja contenido con yt-dlp. Eres responsable de respetar las condiciones de uso de cada sitio y los derechos de autor. Está pensada para contenido que tienes derecho a guardar.

## Cómo funciona

```text
panel.html / panel.js  --HTTP-->  motor local (127.0.0.1:5241, solo esta extensión)  -->  yt-dlp, FFmpeg
background.js  --Native Messaging-->  extension/host/talaria-host.mjs  (arranca server/index.mjs)
```

Las extensiones de Chrome no pueden ejecutar programas, así que `extension/host/instalar.ps1` registra una sola vez un host de Native Messaging. Después Chrome arranca el motor cuando el panel lo necesita y lo cierra con el navegador. yt-dlp, FFmpeg y aria2c se descargan la primera vez en `bin/`.

## Funciones

- Vídeo, audio o transcripción de la pestaña actual, con calidad, contenedor (MP4 o MKV) y formato de audio (MP3, M4A, Opus, FLAC, WAV) a elegir.
- Cola de descargas con progreso, velocidad, pausa, reanudar y reintentar. Las playlists y los canales se expanden en la cola.
- Menú contextual en páginas y enlaces, y atajos: `Alt+Shift+D` abre el panel, `V`, `A` y `T` bajan vídeo, audio o transcripción.
- Una carpeta de salida por tipo, elegida con el selector de Windows.
- Historial con búsqueda y reproductor integrado para vídeo, audio y texto.
- Recorte por tiempo, subtítulos incrustados, salto de patrocinios y modo turbo opcional con aria2c.
- No repite lo que ya descargaste.
- Tema claro y oscuro según el sistema. La interfaz está en español.

## Por qué Descarga

Las extensiones de la Chrome Web Store tienen restricciones para descargar de algunos sitios de streaming; la versión para Chrome de [Video DownloadHelper](https://chromewebstore.google.com/detail/video-downloadhelper/lmjnegcaeklhafolokijcfjliaokphfk), por ejemplo, indica que no descarga de YouTube por esas restricciones. yt-dlp no tiene ese límite, pero es una herramienta de línea de comandos. Descarga pone yt-dlp detrás de un panel, a cambio de registrar el motor una vez y cargar la extensión desempaquetada.

## Instalación

Requisitos: Windows 10 u 11, Chrome 116 o superior (también Edge y Brave) y [Node.js](https://nodejs.org) 20 o superior.

1. Baja `descarga-<versión>-chrome.zip` de la [última versión](https://github.com/eyversp/descarga/releases/latest) y descomprímelo.
2. Clic derecho en `extension\host\instalar.ps1` y ejecútalo con PowerShell. Registra el motor. Vuelve a ejecutarlo si mueves la carpeta; con `-Quitar` lo desregistras.
3. Abre `chrome://extensions`, activa el modo desarrollador, pulsa Cargar descomprimida y elige la carpeta `extension`.
4. Pulsa el icono de Descarga.

`start.bat` abre `chrome://extensions` y la carpeta por ti, y ejecuta `instalar.ps1`.

La extensión mantiene un ID fijo (`gmgangilpefhcfckfdmnboapbahcdmop`) mediante el campo `key` de `manifest.json`. El motor solo acepta llamadas de ese ID y de la extensión compañera [Música](https://github.com/eyversp/musica).

## Privacidad y datos

El motor solo escucha en `127.0.0.1`. No hay cuenta ni telemetría. Los ajustes y el historial se guardan en `Documents\Talaria` y las descargas van a `Downloads\Talaria`, salvo que elijas otras carpetas; esos nombres vienen de un nombre anterior de la app. El registro del motor es `Documents\Talaria\motor.log`.

## Desarrollo y pruebas

```text
node --test tests/
```

El motor no tiene dependencias de npm. `node server/index.mjs --abrir` lo ejecuta con la interfaz web clásica de `public/`.

## Licencia

[MIT](LICENSE)
