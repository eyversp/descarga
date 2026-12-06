# Descarga · extensión

Panel lateral de Chrome (estilo Apple) para bajar el vídeo, el audio o la transcripción de la pestaña en la que estás. No hay que abrir ninguna ventana ni consola: Chrome arranca el motor solo y lo cierra con el navegador.

## Instalar (una sola vez)

1. Clic derecho en `host\instalar.ps1` → **Ejecutar con PowerShell**. Registra el motor en Chrome, Edge y Brave.
2. `chrome://extensions` → modo desarrollador → **Cargar descomprimida** → esta carpeta `extension`.
3. Clic en el icono de Descarga: se abre el panel lateral.

Si mueves la carpeta `Descarga`, repite el paso 1. Para quitarlo: `instalar.ps1 -Quitar`.

## Usar

- **Panel:** elige Vídeo, Audio o Texto y pulsa Descargar. Cola con progreso, pausa, reanudar e historial.
- **Reproductor:** clic en una descarga terminada (cola o historial) y se abre una hoja abajo: el vídeo, el audio con su carátula o el texto con «Copiar texto». Escape o un clic fuera la cierran. Si Chrome no reproduce el formato (p. ej. algún MKV), lo avisa y deja «Abrir con el reproductor» de Windows.
- **Carpeta:** el icono de carpeta abre el Explorador delante de Chrome con el archivo seleccionado. Si el archivo ya no está, lo dice.
- **Clic derecho** en una página o un enlace → Descarga → vídeo, audio o transcripción.
- **Atajos:** Alt+Shift+D abre el panel · Alt+Shift+V vídeo · Alt+Shift+A audio · Alt+Shift+T transcripción.
- **Carpetas de salida (Ajustes):** una por tipo (Vídeos, Audios, Transcripciones). Cámbiala con el selector de Windows, escribe la ruta o elige una reciente. «Guardar en», en Descargar, cambia la del tipo elegido.
- **Transcripción:** guarda un `.txt` limpio a partir de los subtítulos del vídeo (los hechos a mano en tu idioma o la transcripción automática original). Si el vídeo no tiene, bájalo como audio y pásalo por Transcribe.

## Cómo funciona

```text
panel.html/js  ──HTTP──▶  motor (127.0.0.1:5241, solo esta extensión)  ──▶ yt-dlp · FFmpeg
background.js  ──Native Messaging──▶ host\talaria-host.mjs (arranca ..\server\index.mjs dentro)
```

- El ID de la extensión es fijo (`key` en `manifest.json`): `gmgangilpefhcfckfdmnboapbahcdmop`. El motor solo acepta toda su API desde ese ID.
- Registro del motor: `Documents\Talaria\motor.log`. Ajustes e historial: `Documents\Talaria`.
- Si Chrome se cierra con descargas en marcha, el motor las termina antes de salir.
- **Velocidad:** la transferencia ya va al tope de la conexión; lo que se recortó es la espera. yt-dlp va en versión carpeta (`bin\yt-dlp\`, arranca en 0,8 s frente a 1,9 s) y un vídeo suelto se lee y se baja en un solo proceso. YouTube tarda ~5 s en dar el primer byte porque es lo que tarda yt-dlp en extraerlo; el motor añade ~1 s. Las pausas anti-bloqueo de Instagram, TikTok y X solo se aplican a partir de 4 descargas del mismo sitio en 10 min.
- El panel reproduce desde `GET /api/media?id=<trabajo>` o `?f=<ruta del historial>` (con Range); solo sirve archivos que la propia app descargó. Si una ruta guardada se rompió (tildes mal codificadas o carpeta cambiada), el motor la encuentra por el `[id]` del nombre y repara el historial al arrancar.
- Necesita Node.js 20 o superior. `start.bat` sigue abriendo la versión web clásica si la quieres.
