<p align="center"><img src="icon-512.png" alt="Descarga" width="96" height="96"></p>

<h1 align="center">Descarga</h1>

<p align="center">Download the video, audio or transcript of the tab you are on, from a Chrome side panel.</p>

<p align="center">
<a href="https://eyversp.github.io/descarga/">Website</a> ·
<a href="https://github.com/eyversp/descarga/releases/latest">Download</a> ·
<a href="README-ES.md">Leer en español</a>
</p>

<p align="center"><img src="assets/screenshots/panel-claro.png" alt="Descarga side panel with the current tab, Video, Audio and Text buttons and a download queue" width="100%"></p>

Descarga is a Chrome extension (Manifest V3) that adds a side panel for saving what you are watching. Pick Video, Audio or Text and press Download. A small local engine written in Node.js runs [yt-dlp](https://github.com/yt-dlp/yt-dlp) and FFmpeg on your computer, so nothing goes through a server of ours.

> **Use it responsibly.** Descarga downloads content with yt-dlp. You are responsible for respecting the terms of service of each site and for copyright. It is meant for content you have the right to save.

## How it works

```text
panel.html / panel.js  --HTTP-->  local engine (127.0.0.1:5241, this extension only)  -->  yt-dlp, FFmpeg
background.js  --Native Messaging-->  extension/host/talaria-host.mjs  (starts server/index.mjs)
```

Chrome extensions cannot run programs, so `extension/host/instalar.ps1` registers a Native Messaging host once. After that Chrome starts the engine when the panel needs it and stops it when the browser closes. yt-dlp, FFmpeg and aria2c are downloaded on first use into `bin/`.

## Features

- Video, audio or transcript of the current tab, with quality, container (MP4 or MKV) and audio format (MP3, M4A, Opus, FLAC, WAV) choices.
- A download queue with progress, speed, pause, resume and retry. Playlists and channels expand into the queue.
- Context menu on pages and links, and shortcuts: `Alt+Shift+D` opens the panel, `V`, `A` and `T` download video, audio or transcript.
- One output folder per type, chosen with the Windows folder picker.
- History with search and a built-in player for video, audio and text.
- Trim a clip by time, embed subtitles, skip sponsor segments, optional aria2c turbo mode.
- Skips what you have already downloaded.
- Light and dark themes that follow the system. The interface is in Spanish.

## Why Descarga

Extensions in the Chrome Web Store are restricted from downloading from some streaming sites; the Chrome version of [Video DownloadHelper](https://chromewebstore.google.com/detail/video-downloadhelper/lmjnegcaeklhafolokijcfjliaokphfk), for example, states that it does not download from YouTube because of those restrictions. yt-dlp has no such limit but is a command-line tool. Descarga puts yt-dlp behind a panel, at the cost of a one-time engine registration and loading the extension unpacked.

## Install

Requirements: Windows 10 or 11, Chrome 116 or later (Edge and Brave also work) and [Node.js](https://nodejs.org) 20 or later.

1. Download `descarga-<version>-chrome.zip` from the [latest release](https://github.com/eyversp/descarga/releases/latest) and unzip it.
2. Right-click `extension\host\instalar.ps1` and run it with PowerShell. This registers the engine. Run it again if you move the folder; use `-Quitar` to remove it.
3. Open `chrome://extensions`, turn on Developer mode, press Load unpacked and pick the `extension` folder.
4. Click the Descarga icon.

`start.bat` opens `chrome://extensions` and the folder for you, and runs `instalar.ps1`.

The extension keeps a fixed ID (`gmgangilpefhcfckfdmnboapbahcdmop`) through the `key` field in `manifest.json`. The engine accepts API calls only from that ID and from the companion extension [Música](https://github.com/eyversp/musica).

## Privacy and data

The engine listens only on `127.0.0.1`. There is no account and no telemetry. Settings and history are stored in `Documents\Talaria` and downloads go to `Downloads\Talaria` unless you choose other folders; those names come from an earlier name of the app. The engine log is `Documents\Talaria\motor.log`.

## Develop and test

```text
node --test tests/
```

The engine has no npm dependencies. `node server/index.mjs --abrir` runs it with the classic web interface in `public/`.

## License

[MIT](LICENSE)
