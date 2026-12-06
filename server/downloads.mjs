// Descarga - gestor de descargas.
//
// Cada video es un proceso de yt-dlp, pero no se lanzan todos a la vez: una
// playlist de 200 tumbaria el equipo y YouTube responderia con 429. Un
// planificador abre tantos huecos como permita el ajuste de simultaneas y va
// sacando de la cola. Si algo falla, se intenta arreglar solo antes de avisar.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { toolPath, updateYtDlp } from './tools.mjs'

export const jobs = new Map()

// ------------------------------------------------- sesion y limites por sitio

// Sitios donde la extension pasa tu sesion de Chrome (Chrome cifra sus cookies y
// --cookies-from-browser chrome suele fallar en Windows). Igual que extension/background.js
export const SITIOS = ['instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'facebook.com', 'threads.net', 'youtube.com', 'vimeo.com']
// shortcut: cifras prudentes estimadas (las plataformas no publican sus limites); ajustar si bloquean antes
const LIMITES = { 'instagram.com': [2, 30], 'facebook.com': [2, 30], 'threads.net': [2, 30], 'tiktok.com': [3, 60], 'x.com': [3, 60], 'twitter.com': [3, 60] }    // sitio: [a la vez, por hora]
const PAUSAS = ['--sleep-requests', '1', '--sleep-interval', '2', '--max-sleep-interval', '6']

export function sitioDe(url) {
  let host = ''
  try { host = new URL(url).hostname.toLowerCase() } catch { host = String(url || '').replace(/^\./, '').toLowerCase() }
  return SITIOS.find((s) => host === s || host.endsWith('.' + s)) || host
}

/** Sustituye en un cookies.txt (formato Netscape, el que lee yt-dlp) las cookies de un sitio y conserva las demas. */
export function fusionarCookies(texto, sitio, cookies) {
  const limpio = (v) => String(v ?? '').replace(/[\t\r\n]/g, '')
  const otras = String(texto || '').split(/\r?\n/).filter((l) => !l.startsWith('#') && l.split('\t').length === 7 && sitioDe(l.split('\t')[0]) !== sitio)
  const nuevas = cookies
    .filter((c) => c && typeof c.domain === 'string' && sitioDe(c.domain) === sitio && c.name)    // solo cookies del propio sitio
    .map((c) => [limpio(c.domain), c.domain.startsWith('.') ? 'TRUE' : 'FALSE', limpio(c.path) || '/', c.secure ? 'TRUE' : 'FALSE', Math.floor(Number(c.expirationDate) || 0), limpio(c.name), limpio(c.value)].join('\t'))
  return ['# Netscape HTTP Cookie File', ...otras, ...nuevas, ''].join('\n')
}

let archivoCookies = null
export const usarCookies = (f) => { archivoCookies = f }

/** Copia por proceso: yt-dlp reescribe el archivo al cerrar y varios a la vez lo corromperian. */
function copiaCookies(url) {
  if (!archivoCookies || !SITIOS.includes(sitioDe(url)) || !fs.existsSync(archivoCookies)) return null
  const tmp = path.join(os.tmpdir(), `talaria-cookies-${randomUUID()}.txt`)
  fs.copyFileSync(archivoCookies, tmp)
  return tmp
}
const borrar = (f) => { if (f) fsp.rm(f, { force: true }).catch(() => {}) }

const listeners = new Set()
export function onJobChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
const publicJob = ({ proc, infoJson, log, cookies, ...rest }) => rest
function emit(job) {
  for (const fn of listeners) { try { fn(publicJob(job)) } catch (e) { console.warn('  [aviso] oyente de descargas:', e.message) } }
}
function update(job, patch) {
  Object.assign(job, patch)
  emit(job)
}

export const snapshot = () => [...jobs.values()].map(publicJob).sort((a, b) => a.createdAt - b.createdAt)

const TERMINADOS = ['listo', 'error', 'cancelado', 'pausado']
const activos = () => [...jobs.values()].filter((j) => j.proc || j.status === 'esperando')
export const hayActivos = () => activos().length > 0

// ------------------------------------------------------------------ formatos

const ALTURAS = { 4320: 4320, 2160: 2160, 1440: 1440, 1080: 1080, 720: 720, 480: 480 }

function videoFormat(quality, container) {
  const h = ALTURAS[quality]
  const cap = h ? `[height<=${h}]` : ''
  if (container === 'mp4') {
    // Pistas ya compatibles con MP4: asi no hay que recodificar nada.
    return [`bv*${cap}[vcodec^=avc1][ext=mp4]+ba[ext=m4a]`, `bv*${cap}[ext=mp4]+ba[ext=m4a]`, `bv*${cap}+ba`, `b${cap}`, 'b'].join('/')
  }
  return [`bv*${cap}+ba`, `b${cap}`, 'b'].join('/')    // MKV: AV1/VP9 + Opus, lo mejor que haya
}

// Pista de origen segun el formato pedido: si ya coincide, -x solo cambia el
// contenedor (instantaneo) en vez de recodificar todo el audio.
const ORIGEN_AUDIO = {
  m4a: 'ba[ext=m4a]/ba[acodec^=mp4a]/ba/b',
  opus: 'ba[acodec=opus]/ba/b',
  original: 'ba/b',
}
function audioArgs(format) {
  const base = ['-f', ORIGEN_AUDIO[format] || 'ba[acodec=opus]/ba/b', '-x', '--audio-quality', '0']
  return [...base, '--audio-format', format === 'original' ? 'best' : format]
}

// Instagram, TikTok o X solo se frenan con pausas cuando ya van varias seguidas:
// una descarga suelta no tiene por que esperar 2-6 s.
const conPrisa = (sitio) => ((lanzados[sitio] || []).filter((t) => t > Date.now() - 600e3).length || 0) < 4

// Videos sueltos: se descargan en un solo paso, sin leer antes el enlace aparte.
// Lo que puede ser una playlist o un carrusel (/p/ de Instagram, hilos de X) sigue el camino largo.
const SUELTOS = [
  /^https?:\/\/(www\.|m\.|music\.)?youtube\.com\/(watch\?|shorts\/|live\/)/i,
  /^https?:\/\/youtu\.be\//i,
  /^https?:\/\/(www\.)?tiktok\.com\/@[^/]+\/video\/\d+/i,
  /^https?:\/\/(vm|vt)\.tiktok\.com\//i,
  /^https?:\/\/(www\.)?instagram\.com\/(reel|reels)\/[\w-]+/i,
  /^https?:\/\/(www\.)?vimeo\.com\/\d+\/?(\?|$)/i,
  /^https?:\/\/(www\.|m\.)?facebook\.com\/reel\/\d+/i,
]
export function esVideoSuelto(url) {
  if (!SUELTOS.some((re) => re.test(url))) return false
  return !/[?&]list=/.test(url)          // un video dentro de una playlist: mejor leerla
}
export function idYoutube(url) {
  const m = String(url).match(/(?:v=|youtu\.be\/|shorts\/|live\/)([\w-]{11})/)
  return m ? m[1] : null
}

let comprobarRepetido = () => null
/** index.mjs decide si un video ya esta en el historial (en descargas directas se sabe al leerlo). */
export function alComprobarRepetido(fn) { comprobarRepetido = fn }

// Musica: "Artista - Cancion.mp3", sin el [id] de YouTube
function nombreDe(job) {
  if (job.mode !== 'audio' || job.fuente === 'youtube') return '%(title)s [%(id)s].%(ext)s'
  if (job.spotify) return `${job.title.replace(/%/g, '%%').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 170)}.%(ext)s`
  return '%(artist,uploader)s - %(track,title)s.%(ext)s'
}
// La miniatura de YouTube Music es la portada con franjas: se recorta al cuadrado
const CARATULA_CUADRADA = ['--convert-thumbnails', 'jpg', '--ppa', `ThumbnailsConvertor+ffmpeg_o:-c:v mjpeg -vf crop="'if(gt(ih,iw),iw,ih)':'if(gt(iw,ih),ih,iw)'"`]

const INFO_DIRECTA = '@@J%(.{id,title,thumbnail,duration,uploader,channel})j'

const PROGRESO =
  'download:@@%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|' +
  '%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s'

// --------------------------------------------------------- transcripcion

// Se baja UNA sola pista: pedir varias (o las traducidas por YouTube) acaba en 429.
// Orden: subtitulos hechos a mano en el idioma pedido, despues los del idioma del
// video, despues la transcripcion automatica original (nunca una traduccion).
export function elegirPista(info, pedido) {
  const manual = Object.keys(info?.subtitles || {}).filter((k) => k !== 'live_chat')
  const auto = Object.keys(info?.automatic_captions || {})
  const idioma = String(info?.language || '').split('-')[0]
  const de = (k, l) => k === l || k.startsWith(l + '-')     // es, es-419, es-ES
  const L = pedido === 'orig' ? null : pedido
  return [
    L && manual.find((k) => k === L), L && manual.find((k) => de(k, L)),
    idioma && manual.find((k) => de(k, idioma)),
    auto.find((k) => k.endsWith('-orig')),
    idioma && auto.find((k) => k === idioma),
    auto.find((k) => !k.includes('-')),                      // sin traducir: "en", no "es-en"
    manual[0],
  ].find(Boolean) || null
}
const exacto = (k) => '^' + k.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&') + '$'

function textoArgs(job, cfg) {
  const args = [
    '--ignore-config', '--encoding', 'utf-8', '--no-playlist', '--newline', '--no-warnings', '--no-color',
    '--js-runtimes', `node:${process.execPath}`,
    '--skip-download', '--no-simulate', '--print', '@@N%(filename)s',
    '--write-subs', '--write-auto-subs', '--sub-format', 'vtt/srt/best',
    // Sin pista en el idioma pedido se prueba con todas (fuera de YouTube suelen ser pocas)
    // Sin informacion previa (videos de una playlist) se prueba con patrones prudentes
    '--sub-langs', job.pista ? exacto(job.pista) : job.subsTodo ? '.*-orig' : `${job.subLang === 'orig' ? 'en' : job.subLang},.*-orig`,
    '--windows-filenames', '--trim-filenames', '180',
    '-P', job.outDir, '-o', '%(title)s [%(id)s].%(ext)s',
  ]
  if (cfg.cookiesFromBrowser) args.push('--cookies-from-browser', cfg.cookiesFromBrowser)
  else if (job.cookies) args.push('--cookies', job.cookies)
  if (LIMITES[job.sitio] && !conPrisa(job.sitio)) args.push(...PAUSAS)
  if (job.infoJson && fs.existsSync(job.infoJson) && !job.intentos) args.push('--load-info-json', job.infoJson)
  else args.push('--', job.url)
  return args
}

const SIN_SUBS = 'Este vídeo no tiene subtítulos ni transcripción automática. Bájalo como audio y pásalo por Transcribe.'
const ENTIDADES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&quot;': '"', '&#39;': "'" }
/** VTT o SRT -> texto corrido en parrafos, sin tiempos ni las lineas repetidas de los subtitulos automaticos. */
export function subtitulosATexto(crudo) {
  const lineas = []
  for (let l of String(crudo).replace(/^﻿/, '').split(/\r?\n/)) {
    l = l.trim()
    if (!l || /-->/.test(l) || /^\d+$/.test(l) || /^(WEBVTT|Kind:|Language:|NOTE\b|STYLE\b|REGION\b)/.test(l)) continue
    l = l.replace(/<[^>]*>/g, '').replace(/&[#\w]+;/g, (e) => ENTIDADES[e] ?? e).replace(/\s+/g, ' ').trim()
    if (!l || l === lineas[lineas.length - 1] || /^\[[^\]]*\]$/.test(l)) continue    // repetida o [Música]
    lineas.push(l)
  }
  const frases = lineas.join(' ').split(/(?<=[.!?…])\s+/)
  const parrafos = []
  let actual = []
  let palabras = 0
  for (const f of frases) {
    actual.push(f)
    palabras += f.split(' ').length
    if ((actual.length >= 4 && palabras >= 40) || palabras >= 90) { parrafos.push(actual.join(' ')); actual = []; palabras = 0 }
  }
  if (actual.length) parrafos.push(actual.join(' '))
  return parrafos.join('\n\n')
}

/** Elige la mejor pista descargada, la pasa a .txt y borra los subtitulos sueltos. */
async function guardarTranscripcion(job) {
  if (!job.base) return null
  const dir = path.dirname(job.base)
  const nombre = path.basename(job.base)
  const pistas = (await fsp.readdir(dir).catch(() => []))
    .filter((f) => f.startsWith(nombre + '.') && /\.(vtt|srt)$/i.test(f))
  if (!pistas.length) return null
  const lang = (f) => f.slice(nombre.length + 1).replace(/\.(vtt|srt)$/i, '')
  const pedido = job.subLang === 'orig' ? null : job.subLang
  const puntos = (f) => {
    const l = lang(f)
    if (pedido && l === pedido) return 0
    if (pedido && l.startsWith(pedido + '-') && !l.endsWith('-orig')) return 1
    if (l.endsWith('-orig')) return pedido ? 2 : 0
    return 3
  }
  pistas.sort((a, b) => puntos(a) - puntos(b))
  const elegida = pistas[0]
  const texto = subtitulosATexto(await fsp.readFile(path.join(dir, elegida), 'utf8'))
  for (const f of pistas) await fsp.rm(path.join(dir, f), { force: true }).catch(() => {})
  if (!texto.trim()) return null
  const destino = path.join(dir, `${nombre}.txt`)
  const cabecera = `${job.title}\n${job.url}\nIdioma: ${lang(elegida)}${job.uploader ? ` · ${job.uploader}` : ''}\n\n`
  await fsp.writeFile(destino, cabecera + texto + '\n', 'utf8')
  return destino
}

export function buildArgs(job, cfg) {
  if (job.mode === 'texto') return textoArgs(job, cfg)
  const ffmpeg = toolPath('ffmpeg')
  const args = [
    '--ignore-config', '--encoding', 'utf-8', '--no-playlist', '--newline', '--no-warnings', '--no-color',
    '--no-quiet', '--progress', '--progress-template', PROGRESO,
    '--print', 'after_move:@@F%(filepath)s', ...(job.directo ? ['--print', INFO_DIRECTA] : []),
    '--retries', '10', '--fragment-retries', '10', '--continue',
    '--windows-filenames', '--trim-filenames', '180',
    // Node ya esta aqui: yt-dlp lo usa para resolver el reto de YouTube y asi
    // ver todos los formatos sin instalar otro runtime de JavaScript.
    '--js-runtimes', `node:${process.execPath}`,
    '-P', job.outDir,
    '-o', nombreDe(job),
    '--embed-metadata',
  ]
  if (ffmpeg) args.push('--ffmpeg-location', path.dirname(ffmpeg))
  // Con datos de Spotify la caratula del album la pone spotify.mjs al terminar
  if (!(job.mode === 'audio' && job.format === 'wav') && !job.spotify) args.push('--embed-thumbnail')
  if (job.mode === 'audio' && job.fuente === 'ytmusic' && !job.spotify) args.push(...CARATULA_CUADRADA)
  if (job.busqueda) args.push('--playlist-items', '1')

  // Un recorte lo baja ffmpeg, no se puede acelerar con aria2c
  const seccion = job.clip && (job.clip.desde || job.clip.hasta)
  if (job.useAria2 && !seccion && toolPath('aria2c')) {
    args.push('--downloader', toolPath('aria2c'),
      '--downloader-args', 'aria2c:-x16 -s16 -k1M --min-split-size=1M --file-allocation=none --console-log-level=warn')
  } else if (!seccion) {
    args.push('-N', String(cfg.fragments || 16), '--http-chunk-size', '10M')
  }

  if (job.mode === 'audio') {
    args.push(...audioArgs(job.format || 'mp3'))
  } else {
    args.push('-f', videoFormat(job.quality || 'best', job.container || 'mp4'))
    args.push('--merge-output-format', job.container || 'mp4')
    if (job.subs) args.push('--embed-subs', '--sub-langs', 'es.*,en.*', '--write-auto-subs')
  }

  if (seccion) args.push('--download-sections', `*${job.clip.desde || '0:00'}-${job.clip.hasta || 'inf'}`, '--force-keyframes-at-cuts')
  if (job.sponsor) args.push('--sponsorblock-remove', 'sponsor,selfpromo,interaction')
  if (cfg.rateLimit) args.push('-r', String(cfg.rateLimit))
  if (cfg.cookiesFromBrowser) args.push('--cookies-from-browser', cfg.cookiesFromBrowser)
  else if (job.cookies) args.push('--cookies', job.cookies)
  if (LIMITES[job.sitio] && !conPrisa(job.sitio)) args.push(...PAUSAS)
  if (job.cliente) args.push('--extractor-args', `youtube:player_client=${job.cliente}`)

  // La informacion ya leida al resolver evita repetir la extraccion: arranca antes.
  if (job.infoJson && fs.existsSync(job.infoJson) && !job.intentos) args.push('--load-info-json', job.infoJson)
  else args.push('--', job.url)
  return args
}

// ----------------------------------------------------------------- resolver

const entorno = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }

function limpiarError(texto) {
  const linea = String(texto || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^error/i.test(l)).pop()
  return (linea || '').replace(/^ERROR:\s*/i, '')
}

// Leer un enlace resuelve el reto de JavaScript de YouTube y gasta CPU: con todos
// a la vez, el primero tarda el triple en empezar.
const LECTORES = Math.max(2, Math.min(4, Math.floor((os.cpus().length || 4) / 2)))
let leyendo = 0
const turnos = []
async function conTurno(fn) {
  if (leyendo >= LECTORES) await new Promise((r) => turnos.push(r))
  leyendo++
  try {
    return await fn()
  } finally {
    leyendo--
    turnos.shift()?.()
  }
}

/** Devuelve 1 entrada o N si es playlist o canal. */
export const resolveEntries = (url, cfg = {}) => conTurno(() => leerEnlace(url, cfg))

async function leerEnlace(url, cfg) {
  const yt = toolPath('yt-dlp')
  if (!yt) throw new Error('yt-dlp no esta disponible')
  const args = ['--ignore-config', '--encoding', 'utf-8', '--no-warnings', '--no-color', '--flat-playlist', '--dump-single-json',
    '--skip-download', '--js-runtimes', `node:${process.execPath}`]
  const cookies = cfg.cookiesFromBrowser ? null : copiaCookies(url)
  if (cfg.cookiesFromBrowser) args.push('--cookies-from-browser', cfg.cookiesFromBrowser)
  else if (cookies) args.push('--cookies', cookies)
  args.push('--', url)
  let errores = ''
  const salida = await new Promise((resolve, reject) => {
    execFile(yt, args, { windowsHide: true, maxBuffer: 1 << 27, env: entorno, encoding: 'utf8', timeout: 180000 }, (err, stdout, stderr) => {
      borrar(cookies)
      errores = stderr
      if (err && !stdout) return reject(new Error(traducirError(limpiarError(stderr) || err.message)))
      resolve(stdout)
    })
  })
  let data = null
  try {
    data = JSON.parse(salida)
  } catch { /* abajo */ }
  // yt-dlp escribe "null" cuando no puede con el enlace: el motivo esta en stderr
  if (!data) throw new Error(traducirError(limpiarError(errores) || 'No se pudo leer la información del enlace'))
  const aEntrada = (e) => ({
    url: e.webpage_url || e.url || (e.id ? `https://www.youtube.com/watch?v=${e.id}` : url),
    title: e.title || 'Sin titulo',
    id: e.id || null,
    duration: e.duration || null,
    uploader: e.uploader || e.channel || e.playlist_uploader || null,
    thumbnail: e.thumbnail || (e.thumbnails?.length ? e.thumbnails[e.thumbnails.length - 1].url : e.id && /youtu/.test(url) ? `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg` : null),
  })
  if (Array.isArray(data.entries)) {
    return { playlist: data.title || null, entries: data.entries.filter(Boolean).map(aEntrada) }
  }
  let infoJson = null
  if (data.formats) {
    infoJson = path.join(os.tmpdir(), `talaria-info-${randomUUID()}.json`)
    await fsp.writeFile(infoJson, salida, 'utf8').catch(() => { infoJson = null })
  }
  return { playlist: null, entries: [{ ...aEntrada(data), infoJson }] }
}

// ---------------------------------------------------------------- errores

const MENSAJES = [
  [/sign in to confirm|not a bot/i, 'YouTube pide iniciar sesión. Abre YouTube en Chrome con la extensión de Descarga (o elige un navegador en Ajustes → Cookies) y reintenta.'],
  [/logged.?in|login required|use --cookies|rate.?limit|401|unauthorized/i, 'Este sitio pide iniciar sesión. Ábrelo en Chrome con la extensión de Descarga (o elige un navegador en Ajustes → Cookies) y reintenta.'],
  [/age.?restrict|confirm your age/i, 'Vídeo con restricción de edad. Elige un navegador en Ajustes → Cookies y reintenta.'],
  [/could not copy .*cookie|could not find .*cookies/i, 'No se pudieron leer las cookies: cierra ese navegador o usa Firefox.'],
  [/private video/i, 'Vídeo privado. Si tienes acceso, activa las cookies en Ajustes.'],
  [/video unavailable|not available in your country/i, 'El vídeo no está disponible (borrado o bloqueado en tu país).'],
  [/unsupported url/i, 'Este sitio todavía no está soportado por yt-dlp.'],
  [/no space left/i, 'No queda espacio en el disco de destino.'],
]
export function traducirError(msg) {
  for (const [re, txt] of MENSAJES) if (re.test(msg)) return txt
  return msg
}

const ES_COOKIES = /sign in|logged.?in|login required|age.?restrict|private video|cookie|members.only/i
const ES_LIMITE = /HTTP Error 429|too many requests/i
const ES_ROTURA = /HTTP Error 403|requested format is not available|unable to extract|nsig|signature|player response|SABR/i

// --------------------------------------------------------------- planificador

let cfgActual = {}

function limite(cfg) {
  const p = cfg.parallel
  if (p === 'inf') return Infinity
  const n = Number(p)
  if (n > 0) return n
  return Math.max(3, Math.min(8, Math.floor((os.cpus().length || 4) / 2)))     // auto
}

const lanzados = {}    // sitio limitado -> horas de arranque de la ultima hora

function bombear() {
  const cupo = limite(cfgActual)
  const ahora = Date.now()
  let enMarcha = 0
  const porSitio = {}
  for (const j of jobs.values()) if (j.proc) { enMarcha++; porSitio[j.sitio] = (porSitio[j.sitio] || 0) + 1 }
  for (const job of jobs.values()) {
    if (enMarcha >= cupo) break
    if (job.status !== 'en cola' || job.proc || job.noAntes > ahora) continue
    const lim = LIMITES[job.sitio]
    if (lim) {
      // Instagram, TikTok o X bloquean la cuenta un rato si se les pide demasiado
      if ((porSitio[job.sitio] || 0) >= lim[0]) continue
      const hora = (lanzados[job.sitio] = (lanzados[job.sitio] || []).filter((t) => t > ahora - 3600e3))
      if (hora.length >= lim[1]) {
        const fase = `máximo ${lim[1]} por hora en ${job.sitio}: espera para no bloquear tu cuenta`
        if (job.phase !== fase) update(job, { phase: fase, noAntes: hora[0] + 3600e3 })
        continue
      }
      hora.push(ahora)
    }
    arrancar(job, cfgActual)
    enMarcha++
    porSitio[job.sitio] = (porSitio[job.sitio] || 0) + 1
  }
}

setInterval(bombear, 2000).unref()      // despierta a los que esperaban por un 429

// ----------------------------------------------------------------- ejecucion

export function createJob(entry, opts) {
  const job = {
    id: randomUUID(),
    url: entry.url, videoId: entry.id || null, sitio: sitioDe(entry.url),
    title: entry.title || entry.url,
    thumbnail: entry.thumbnail || null,
    duration: entry.duration || null,
    uploader: entry.uploader || null,
    playlist: opts.playlist || null,
    infoJson: entry.infoJson || null,
    mode: opts.mode || 'video', quality: opts.quality || 'best', container: opts.container || 'mp4',
    format: opts.format || 'mp3', subLang: opts.subLang || 'es', subs: !!opts.subs, useAria2: !!opts.useAria2, sponsor: !!opts.sponsor,
    clip: opts.clip || null, fuente: opts.fuente || 'youtube',
    spotify: entry.spotify || null, busqueda: !!entry.busqueda, consulta: entry.consulta || null,
    outDir: opts.outDir,
    status: opts.status || 'en cola', phase: opts.phase || '', pct: 0, speed: null, eta: null,
    downloaded: 0, total: null, filepath: null, error: null,
    log: [], intentos: 0, cliente: null, actualizado: false, noAntes: 0,
    createdAt: Date.now(), finishedAt: null, proc: null,
  }
  jobs.set(job.id, job)
  emit(job)
  return job
}

export function encolar(job, cfg) {
  cfgActual = cfg
  update(job, { status: 'en cola', phase: '', error: null })
  bombear()
}

export function setConfig(cfg) {
  cfgActual = cfg
  bombear()
}

export const claveDe = (j) => [j.videoId || j.url, j.mode, j.mode === 'audio' ? j.format : j.mode === 'texto' ? j.subLang : j.quality, j.mode === 'video' ? j.container : '', j.clip ? `${j.clip.desde}-${j.clip.hasta}` : ''].join('|')

let alTerminar = () => {}
let antesDeTerminar = async () => {}
/** index.mjs etiqueta con los datos de Spotify antes de marcarla lista. */
export function alAntesDeTerminar(fn) { antesDeTerminar = fn }
export function onFinished(fn) { alTerminar = fn }

function terminarBien(job) {
  update(job, { status: 'listo', phase: '', pct: 100, speed: null, eta: null, finishedAt: Date.now() })
  alTerminar(job)
  borrarInfo(job)
}

function borrarInfo(job) {
  if (job.infoJson) fsp.rm(job.infoJson, { force: true }).catch(() => {})
  job.infoJson = null
}

function arrancar(job, cfg) {
  const yt = toolPath('yt-dlp')
  if (!yt) return update(job, { status: 'error', error: 'yt-dlp no está disponible' })
  if (job.mode === 'texto' && job.pista === undefined && job.infoJson && fs.existsSync(job.infoJson)) {
    try { job.pista = elegirPista(JSON.parse(fs.readFileSync(job.infoJson, 'utf8')), job.subLang) } catch { job.pista = undefined }
    if (job.pista === null) {
      borrarInfo(job)
      return update(job, { status: 'error', error: SIN_SUBS, finishedAt: Date.now() })
    }
  }
  update(job, { status: 'descargando', phase: job.mode === 'texto' ? 'buscando la transcripción' : 'iniciando', error: null })
  job.cookies = cfg.cookiesFromBrowser ? null : copiaCookies(job.url)
  const cookiesDeEste = job.cookies
  const proc = spawn(yt, buildArgs(job, cfg), { windowsHide: true, env: entorno })
  job.proc = proc

  const alLinea = (linea) => {
    if (!linea) return
    // taskkill tarda: lo que aun llegue de un proceso parado no cambia su estado
    if (job.proc !== proc || job.status === 'pausado' || job.status === 'cancelado' || job.repetido) return
    if (linea.startsWith('@@F')) { job.filepath = linea.slice(3).trim(); return }
    if (linea.startsWith('@@J')) {
      // Descarga directa: los datos del video llegan aqui, sin lectura previa
      let d = {}
      try { d = JSON.parse(linea.slice(3)) } catch { return }
      const buscado = job.url.startsWith('ytsearch') || job.busqueda
      Object.assign(job, {
        url: buscado && d.id ? `https://${job.busqueda ? 'music' : 'www'}.youtube.com/watch?v=${d.id}` : job.url,    // busqueda por nombre: el historial guarda el video real
        videoId: d.id || job.videoId, busqueda: false,
        ...(job.spotify ? {} : { title: d.title || job.title, duration: d.duration || job.duration, uploader: d.uploader || d.channel || job.uploader }),
        thumbnail: job.thumbnail || d.thumbnail || null,
      })
      const previo = comprobarRepetido(job)
      if (previo) {
        job.repetido = true
        matar(proc)
        return update(job, { status: 'listo', phase: 'ya estaba descargado', pct: 100, filepath: previo, finishedAt: Date.now() })
      }
      return update(job, {})
    }
    if (linea.startsWith('@@N')) { job.base = path.resolve(job.outDir, linea.slice(3).trim()).replace(/\.[^.\\/]+$/, ''); return }
    if (linea.startsWith('@@')) {
      const [estado, bajado, total, estimado, veloc, eta, fi, fc] = linea.slice(2).split('|')
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)
      const tot = num(total) ?? num(estimado)
      const dl = num(bajado) ?? 0
      let pct = tot ? (dl / tot) * 100 : job.pct
      if (!tot && num(fc)) pct = ((num(fi) || 0) / num(fc)) * 100
      const ahora = Date.now()
      if (estado !== 'finished' && ahora - (job._ultimo || 0) < 200) return    // no saturar la pagina
      job._ultimo = ahora
      update(job, { status: 'descargando', phase: 'descargando', pct: Math.max(0, Math.min(100, Math.round(pct * 10) / 10)), speed: num(veloc), eta: num(eta), downloaded: dl, total: tot })
      return
    }
    if (/\[Merger\]|Merging formats/.test(linea)) update(job, { status: 'uniendo', phase: 'uniendo vídeo y audio', pct: 99, speed: null, eta: null })
    else if (linea.includes('[ExtractAudio]')) update(job, { status: 'convirtiendo', phase: 'extrayendo audio', pct: 99, speed: null, eta: null })
    else if (/\[EmbedThumbnail\]|\[Metadata\]|\[EmbedSubtitle\]/.test(linea)) update(job, { status: 'convirtiendo', phase: 'incrustando metadatos', pct: 99, speed: null, eta: null })
    else if (linea.includes('[ModifyChapters]') || linea.includes('[SponsorBlock]')) update(job, { status: 'convirtiendo', phase: 'quitando patrocinios', speed: null, eta: null })
    job.log.push(linea)
    if (job.log.length > 200) job.log.shift()
  }
  const conectar = (flujo) => {
    let resto = ''
    flujo.setEncoding('utf8')
    flujo.on('data', (trozo) => {
      resto += trozo
      const lineas = resto.split(/\r?\n/)
      resto = lineas.pop() ?? ''
      for (const l of lineas) alLinea(l.trim())
    })
  }
  conectar(proc.stdout)
  conectar(proc.stderr)

  proc.on('error', (err) => {
    borrar(cookiesDeEste)
    if (job.proc !== proc) return
    job.proc = null
    update(job, { status: 'error', error: err.message, finishedAt: Date.now() })
    bombear()
  })
  proc.on('close', async (codigo) => {
    borrar(cookiesDeEste)
    if (job.proc !== proc) return      // un proceso viejo (pausado y reanudado enseguida) no debe pisar al nuevo
    job.proc = null
    try {
      if (job.status === 'cancelado' || job.status === 'pausado' || job.repetido) return
      if (codigo === 0 && job.mode === 'texto') {
        const txt = await guardarTranscripcion(job)
        if (txt) { job.filepath = txt; return terminarBien(job) }
        if (!job.subsTodo && !job.pista) {
          job.subsTodo = true
          return update(job, { status: 'en cola', phase: 'probando con otros idiomas', pct: 0, log: [] })
        }
        return update(job, { status: 'error', error: SIN_SUBS, finishedAt: Date.now() })
      }
      if (codigo === 0) {
        if (job.spotify && job.filepath) {
          update(job, { status: 'convirtiendo', phase: 'poniendo los datos de Spotify', pct: 99, speed: null, eta: null })
          await antesDeTerminar(job).catch(() => {})
          if (job.status === 'cancelado') return
        }
        return terminarBien(job)
      }
      await recuperar(job, cfg, codigo)
    } catch (err) {
      update(job, { status: 'error', error: `Error interno: ${String(err.message || err).slice(0, 160)}`, finishedAt: Date.now() })
    } finally {
      bombear()
    }
  })
}

/** Antes de dar un error por bueno se prueba lo que suele arreglarlo. */
async function recuperar(job, cfg, codigo) {
  const texto = job.log.join('\n')
  const msg = limpiarError(texto) || `yt-dlp terminó con código ${codigo}`
  job.intentos++
  const otraVez = (fase, extra = {}) => update(job, { status: 'en cola', phase: fase, pct: 0, speed: null, eta: null, log: [], ...extra })

  if (ES_COOKIES.test(msg)) return update(job, { status: 'error', error: traducirError(msg), finishedAt: Date.now() })
  if (job.busqueda && job.consulta) {
    Object.assign(job, { url: `ytsearch1:${job.consulta}`, busqueda: false })
    return otraVez('no está en YouTube Music: buscando en YouTube')
  }

  if (ES_LIMITE.test(msg) && job.intentos <= 3) {
    const espera = 30000 * job.intentos
    return otraVez(`el sitio pidió bajar el ritmo: reintento en ${espera / 1000} s`, { noAntes: Date.now() + espera })
  }
  if (job.useAria2 && !job.sinAria) {
    job.sinAria = true
    return otraVez('reintentando sin Turbo', { useAria2: false })
  }
  if (ES_ROTURA.test(msg)) {
    if (!job.actualizado) {
      // Casi siempre es que el sitio cambio: se pone yt-dlp al dia y se repite.
      job.actualizado = true
      update(job, { status: 'esperando', phase: 'actualizando yt-dlp' })
      const otros = () => [...jobs.values()].some((j) => j.proc)
      await updateYtDlp({ ocupado: otros }).catch(() => {})
      return otraVez('reintentando con yt-dlp al día')
    }
    if (!job.cliente && /youtu/.test(job.url)) return otraVez('probando otro cliente', { cliente: 'tv,mweb' })
  }
  if (job.intentos === 1) return otraVez('reintentando')
  update(job, { status: 'error', error: traducirError(msg), finishedAt: Date.now() })
  borrarInfo(job)
}

function matar(proc) {
  if (proc?.pid) execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {})
}

export function cancelJob(id) {
  const job = jobs.get(id)
  if (!job) return false
  const proc = job.proc
  update(job, { status: 'cancelado', phase: '', speed: null, eta: null })
  matar(proc)
  borrarInfo(job)
  return true
}

/** Pausar es parar el proceso: --continue retoma el .part al reanudar. */
export function pauseJob(id) {
  const job = jobs.get(id)
  if (!job || TERMINADOS.includes(job.status)) return false
  const proc = job.proc
  update(job, { status: 'pausado', phase: 'pausado', speed: null, eta: null })
  matar(proc)
  return true
}

export function retryJob(id, cfg) {
  const job = jobs.get(id)
  if (!job || job.proc) return false
  // Se pauso mientras se leia el enlace: la lectura sigue y al acabar lo encola
  if (job.fantasma && job.status === 'pausado') {
    update(job, { status: 'leyendo', phase: 'leyendo el enlace' })
    return true
  }
  Object.assign(job, { error: null, log: [], intentos: 0, subsTodo: false, repetido: false, sinAria: false, actualizado: false, cliente: null, finishedAt: null, noAntes: 0, infoJson: job.infoJson })
  encolar(job, cfg)
  return true
}

export function removeJob(id) {
  const job = jobs.get(id)
  if (!job) return false
  if (job.proc) matar(job.proc)
  borrarInfo(job)
  jobs.delete(id)
  for (const fn of listeners) fn({ id, removed: true })
  bombear()
  return true
}

export function clearFinished() {
  for (const j of [...jobs.values()]) if (['listo', 'error', 'cancelado'].includes(j.status)) removeJob(j.id)
}

export function pauseAll() {
  for (const j of [...jobs.values()]) if (j.proc || j.status === 'en cola' || j.status === 'leyendo') pauseJob(j.id)
}

export function resumeAll(cfg) {
  for (const j of [...jobs.values()]) if (j.status === 'pausado') retryJob(j.id, cfg)
}

export function retryFailed(cfg) {
  for (const j of [...jobs.values()]) if (j.status === 'error') retryJob(j.id, cfg)
}
