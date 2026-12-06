// Descarga - servidor local sin dependencias: solo Node. Sirve la interfaz, la API
// y los sucesos en vivo. Arranca en milisegundos porque no hay nada que construir.
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { ensureTools, onToolChange, toolState, toolPath, updateYtDlp, ROOT } from './tools.mjs'
import {
  jobs, snapshot, onJobChange, onFinished, resolveEntries, createJob, encolar, setConfig, claveDe,
  cancelJob, pauseJob, retryJob, removeJob, clearFinished, pauseAll, resumeAll, retryFailed, hayActivos, traducirError,
  SITIOS, fusionarCookies, usarCookies, esVideoSuelto, idYoutube, alComprobarRepetido, alAntesDeTerminar,
} from './downloads.mjs'
import { hayDatosSpotify, esSpotify, calentar, buscarCancion, datosPista, leerLista, etiquetar, busquedaYtm, fichaDe } from './spotify.mjs'

const PORT = Number(process.env.PORT || 5241)
const HOST = '127.0.0.1'
const PUBLIC = path.join(ROOT, 'public')
const DATOS = path.join(os.homedir(), 'Documents', 'Talaria')
const F_AJUSTES = path.join(DATOS, 'ajustes.json')
const F_HISTORIAL = path.join(DATOS, 'historial.json')
let colaCookies = Promise.resolve()
const F_COOKIES = path.join(DATOS, 'cookies.txt')     // lo llena la extension; vive fuera del repo
usarCookies(F_COOKIES)
const PAGINAS = new Set(['/', '/descargar', '/historial', '/ajustes'])
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg' }

const BASE_DESCARGAS = path.join(os.homedir(), 'Downloads', 'Talaria')
const POR_DEFECTO = {
  outDir: BASE_DESCARGAS,
  // Una carpeta por tipo: la extension las gestiona por separado
  dirVideo: path.join(BASE_DESCARGAS, 'Vídeos'),
  dirAudio: path.join(BASE_DESCARGAS, 'Audios'),
  dirTexto: path.join(BASE_DESCARGAS, 'Transcripciones'),
  recientes: [],
  mode: 'video', quality: 'best', container: 'mp4', format: 'mp3', subLang: 'orig', fuente: 'spotify',
  subs: false, sponsor: false, useAria2: false,
  parallel: 'auto', fragments: 16, rateLimit: '', cookiesFromBrowser: '', dedupe: true, autoUpdate: true,
}
const PERMITIDO = {
  mode: ['video', 'audio', 'texto'], subLang: ['es', 'en', 'orig'], quality: ['best', '2160', '1440', '1080', '720', '480'], container: ['mp4', 'mkv'],
  format: ['mp3', 'm4a', 'opus', 'flac', 'wav', 'original'], parallel: ['auto', '2', '4', '8', '16', 'inf'],
  fuente: ['spotify', 'ytmusic', 'youtube'], rateLimit: ['', '1M', '5M', '10M'], cookiesFromBrowser: ['', 'firefox', 'chrome', 'edge', 'brave'],
}

function leerJson(f, porDefecto) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return porDefecto }
}
let config = { ...POR_DEFECTO, ...leerJson(F_AJUSTES, {}) }
let historial = leerJson(F_HISTORIAL, [])
fs.mkdirSync(DATOS, { recursive: true })

// Escribe en un temporal y renombra: un corte a mitad no deja el JSON roto (y sin historial)
const escribirSeguro = async (f, texto) => { const tmp = f + '.tmp'; await fsp.writeFile(tmp, texto, 'utf8'); await fsp.rename(tmp, f) }
const guardarConfig = () => escribirSeguro(F_AJUSTES, JSON.stringify(config, null, 2)).catch(() => {})
let tGuardar = null
const guardarHistorial = () => {
  clearTimeout(tGuardar)
  tGuardar = setTimeout(() => escribirSeguro(F_HISTORIAL, JSON.stringify(historial)).catch(() => {}), 300)
}

/** Solo valores conocidos: esto acaba en la linea de comandos de yt-dlp. */
function saneado(entrada = {}) {
  const out = {}
  for (const [k, v] of Object.entries(entrada)) {
    if (PERMITIDO[k]) { if (PERMITIDO[k].includes(String(v))) out[k] = String(v) }
    else if (['subs', 'sponsor', 'useAria2', 'dedupe', 'autoUpdate'].includes(k)) out[k] = !!v
    else if (CARPETAS.includes(k) && typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 400)
  }
  return out
}
const CARPETAS = ['outDir', 'dirVideo', 'dirAudio', 'dirTexto']
const DIR_DE = { video: 'dirVideo', audio: 'dirAudio', texto: 'dirTexto' }

/** Recuerda las ultimas carpetas usadas para cambiar de destino con un clic. */
function recordarCarpeta(dir) {
  config.recientes = [dir, ...(config.recientes || []).filter((d) => d !== dir)].slice(0, 6)
}
const HORA = /^(\d{1,2}:)?\d{1,2}:\d{2}$|^\d+$/
function clipDe(c) {
  if (!c) return null
  const desde = HORA.test(c.desde || '') ? c.desde : ''
  const hasta = HORA.test(c.hasta || '') ? c.hasta : ''
  return desde || hasta ? { desde, hasta } : null
}

// ---------------------------------------------------------------- historial

/**
 * Ruta real de un archivo descargado. Si la guardada ya no existe (se movio o se
 * guardo con la codificacion rota, p. ej. "V�deos"), lo busca por su [id] en
 * las carpetas de salida.
 */
function localizar(filepath, id, ...dirs) {
  if (filepath && fs.existsSync(filepath)) return filepath
  if (!id) return null
  const ext = filepath ? path.extname(filepath).toLowerCase() : ''
  const marca = `[${id}]`
  const suya = filepath ? sinRombos(path.dirname(filepath)) : null     // la carpeta donde se guardo, aunque ya no sea la actual
  const todas = [suya, ...dirs, config.dirVideo, config.dirAudio, config.dirTexto, config.outDir,
    POR_DEFECTO.dirVideo, POR_DEFECTO.dirAudio, POR_DEFECTO.dirTexto, POR_DEFECTO.outDir]
  for (const dir of new Set(todas.filter(Boolean))) {
    let nombres = []
    try { nombres = fs.readdirSync(dir) } catch { continue }
    const cand = nombres.filter((n) => n.includes(marca) && !/\.(part|ytdl|tmp|vtt|srt)$/i.test(n) && !/\.f\d+\./.test(n))
    const mejor = cand.find((n) => path.extname(n).toLowerCase() === ext) || cand[0]
    if (mejor) return path.join(dir, mejor)
  }
  return null
}

/** "...\V�deos" → "...\Vídeos": cada � vale por una o dos letras del nombre real en el disco. */
function sinRombos(dir) {
  if (!dir.includes('�')) return dir
  const [unidad, ...partes] = dir.split(/[\\/]/)
  let actual = unidad + path.sep
  for (const p of partes.filter(Boolean)) {
    if (!p.includes('�')) { actual = path.join(actual, p); continue }
    const re = new RegExp(`^${p.split('�').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.{1,2}')}$`)
    let real
    try { real = fs.readdirSync(actual).find((n) => re.test(n)) } catch { return null }
    if (!real) return null
    actual = path.join(actual, real)
  }
  return actual
}

/** Arregla al arrancar las entradas del historial cuya ruta quedo mal guardada. */
function repararHistorial() {
  let cambios = 0
  for (const h of historial) {
    if (!h.filepath || fs.existsSync(h.filepath)) continue
    const real = localizar(h.filepath, h.id)
    if (!real) continue
    h.filepath = real
    try { h.size = fs.statSync(real).size } catch { /* nada */ }
    cambios++
  }
  if (cambios) guardarHistorial()
}

function repetidoDe(job) {
  if (!config.dedupe || !job.videoId) return null
  const previo = historial.find((h) => h.key === claveDe(job))
  return previo ? localizar(previo.filepath, previo.id) : null
}
alComprobarRepetido(repetidoDe)

onFinished((job) => {
  job.filepath = localizar(job.filepath, job.videoId, job.outDir) || job.filepath
  let size = null
  try { size = job.filepath ? fs.statSync(job.filepath).size : null } catch { /* movido */ }
  historial.unshift({
    key: claveDe(job), id: job.videoId, title: job.title, url: job.url, filepath: job.filepath, size,
    mode: job.mode, quality: job.quality, container: job.container, format: job.format,
    uploader: job.uploader, duration: job.duration, thumbnail: job.thumbnail, finishedAt: job.finishedAt,
  })
  historial = historial.slice(0, 2000)
  guardarHistorial()
  difundir('history', historial.slice(0, 500))
  if (!hayActivos() && pendienteActualizar) comprobarYtDlp()
})

// ------------------------------------------------------------------ eventos

const clientes = new Set()
function difundir(tipo, dato) {
  const linea = `event: ${tipo}\ndata: ${JSON.stringify(dato)}\n\n`
  for (const res of clientes) res.write(linea)
}
onToolChange((s) => difundir('tools', s))
onJobChange((j) => difundir('job', j))

// --------------------------------------------------------------- actualizar

let pendienteActualizar = false
async function comprobarYtDlp() {
  if (!config.autoUpdate) return
  const r = await updateYtDlp({ ocupado: hayActivos }).catch(() => null)
  pendienteActualizar = !!r?.pendiente
}

// -------------------------------------------------------------------- añadir

const URL_RE = /https?:\/\/[^\s"'<>]+/gi

/** La pagina responde al instante: cada enlace aparece y se resuelve detras. */
async function anadir(texto, opciones) {
  const urls = [...new Set((String(texto).match(URL_RE) || []).map((u) => u.replace(/[.,)\]]+$/, '')))]
  // Las lineas sin enlace son busquedas en YouTube ("Cancion - Artista"); van despues de "--", no pueden colarse como opcion
  const busquedas = [...new Set(String(texto).split(/\r?\n/).map((l) => l.trim().slice(0, 200)).filter((l) => l && !/https?:\/\//i.test(l)))].slice(0, 500)
  if (!urls.length && !busquedas.length) throw Object.assign(new Error('Escribe un enlace o el nombre de una canción'), { codigo: 400 })
  const pedido = saneado(opciones)
  const opts = { ...config, ...pedido, clip: clipDe(opciones?.clip) }
  opts.outDir = pedido.outDir || config[DIR_DE[opts.mode]] || config.outDir
  await fsp.mkdir(opts.outDir, { recursive: true }).catch((e) => {
    throw Object.assign(new Error(`No se pudo usar la carpeta de destino: ${e.message}`), { codigo: 400 })
  })
  // Musica: los nombres se buscan en Spotify (caratula y datos del album) o en YouTube Music
  const fuente = opts.mode === 'audio' ? opts.fuente || 'youtube' : 'youtube'
  for (const q of busquedas) {
    if (fuente === 'youtube') directo(`ytsearch1:${q}`, opts)
    else cancionMusica({ q }, { ...opts, fuente })
  }
  for (const url of urls) {
    if (esSpotify(url) && opts.mode !== 'texto') { enlaceSpotify(url, { ...opts, mode: 'audio', fuente: 'spotify', outDir: opts.mode === 'audio' ? opts.outDir : config.dirAudio || opts.outDir }); continue }
    if (opts.mode !== 'texto' && (esVideoSuelto(url) || url.startsWith('ytsearch1:'))) { directo(url, opts); continue }
    const fantasma = createJob({ url, title: url }, { ...opts, status: 'leyendo', phase: 'leyendo el enlace' })
    fantasma.fantasma = true
    resolver(fantasma, url, opts)
  }
  return { added: urls.length + busquedas.length }
}

/**
 * Una cancion de musica: con fuente Spotify se buscan antes sus datos (si no esta,
 * sigue con YouTube Music); el audio siempre sale de YouTube Music por el motor.
 */
async function cancionMusica({ q, url, cancion }, opts) {
  const job = createJob({ url: url || busquedaYtm(q), title: cancion ? fichaDe(cancion).title : q },
    { ...opts, status: 'leyendo', phase: opts.fuente === 'spotify' ? 'buscando en Spotify' : 'preparando' })
  job.directo = true
  const aYtm = (consulta) => Object.assign(job, { url: busquedaYtm(consulta), sitio: 'youtube.com', busqueda: true, consulta })
  if (opts.fuente === 'spotify' && hayDatosSpotify()) {
    try {
      const c = cancion?.album_name ? cancion : url ? await datosPista(url) : await buscarCancion(q)
      if (q && !separece(q, c)) throw new Error('no está en Spotify')
      Object.assign(job, fichaDe(c), { spotify: c })
      aYtm(`${(c.artists || [c.artist]).join(', ')} - ${c.name}`)
    } catch (e) {
      if (!q) {
        Object.assign(job, { status: 'error', phase: '', error: `Spotify: ${String(e.message || e).slice(0, 160)}`, finishedAt: Date.now() })
        return difundir('job', publico(job))
      }
      aYtm(q)
      job.fuente = 'ytmusic'
    }
  } else {
    aYtm(q || job.title)
    job.fuente = 'ytmusic'
  }
  if (!jobs.has(job.id) || job.status === 'cancelado') return
  await ensureTools().catch(() => {})
  if (!jobs.has(job.id) || job.status === 'cancelado') return
  if (job.status === 'pausado') return difundir('job', publico(job))
  if (!toolState.ready) {
    Object.assign(job, { status: 'error', phase: '', error: 'Las herramientas todavía no están listas', finishedAt: Date.now() })
    return difundir('job', publico(job))
  }
  encolar(job, config)
}

// Spotify siempre devuelve algo: si ninguna palabra del titulo ni del artista esta en lo
// escrito, no era esa cancion y se busca en YouTube Music
const palabras = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]{3,}/g) || []
function separece(q, c) {
  const escrito = new Set(palabras(q))
  return [...palabras(c.name), ...palabras((c.artists || [c.artist]).join(' '))].some((p) => escrito.has(p))
}

/** Enlace de Spotify: una cancion, o una playlist o album con una descarga por cancion. */
async function enlaceSpotify(url, opts) {
  if (/\/track\//.test(url)) return cancionMusica({ url }, opts)
  const fantasma = createJob({ url, title: url }, { ...opts, status: 'leyendo', phase: 'leyendo la lista de Spotify' })
  fantasma.fantasma = true
  try {
    if (!hayDatosSpotify()) throw new Error('Falta spotDL en bin/spotdl')
    const { nombre, canciones } = await leerLista(url)
    if (!jobs.has(fantasma.id) || fantasma.status === 'cancelado') return
    removeJob(fantasma.id)
    if (!canciones.length) throw new Error('La lista está vacía o es privada')
    const dir = nombre ? path.join(opts.outDir, nombre.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || 'Playlist') : opts.outDir
    await fsp.mkdir(dir, { recursive: true })
    for (const c of canciones) cancionMusica({ url: c.url, cancion: c }, { ...opts, playlist: nombre, outDir: dir })
  } catch (err) {
    Object.assign(fantasma, { status: 'error', phase: '', error: `Spotify: ${String(err.message || err).slice(0, 160)}`, finishedAt: Date.now() })
    difundir('job', publico(fantasma))
  }
}

alAntesDeTerminar((job) => etiquetar(job.filepath, job.spotify))

const publico = (j) => (({ proc, infoJson, log, cookies, ...r }) => r)(j)

/**
 * Un video suelto se descarga en un solo paso: yt-dlp lee y baja en el mismo
 * proceso (antes eran dos arranques y una espera en la cola de lectura).
 */
async function directo(url, opts) {
  const id = idYoutube(url)
  const job = createJob({ url, title: url, id, thumbnail: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null },
    { ...opts, status: 'leyendo', phase: 'preparando' })
  job.directo = true
  const previo = repetidoDe(job)
  if (previo) {
    Object.assign(job, { status: 'listo', phase: 'ya estaba descargado', pct: 100, filepath: previo, finishedAt: Date.now(), repetido: true })
    return difundir('job', publico(job))
  }
  await ensureTools().catch(() => {})
  if (!jobs.has(job.id) || job.status === 'cancelado' || job.status === 'pausado') return
  if (!toolState.ready) {
    Object.assign(job, { status: 'error', phase: '', error: 'Las herramientas todavía no están listas', finishedAt: Date.now() })
    return difundir('job', publico(job))
  }
  encolar(job, config)
}

async function resolver(fantasma, url, opts) {
  try {
    await ensureTools()
    if (!toolState.ready) throw new Error('Las herramientas todavía no están listas')
    const { playlist, entries } = await resolveEntries(url, opts)
    if (!jobs.has(fantasma.id) || fantasma.status === 'cancelado') return   // lo quitaron mientras se leia
    const enPausa = fantasma.status === 'pausado'
    removeJob(fantasma.id)
    const dir = playlist ? path.join(opts.outDir, playlist.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || 'Playlist') : opts.outDir
    if (playlist) await fsp.mkdir(dir, { recursive: true })
    for (const entry of entries) {
      const job = createJob(entry, { ...opts, playlist, outDir: dir, status: 'leyendo' })
      const previo = opts.dedupe && historial.find((h) => h.key === claveDe(job))
      if (previo && previo.filepath && fs.existsSync(previo.filepath)) {
        Object.assign(job, { status: 'listo', phase: 'ya estaba descargado', pct: 100, filepath: previo.filepath, finishedAt: Date.now(), repetido: true })
        difundir('job', (({ proc, infoJson, log, ...r }) => r)(job))
        continue
      }
      if (enPausa) {
        job.status = 'pausado'
        job.phase = 'pausado'
        difundir('job', (({ proc, infoJson, log, ...r }) => r)(job))
        continue
      }
      encolar(job, config)
    }
  } catch (err) {
    Object.assign(fantasma, { status: 'error', phase: '', error: traducirError(String(err.message || err)), finishedAt: Date.now() })
    difundir('job', (({ proc, infoJson, log, ...r }) => r)(fantasma))
  }
}

// --------------------------------------------------------------------- tiro

/** Descarga y transcribe: manda el archivo a Tiro (eyverqt/tiro) en este equipo. */
async function aTiro(job) {
  if (!job?.filepath || !fs.existsSync(job.filepath)) throw Object.assign(new Error('Ese archivo ya no está en el disco'), { codigo: 404 })
  let r
  try {
    r = await fetch('http://127.0.0.1:5240/api/encolar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archivos: [{ ruta: job.filepath, nombre: path.basename(job.filepath) }] }),
      signal: AbortSignal.timeout(5000),
    })
  } catch {
    throw Object.assign(new Error('Tiro no está abierto: ejecuta su start.bat'), { codigo: 503 })
  }
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.encolados?.length) throw new Error(d.rechazados?.[0]?.motivo || d.error || 'Tiro no aceptó el archivo')
  return { ok: true, abrir: 'http://127.0.0.1:5240/transcribir' }
}

// ----------------------------------------------------------------- utilidades

function json(res, obj, codigo = 200) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

async function cuerpo(req) {
  let datos = ''
  for await (const trozo of req) {
    datos += trozo
    if (datos.length > 2e6) throw new Error('petición demasiado grande')
  }
  try { return datos ? JSON.parse(datos) : {} } catch { throw Object.assign(new Error('JSON no válido'), { codigo: 400 }) }
}

/**
 * La API solo responde a la propia app y a la extension: sin esto, cualquier
 * web abierta podria ordenar descargas o cambiar ajustes en tu equipo.
 */
function permitido(req) {
  const host = req.headers.host || ''
  if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) return false
  const origen = req.headers.origin
  if (!origen) return true
  if (origen === `http://${host}`) return true
  if (EXTENSIONES.some((id) => origen === `chrome-extension://${id}`)) return true      // las extensiones propias: toda la API
  return origen.startsWith('chrome-extension://') && /^\/api\/(add|ping|cookies)/.test(req.url)
}
// Fijos gracias a "key" en sus manifest.json: Descarga y Música (ExtensionesDescargador de Musica)
const EXTENSIONES = ['gmgangilpefhcfckfdmnboapbahcdmop', 'apncpgdimjdabkegefmgfbbbomifgnpe']

const F_ABRIR = path.join(ROOT, 'server', 'abrir.ps1')
/** seleccionar | carpeta | reproducir, con la ventana delante de Chrome (ver abrir.ps1). */
function mostrar(accion, ruta) {
  execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', F_ABRIR],
    { windowsHide: true, timeout: 30000, env: { ...process.env, TALARIA_ACCION: accion, TALARIA_RUTA: path.resolve(ruta) } }, () => {})
}

/** Ruta real del archivo de una descarga en curso (id) o del historial (filepath). */
function archivoDe(b) {
  if (b.id) {
    const j = jobs.get(b.id)
    return j ? localizar(j.filepath, j.videoId, j.outDir) : null
  }
  const h = b.filepath && historial.find((x) => x.filepath === b.filepath)
  return h ? localizar(h.filepath, h.id) : null
}

const TIPO_MEDIO = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/webm', '.mov': 'video/mp4',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.opus': 'audio/ogg', '.ogg': 'audio/ogg',
  '.flac': 'audio/flac', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8',
}

/** Sirve el archivo con rangos (Range) para que el reproductor pueda adelantar. */
async function servirMedio(req, res, f) {
  const st = await fsp.stat(f)
  const tipo = TIPO_MEDIO[path.extname(f).toLowerCase()] || 'application/octet-stream'
  const cab = { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '')
  if (m) {
    const ini = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
    const fin = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
    if (ini >= st.size || ini > fin) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end() }
    res.writeHead(206, { ...cab, 'Content-Range': `bytes ${ini}-${fin}/${st.size}`, 'Content-Length': fin - ini + 1 })
    return enviarArchivo(res, fs.createReadStream(f, { start: ini, end: fin }))
  }
  res.writeHead(200, { ...cab, 'Content-Length': st.size })
  enviarArchivo(res, fs.createReadStream(f))
}
/** pipe no cierra el archivo si el reproductor se va ni avisa si el archivo desaparece: sin esto el servidor caia. */
function enviarArchivo(res, flujo) {
  flujo.on('error', () => res.destroy())
  res.on('close', () => flujo.destroy())
  flujo.pipe(res)
}

const F_ELEGIR = path.join(ROOT, 'server', 'elegir-carpeta.ps1')
/** Dialogo moderno de Windows para elegir carpeta, encima de Chrome. */
function elegirCarpeta(inicial, titulo) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', F_ELEGIR],
      { windowsHide: true, timeout: 300000, env: { ...process.env, TALARIA_INICIAL: inicial || '', TALARIA_TITULO: titulo || 'Elegir carpeta' } },
      (_e, out) => resolve(String(out || '').trim().split(/\r?\n/).pop() || ''))
  })
}

async function estatico(req, res, ruta) {
  const destino = PAGINAS.has(ruta) ? '/index.html' : ruta
  const archivo = path.normalize(path.join(PUBLIC, destino))
  if (!archivo.startsWith(PUBLIC)) { res.writeHead(403); return res.end() }
  try {
    const datos = await fsp.readFile(archivo)
    res.writeHead(200, { 'Content-Type': MIME[path.extname(archivo)] || 'application/octet-stream', 'Cache-Control': 'no-cache' })
    res.end(datos)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('No encontrado')
  }
}

// ---------------------------------------------------------------- servidor

const servidor = http.createServer(async (req, res) => {
  const { pathname: ruta } = new URL(req.url, `http://${HOST}:${PORT}`)
  try {
    if (!ruta.startsWith('/api/')) return await estatico(req, res, ruta)
    if (!permitido(req)) return json(res, { error: 'origen no permitido' }, 403)
    if (req.headers.origin?.startsWith('chrome-extension://')) res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      res.writeHead(204); return res.end()
    }

    if (req.method === 'GET') {
      if (ruta === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
        clientes.add(res)
        res.write(`event: tools\ndata: ${JSON.stringify(toolState)}\n\n`)
        res.write(`event: sync\ndata: ${JSON.stringify(snapshot())}\n\n`)
        const ping = setInterval(() => res.write(': ping\n\n'), 20000)
        req.on('close', () => { clearInterval(ping); clientes.delete(res) })
        return
      }
      if (ruta === '/api/state') return json(res, { tools: toolState, jobs: snapshot(), config, history: historial.slice(0, 500) })
      if (ruta === '/api/ping') return json(res, { ok: true, app: 'talaria', pid: process.pid })
      if (ruta === '/api/musica/calentar') { calentar(); return json(res, { ok: true, spotify: hayDatosSpotify() }) }
      if (ruta === '/api/media') {
        const q = new URL(req.url, `http://${HOST}:${PORT}`).searchParams
        const f = archivoDe({ id: q.get('id') || undefined, filepath: q.get('f') || undefined })
        if (!f) return json(res, { error: 'archivo no disponible' }, 404)     // archivoDe solo da archivos de la propia app
        return await servirMedio(req, res, f)
      }
      return json(res, { error: 'ruta desconocida' }, 404)
    }

    if (req.method !== 'POST' && req.method !== 'DELETE') return json(res, { error: 'método no permitido' }, 405)
    const b = await cuerpo(req)
    const m = ruta.match(/^\/api\/job\/([\w-]+)\/?(\w+)?$/)
    if (m) {
      const [, id, accion] = m
      if (req.method === 'DELETE') return json(res, { ok: removeJob(id) })
      if (accion === 'cancel') return json(res, { ok: cancelJob(id) })
      if (accion === 'pause') return json(res, { ok: pauseJob(id) })
      if (accion === 'retry') return json(res, { ok: retryJob(id, config) })
      if (accion === 'transcribe') return json(res, await aTiro(jobs.get(id)))
    }
    switch (ruta) {
      case '/api/add': return json(res, await anadir(b.text, b.options))
      case '/api/cookies': {
        // Solo la extension (permitido() ya exige chrome-extension://) y solo sitios conocidos
        if (!req.headers.origin?.startsWith('chrome-extension://') || !SITIOS.includes(b.site) || !Array.isArray(b.cookies)) return json(res, { error: 'datos no válidos' }, 400)
        // En fila: dos pestañas a la vez leerian el mismo archivo y una pisaria a la otra
        colaCookies = colaCookies.then(async () => {
          const previo = await fsp.readFile(F_COOKIES, 'utf8').catch(() => '')
          await escribirSeguro(F_COOKIES, fusionarCookies(previo, b.site, b.cookies))
        })
        await colaCookies.catch((e) => { colaCookies = Promise.resolve(); throw e })
        return json(res, { ok: true })
      }
      case '/api/config':
        config = { ...config, ...saneado(b) }
        await guardarConfig()
        setConfig(config)
        return json(res, config)
      case '/api/clear': clearFinished(); return json(res, { ok: true })
      case '/api/pause-all': pauseAll(); return json(res, { ok: true })
      case '/api/resume-all': resumeAll(config); return json(res, { ok: true })
      case '/api/retry-failed': retryFailed(config); return json(res, { ok: true })
      case '/api/history/clear':
        historial = []
        guardarHistorial()
        difundir('history', [])
        return json(res, { ok: true })
      case '/api/open': {
        if (!b.id && !b.filepath) {
          const dir = config[DIR_DE[b.tipo]] || config.outDir
          await fsp.mkdir(dir, { recursive: true }).catch(() => {})
          mostrar('carpeta', dir)
          return json(res, { ok: true })
        }
        const f = archivoDe(b)
        if (!f) return json(res, { error: 'El archivo ya no está en el disco' }, 404)
        mostrar('seleccionar', f)
        return json(res, { ok: true, filepath: f })
      }
      case '/api/play': {
        const f = archivoDe(b)
        if (!f) return json(res, { error: 'El archivo ya no está en el disco' }, 404)
        mostrar('reproducir', f)
        return json(res, { ok: true })
      }
      case '/api/pick-folder': {
        const clave = DIR_DE[b.tipo] || 'outDir'
        const titulo = { dirVideo: 'Carpeta para los vídeos', dirAudio: 'Carpeta para los audios', dirTexto: 'Carpeta para las transcripciones' }[clave] || 'Carpeta de descargas'
        const dir = await elegirCarpeta(config[clave], titulo)
        if (!dir) return json(res, { cancelled: true })
        config[clave] = dir
        recordarCarpeta(dir)
        await guardarConfig()
        return json(res, config)
      }
      case '/api/folder': {
        // Fijar una carpeta escrita a mano o elegida de las recientes
        const clave = DIR_DE[b.tipo] || 'outDir'
        const dir = typeof b.dir === 'string' && b.dir.trim() ? path.resolve(b.dir.trim().slice(0, 400)) : POR_DEFECTO[clave]
        try { await fsp.mkdir(dir, { recursive: true }) } catch (e) { return json(res, { error: `No se pudo usar esa carpeta: ${e.message}` }, 400) }
        config[clave] = dir
        recordarCarpeta(dir)
        await guardarConfig()
        return json(res, config)
      }
      case '/api/tools/update':
        return json(res, await updateYtDlp({ force: !!b.force, ocupado: hayActivos }))
      case '/api/tools/retry':
        ensureTools({ force: true }).catch(() => {})
        return json(res, { ok: true })
      default:
        return json(res, { error: 'ruta desconocida' }, 404)
    }
  } catch (err) {
    if (!res.headersSent) json(res, { error: String(err.message || err) }, err.codigo || 500)
  }
})

servidor.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`\n  Descarga ya está abierta en http://${HOST}:${PORT}/\n`)
    process.exit(0)
  }
  throw err
})

servidor.listen(PORT, HOST, () => {
  setConfig(config)
  repararHistorial()
  console.log(`\n  Descarga escuchando en http://${HOST}:${PORT}/`)
  console.log(`  Descargas en ${config.outDir}\n`)
  ensureTools().then(() => comprobarYtDlp()).catch(() => {})
  setInterval(comprobarYtDlp, 6 * 3600 * 1000).unref()
  if (process.argv.includes('--abrir')) execFile('cmd', ['/c', 'start', '', `http://${HOST}:${PORT}/`], { windowsHide: true }, () => {})
})

process.on('uncaughtException', (err) => {
  if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'ECONNRESET')) return console.warn('  [aviso]', err.message)
  if (process.env.TALARIA_HOST) return console.error('error no controlado', err)     // dentro de Chrome: el host decide, no se tumba el motor
  throw err
})

export { toolPath }
