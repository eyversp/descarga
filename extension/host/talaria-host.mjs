// Descarga - motor de la extension. Chrome lo arranca solo (Native Messaging)
// cuando la extension se conecta y lo cierra al cerrar el navegador: no hace
// falta abrir ninguna ventana. Dentro corre el mismo servidor de server/index.mjs.
//
// Protocolo de Chrome: cada mensaje es una longitud de 4 bytes (little endian)
// seguida del JSON. Por eso nada mas puede escribir en stdout: los console.*
// del servidor van a un archivo de registro.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

process.env.TALARIA_HOST = '1'      // el servidor sabe que corre dentro de Chrome y no se tumba solo
const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const DATOS = path.join(os.homedir(), 'Documents', 'Talaria')
fs.mkdirSync(DATOS, { recursive: true })
const LOG = path.join(DATOS, 'motor.log')
try { if (fs.statSync(LOG).size > 1e6) fs.rmSync(LOG) } catch { /* no existe */ }

const registrar = (...a) => {
  try { fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`) } catch { /* disco lleno */ }
}
console.log = console.info = console.warn = console.error = console.debug = registrar

function enviar(msg) {
  const cuerpo = Buffer.from(JSON.stringify(msg), 'utf8')
  const cabecera = Buffer.alloc(4)
  cabecera.writeUInt32LE(cuerpo.length, 0)
  process.stdout.write(Buffer.concat([cabecera, cuerpo]))
}

const URL_PING = 'http://127.0.0.1:5241/api/ping'
async function ping() {
  try {
    const r = await fetch(URL_PING, { signal: AbortSignal.timeout(800) })
    const d = await r.json()
    return d.app === 'talaria' ? d : null
  } catch {
    return null
  }
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------ servidor

let propio = false      // true si el servidor corre dentro de este proceso
let dl = null

async function arrancar() {
  if (await ping()) return enviar({ tipo: 'motor', estado: 'listo', propio: false })   // ya abierto (start.bat u otro)
  enviar({ tipo: 'motor', estado: 'arrancando' })
  try {
    await import(pathToFileURL(path.join(RAIZ, 'server', 'index.mjs')).href)
    dl = await import(pathToFileURL(path.join(RAIZ, 'server', 'downloads.mjs')).href)
  } catch (err) {
    registrar('no arranca el servidor', err)
    return enviar({ tipo: 'motor', estado: 'error', error: String(err.message || err) })
  }
  propio = true
  for (let i = 0; i < 60 && !(await ping()); i++) await esperar(100)
  enviar({ tipo: 'motor', estado: 'listo', propio: true })
  vigilar()
}

/** Resumen para el icono (descargas activas) y aviso al terminar cada una. */
function vigilar() {
  const ACTIVOS = ['leyendo', 'en cola', 'descargando', 'uniendo', 'convirtiendo', 'esperando']
  const antes = new Map()
  let t = null
  const resumen = () => {
    clearTimeout(t)
    t = setTimeout(() => {
      const todos = dl.snapshot()
      const activos = todos.filter((j) => ACTIVOS.includes(j.status))
      const pct = activos.length ? Math.round(activos.reduce((s, j) => s + (j.pct || 0), 0) / activos.length) : 0
      enviar({ tipo: 'resumen', activos: activos.length, pct })
    }, 400)
  }
  dl.onJobChange((j) => {
    if (j.removed) { antes.delete(j.id); return resumen() }
    const previo = antes.get(j.id)
    antes.set(j.id, j.status)
    if (previo !== j.status && previo !== undefined) {
      if (j.status === 'listo' && !j.repetido) enviar({ tipo: 'listo', id: j.id, title: j.title, mode: j.mode, filepath: j.filepath })
      if (j.status === 'error') enviar({ tipo: 'fallo', id: j.id, title: j.title, error: j.error })
    }
    resumen()
  })
}

// ------------------------------------------------------------------ mensajes

function atender(msg) {
  if (msg?.cmd === 'ping') return enviar({ tipo: 'pong', propio })
}

let buf = Buffer.alloc(0)
process.stdin.on('data', (trozo) => {
  buf = Buffer.concat([buf, trozo])
  while (buf.length >= 4) {
    const n = buf.readUInt32LE(0)
    if (buf.length < 4 + n) break
    const crudo = buf.subarray(4, 4 + n).toString('utf8')
    buf = buf.subarray(4 + n)
    try { atender(JSON.parse(crudo)) } catch (e) { registrar('mensaje no válido', e) }
  }
})

// Chrome cerro la conexion (navegador cerrado o extension recargada). Si hay
// descargas en marcha se terminan antes de salir; si no, se sale ya.
process.stdin.on('end', async () => {
  registrar('conexión cerrada por Chrome')
  while (propio && dl?.hayActivos()) await esperar(5000)
  process.exit(0)
})

// Un fallo suelto no debe llevarse por delante las descargas en marcha: se registra y se sigue.
// Si el servidor quedo inservible, Chrome lo nota por el ping y la extension reintenta.
process.on('uncaughtException', (err) => registrar('error no controlado', err))
process.on('unhandledRejection', (err) => registrar('promesa rechazada', err))
process.stdout.on('error', () => process.exit(0))      // Chrome ya no lee: nadie a quien servir

registrar(`motor iniciado (node ${process.version}, pid ${process.pid})`)
arrancar()
