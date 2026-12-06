// Datos de Spotify para la musica (caratula del album, artista, album, pista, año).
// Habla con musica-spotify.py, que se arranca una vez y se queda vivo: abrir la sesion
// de Spotify cuesta ~20 s y despues cada busqueda ~4 s, varias a la vez.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, BIN_DIR } from './tools.mjs'

const PY = path.join(BIN_DIR, 'spotdl', 'Scripts', 'python.exe')
const SCRIPT = path.join(ROOT, 'server', 'musica-spotify.py')
const ESPERA = 90e3

export const hayDatosSpotify = () => fs.existsSync(PY)
export const esSpotify = (url) => /^https?:\/\/open\.spotify\.com\//i.test(url)

let proc = null
let listo = null
let n = 0
const pendientes = new Map()

function arrancar() {
  if (proc) return listo
  proc = spawn(PY, [SCRIPT], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } })
  listo = new Promise((ok, mal) => pendientes.set(0, { ok, mal }))
  let resto = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (trozo) => {
    resto += trozo
    const lineas = resto.split('\n')
    resto = lineas.pop() ?? ''
    for (const l of lineas) {
      let m
      try { m = JSON.parse(l) } catch { continue }
      const p = pendientes.get(m.n)
      if (!p) continue
      pendientes.delete(m.n)
      clearTimeout(p.t)
      m.ok ? p.ok(m.r) : p.mal(new Error(m.error))
    }
  })
  proc.stderr.on('data', () => {})
  const caido = () => {
    proc = null
    for (const p of pendientes.values()) { clearTimeout(p.t); p.mal(new Error('Se cerró el buscador de Spotify')) }
    pendientes.clear()
  }
  proc.on('exit', caido)
  proc.on('error', caido)
  return listo
}

async function pedir(op, datos) {
  await arrancar()
  const id = ++n
  return new Promise((ok, mal) => {
    const t = setTimeout(() => { pendientes.delete(id); mal(new Error('Spotify no respondió a tiempo')) }, ESPERA)
    pendientes.set(id, { ok, mal, t })
    proc.stdin.write(JSON.stringify({ n: id, op, ...datos }) + '\n')
  })
}

/** Abre la sesion de Spotify antes de la primera cancion (el panel de Musica lo pide al abrirse). */
export function calentar() {
  if (hayDatosSpotify()) arrancar().catch(() => {})
}

export const buscarCancion = (q) => pedir('buscar', { q })
export const datosPista = (url) => pedir('pista', { url })
export const leerLista = (url) => pedir('lista', { url })
export const etiquetar = (ruta, cancion) => pedir('etiquetar', { ruta, cancion })

/** Busqueda de la cancion en YouTube Music (solo canciones, no videoclips). */
export const busquedaYtm = (q) => `https://music.youtube.com/search?q=${encodeURIComponent(q)}#songs`

/** Lo que la lista del panel muestra de una cancion de Spotify. */
export const fichaDe = (c) => ({
  title: `${(c.artists || [c.artist]).join(', ')} - ${c.name}`,
  uploader: c.album_name || c.artist || null,
  thumbnail: c.cover_url || null,
  duration: c.duration || null,
})
