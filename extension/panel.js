// Descarga - panel lateral. Habla con el motor local (127.0.0.1:5241), que Chrome
// arranca solo por Native Messaging (ver background.js y host/).
const BASE = 'http://127.0.0.1:5241';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TIPOS = {
  video: { nombre: 'Vídeos', accion: 'Descargar vídeo', clave: 'dirVideo', icono: 'i-video' },
  audio: { nombre: 'Audios', accion: 'Descargar audio', clave: 'dirAudio', icono: 'i-audio' },
  texto: { nombre: 'Transcripciones', accion: 'Descargar transcripción', clave: 'dirTexto', icono: 'i-texto' },
};
const ACTIVOS = ['leyendo', 'en cola', 'descargando', 'uniendo', 'convirtiendo', 'esperando'];

let config = {};
let jobs = new Map();
let historial = [];
let herramientas = null;
let pestana = null;
let fuente = null;
let conectado = false;

// ------------------------------------------------------------- utilidades

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icono = (id, clase = 'ico') => `<svg class="${clase}"><use href="#${id}"/></svg>`;
function tam(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b < 10 && i ? 1 : 0)} ${u[i]}`;
}
function tiempo(s) {
  if (s == null || !isFinite(s)) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
}
function fecha(t) {
  if (!t) return '';
  const d = (Date.now() - t) / 1000;
  if (d < 60) return 'ahora';
  if (d < 3600) return `hace ${Math.floor(d / 60)} min`;
  if (d < 86400) return `hace ${Math.floor(d / 3600)} h`;
  return new Date(t).toLocaleDateString('es', { day: 'numeric', month: 'short' });
}
const nombreCarpeta = (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || p || '—';

let tToast = null;
function toast(texto, malo = false) {
  const t = $('#toast');
  t.textContent = texto;
  t.className = 'toast' + (malo ? ' err' : '');
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover();                 // capa superior: se ve también encima del reproductor
  clearTimeout(tToast);
  tToast = setTimeout(() => t.hidePopover(), 3200);
}

async function api(ruta, cuerpo, metodo = 'POST') {
  const r = await fetch(BASE + ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json' },
    body: metodo === 'GET' ? undefined : JSON.stringify(cuerpo || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `error ${r.status}`);
  return d;
}
const intentar = (fn) => async (...a) => {
  try { return await fn(...a); } catch (e) { toast(/fetch/i.test(e.message) ? 'El motor no responde todavía' : e.message, true); }
};

// ------------------------------------------------------------------ motor

const TEXTO_MOTOR = { listo: 'Listo', arrancando: 'Arrancando', 'sin-instalar': 'Sin motor', apagado: 'Reconectando', error: 'Error' };
function pintarMotor(e = {}) {
  const estadoReal = conectado ? 'listo' : e.motor;
  const p = $('#motor');
  p.dataset.e = estadoReal;
  p.querySelector('span').textContent = TEXTO_MOTOR[estadoReal] || estadoReal;
  $('#sinMotor').hidden = conectado || e.motor !== 'sin-instalar';
  $('#sinMotorError').textContent = e.motor === 'sin-instalar' ? e.error || '' : '';
  $('#btnDescargar').disabled = !conectado || !puedeDescargar();
  if (!conectado && e.motor === 'listo') conectar();
}

chrome.runtime.onMessage.addListener((m) => { if (m?.tipo === 'estado') pintarMotor(m.estado); });
$('#btnReintentarMotor').addEventListener('click', () => chrome.runtime.sendMessage({ tipo: 'reintentar-motor' }).then(pintarMotor));

async function conectar() {
  if (conectado) return;
  try {
    const d = await api('/api/state', null, 'GET');
    conectado = true;
    config = d.config;
    herramientas = d.tools;
    historial = d.history || [];
    jobs = new Map(d.jobs.map((j) => [j.id, j]));
    pintarConfig();
    pintarCola();
    pintarHistorial();
    pintarCarpetas();
    pintarHerramientas();
    escuchar();
  } catch {
    conectado = false;
  }
  chrome.runtime.sendMessage({ tipo: 'pedir-estado' }).then(pintarMotor).catch(() => {});
}

function escuchar() {
  fuente?.close();
  fuente = new EventSource(`${BASE}/api/events`);
  fuente.addEventListener('job', (ev) => {
    const j = JSON.parse(ev.data);
    if (j.removed) jobs.delete(j.id); else jobs.set(j.id, j);
    pintarCola();
  });
  fuente.addEventListener('sync', (ev) => { jobs = new Map(JSON.parse(ev.data).map((j) => [j.id, j])); pintarCola(); });
  fuente.addEventListener('history', (ev) => { historial = JSON.parse(ev.data); pintarHistorial(); });
  fuente.addEventListener('tools', (ev) => { herramientas = JSON.parse(ev.data); pintarHerramientas(); });
  fuente.onerror = () => {
    if (fuente.readyState !== EventSource.CLOSED) return;      // reconecta solo
    conectado = false;
    chrome.runtime.sendMessage({ tipo: 'pedir-estado' }).then(pintarMotor).catch(() => {});
  };
}
setInterval(() => { if (!conectado) conectar(); }, 3000);

// -------------------------------------------------------------- pestañas

$$('#pestanas button').forEach((b) => b.addEventListener('click', () => {
  $$('#pestanas button').forEach((x) => x.setAttribute('aria-selected', x === b));
  $$('.vista').forEach((v) => { v.hidden = v.dataset.v !== b.dataset.v; });
  window.scrollTo({ top: 0 });
}));
window.addEventListener('scroll', () => $('.cabecera').classList.toggle('con-borde', scrollY > 4), { passive: true });

// ------------------------------------------------------- pestaña del navegador

const puedeDescargar = () => /^https?:/.test(pestana?.url || '');
async function leerPestana() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  pestana = t || null;
  const url = pestana?.url || '';
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* chrome:// */ }
  $('#pTitulo').textContent = puedeDescargar() ? pestana.title || url : 'Abre una página con un vídeo';
  $('#pHost').textContent = puedeDescargar() ? host : 'Esta pestaña no se puede descargar';
  const fav = $('#pFav');
  fav.hidden = !pestana?.favIconUrl;
  if (pestana?.favIconUrl) fav.src = pestana.favIconUrl;
  $('#btnDescargar').disabled = !conectado || !puedeDescargar();
}
chrome.tabs.onActivated.addListener(leerPestana);
chrome.tabs.onUpdated.addListener((_id, cambio, tab) => { if (tab.active && (cambio.url || cambio.title || cambio.favIconUrl)) leerPestana(); });
chrome.windows.onFocusChanged.addListener(leerPestana);

// -------------------------------------------------------------- ajustes

function pintarConfig() {
  const modo = config.mode || 'video';
  $$('#tipos button').forEach((b) => b.setAttribute('aria-checked', b.dataset.v === modo));
  $('#btnDescargarTxt').textContent = TIPOS[modo].accion;
  $$('.solo-video').forEach((e) => { e.hidden = modo !== 'video'; });
  $$('.solo-audio').forEach((e) => { e.hidden = modo !== 'audio'; });
  $$('.solo-texto').forEach((e) => { e.hidden = modo !== 'texto'; });
  $$('.solo-media').forEach((e) => { e.hidden = modo === 'texto'; });
  $('#destino').textContent = nombreCarpeta(config[TIPOS[modo].clave]);
  $('#filaDestino').title = config[TIPOS[modo].clave] || '';
  $$('[data-key]').forEach((el) => {
    const v = config[el.dataset.key];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (v != null) el.value = String(v);
  });
}

const guardar = intentar(async (cambio) => {
  config = await api('/api/config', cambio);
  pintarConfig();
});
$$('[data-key]').forEach((el) => el.addEventListener('change', () => {
  guardar({ [el.dataset.key]: el.type === 'checkbox' ? el.checked : el.value });
}));
$$('#tipos button').forEach((b) => b.addEventListener('click', () => {
  config.mode = b.dataset.v;
  pintarConfig();
  guardar({ mode: b.dataset.v });
}));

// ------------------------------------------------------------ descargar

function recorte() {
  const desde = $('#clipDesde').value.trim(), hasta = $('#clipHasta').value.trim();
  return config.mode !== 'texto' && (desde || hasta) ? { desde, hasta } : undefined;
}

async function anadir(texto) {
  const d = await api('/api/add', { text: texto, options: { mode: config.mode, clip: recorte() } });
  toast(d.added > 1 ? `${d.added} enlaces en la cola` : 'En la cola');
  $('#clipDesde').value = '';
  $('#clipHasta').value = '';
}
$('#btnDescargar').addEventListener('click', intentar(async () => {
  if (!puedeDescargar()) return;
  const b = $('#btnDescargar');
  b.disabled = true;
  try { await anadir(pestana.url); } finally { setTimeout(() => { b.disabled = !conectado || !puedeDescargar(); }, 600); }
}));
$('#btnEnlaces').addEventListener('click', intentar(async () => {
  const t = $('#enlaces').value.trim();
  if (!t) return $('#enlaces').focus();
  await anadir(t);
  $('#enlaces').value = '';
}));
$('#enlaces').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#btnEnlaces').click(); });

const elegirCarpeta = intentar(async (tipo) => {
  toast('Elige la carpeta en la ventana de Windows');
  const d = await api('/api/pick-folder', { tipo });
  if (d.cancelled) return toast('Sin cambios');
  config = d;
  pintarConfig();
  pintarCarpetas();
  toast(`${TIPOS[tipo].nombre} → ${nombreCarpeta(config[TIPOS[tipo].clave])}`);
});
$('#filaDestino').addEventListener('click', () => elegirCarpeta(config.mode || 'video'));

// ------------------------------------------------------------------ cola

/** Texto bajo el titulo, ya escapado. */
function detalle(j) {
  if (j.status === 'error') return esc(j.error || 'Falló');
  if (j.status === 'listo') return `${j.repetido ? 'Ya lo tenías' : 'Listo'}${j.total ? ' · ' + tam(j.total) : ''} · clic para verlo`;
  if (j.status === 'descargando' && j.pct) {
    const partes = [`${Math.round(j.pct)} %`];
    if (j.speed) partes.push(`${tam(j.speed)}/s`);
    if (j.eta) partes.push(`${tiempo(j.eta)} restantes`);
    return partes.join(' · ');
  }
  const textos = { leyendo: 'Leyendo el enlace…', 'en cola': 'En cola', pausado: `En pausa${j.pct ? ' · ' + Math.round(j.pct) + ' %' : ''}`, cancelado: 'Cancelado' };
  const fase = j.phase ? j.phase.charAt(0).toUpperCase() + j.phase.slice(1) : '';
  return esc(fase || textos[j.status] || j.status);
}

function botonesJob(j) {
  const b = (accion, ic, titulo, lleno) => `<button type="button" class="circulo${lleno ? ' lleno' : ''}" data-a="${accion}" title="${titulo}" aria-label="${titulo}">${icono(ic)}</button>`;
  if (ACTIVOS.includes(j.status)) return b('pause', 'i-pausa', 'Pausar') + b('cancel', 'i-x', 'Cancelar');
  if (j.status === 'pausado') return b('retry', 'i-play', 'Reanudar', true) + b('remove', 'i-x', 'Quitar');
  if (j.status === 'listo') return b('open', 'i-carpeta', 'Mostrar en la carpeta') + b('remove', 'i-x', 'Quitar de la lista');
  return b('retry', 'i-reintentar', 'Reintentar') + b('remove', 'i-x', 'Quitar');
}

function miniatura(j) {
  const ic = TIPOS[j.mode]?.icono || 'i-video';
  return j.thumbnail
    ? `<img class="miniatura" src="${esc(j.thumbnail)}" alt="" loading="lazy" data-ic="${ic}">`
    : `<span class="miniatura">${icono(ic)}</span>`;
}

function filaJob(j) {
  const indet = ['leyendo', 'uniendo', 'convirtiendo', 'esperando'].includes(j.status) || (j.status === 'descargando' && !j.pct);
  const pct = j.status === 'listo' ? 100 : j.pct || 0;
  const etiqueta = j.mode === 'texto' ? 'TXT' : j.mode === 'audio' ? (j.format || 'mp3').toUpperCase() : (j.container || 'mp4').toUpperCase();
  return `<li${j.status === 'listo' ? ' tabindex="0"' : ''} class="item${j.status === 'listo' ? ' click' : ''}${indet ? ' indeterminado' : ''}" data-id="${j.id}" data-s="${esc(j.status)}">
    ${miniatura(j)}
    <div class="cuerpo"><b title="${esc(j.title)}">${esc(j.title)}</b>
      <small${j.status === 'error' ? ' class="err"' : ''}><span class="etiqueta">${etiqueta}</span>${detalle(j)}</small>
      ${j.status === 'listo' || j.status === 'error' || j.status === 'cancelado' ? '' : `<div class="barra"><i style="width:${pct}%"></i></div>`}
    </div>
    <div class="botones">${botonesJob(j)}</div></li>`;
}

/** El repintado reemplaza el HTML: se recuerda el boton con foco del teclado para devolvérselo. */
function enfocado(lista) {
  const el = document.activeElement?.closest?.(`${lista} .item`) && document.activeElement;
  return el && { id: el.closest('.item').dataset.id, a: el.dataset.a };
}
function restaurarFoco(lista, f) {
  if (!f) return;
  const li = $(`${lista} .item[data-id="${CSS.escape(f.id)}"]`);
  (li?.querySelector(f.a ? `[data-a="${f.a}"]` : '') || li)?.focus({ preventScroll: true });
}

function pintarCola() {
  const lista = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  const foco = enfocado('#cola');
  $('#cola').innerHTML = lista.map(filaJob).join('');
  restaurarFoco('#cola', foco);
  $('#colaVacia').hidden = lista.length > 0;
  const activos = lista.filter((j) => ACTIVOS.includes(j.status)).length;
  const pausados = lista.filter((j) => j.status === 'pausado').length;
  $('#resumen').textContent = activos ? `${activos} en marcha` : '';
  $('#btnPausarTodo').textContent = activos ? 'Pausar' : 'Reanudar';
  $('#btnPausarTodo').hidden = !activos && !pausados;
  $('#btnLimpiar').hidden = !lista.some((j) => ['listo', 'error', 'cancelado'].includes(j.status));
  $$('#cola img.miniatura').forEach((img) => { img.onerror = () => { img.outerHTML = `<span class="miniatura">${icono(img.dataset.ic)}</span>`; }; });
}

$('#cola').addEventListener('click', intentar(async (e) => {
  const li = e.target.closest('.item');
  if (!li) return;
  const id = li.dataset.id;
  const accion = e.target.closest('[data-a]')?.dataset.a || (li.dataset.s === 'listo' ? 'play' : null);
  if (!accion) return;
  if (accion === 'play') return reproducir(jobs.get(id), { id });
  if (accion === 'open') return mostrarEnCarpeta({ id });
  if (accion === 'remove') return api(`/api/job/${id}`, null, 'DELETE');
  await api(`/api/job/${id}/${accion}`);
}));
$('#cola').addEventListener('keydown', (e) => {      // la fila lista se abre con Intro o Espacio
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.item.click')) { e.preventDefault(); e.target.click(); }
});
$('#btnPausarTodo').addEventListener('click', intentar(() => api($('#btnPausarTodo').textContent === 'Pausar' ? '/api/pause-all' : '/api/resume-all')));
$('#btnLimpiar').addEventListener('click', intentar(() => api('/api/clear')));

// ------------------------------------------------------------- historial

let filtro = '';
$$('#histFiltro button').forEach((b) => b.addEventListener('click', () => {
  filtro = b.dataset.v;
  $$('#histFiltro button').forEach((x) => x.setAttribute('aria-selected', x === b));
  pintarHistorial();
}));
$('#histQ').addEventListener('input', () => pintarHistorial());

function pintarHistorial() {
  const q = $('#histQ').value.trim().toLowerCase();
  const lista = historial.filter((h) => (!filtro || h.mode === filtro) && (!q || `${h.title} ${h.uploader || ''}`.toLowerCase().includes(q))).slice(0, 300);
  $('#histLista').innerHTML = lista.map((h, i) => {
    const etiqueta = h.mode === 'texto' ? 'TXT' : h.mode === 'audio' ? (h.format || 'mp3').toUpperCase() : (h.container || 'mp4').toUpperCase();
    const meta = [h.uploader, tam(h.size), fecha(h.finishedAt)].filter(Boolean).join(' · ');
    return `<li tabindex="0" class="item click" data-i="${historial.indexOf(lista[i])}">
      ${miniatura(h)}
      <div class="cuerpo"><b title="${esc(h.title)}">${esc(h.title)}</b><small><span class="etiqueta">${etiqueta}</span>${esc(meta)}</small></div>
      <div class="botones"><button type="button" class="circulo" data-a="open" title="Mostrar en la carpeta" aria-label="Mostrar en la carpeta">${icono('i-carpeta')}</button></div></li>`;
  }).join('');
  $('#histVacio').hidden = lista.length > 0;
  $('#histVacio').textContent = historial.length ? 'Nada coincide con la búsqueda.' : 'Lo que descargues aparecerá aquí.';
  $('#btnVaciar').hidden = !historial.length;
  $$('#histLista img.miniatura').forEach((img) => { img.onerror = () => { img.outerHTML = `<span class="miniatura">${icono(img.dataset.ic)}</span>`; }; });
}
$('#histLista').addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.item.click')) { e.preventDefault(); e.target.click(); }
});
$('#histLista').addEventListener('click', intentar(async (e) => {
  const li = e.target.closest('.item');
  const h = li && historial[Number(li.dataset.i)];
  if (!h) return;
  if (e.target.closest('[data-a="open"]')) return mostrarEnCarpeta({ filepath: h.filepath });
  reproducir(h, { filepath: h.filepath });
}));
let tVaciar = null;
$('#btnVaciar').addEventListener('click', intentar(async () => {
  const b = $('#btnVaciar');
  if (!b.dataset.seguro) {        // dos toques en vez de un dialogo que bloquea
    b.dataset.seguro = '1';
    b.textContent = 'Toca otra vez para vaciar';
    tVaciar = setTimeout(() => { delete b.dataset.seguro; b.textContent = 'Vaciar historial'; }, 3000);
    return;
  }
  clearTimeout(tVaciar);
  delete b.dataset.seguro;
  b.textContent = 'Vaciar historial';
  await api('/api/history/clear');
}));

// ------------------------------------------------------------ reproductor

const hoja = $('#hoja');
let destino = null;      // { id } (cola) o { filepath } (historial)
let textoHoja = '';

const medioActual = () => $('#escena video, #escena audio');
function clase(item) {
  const f = item.filepath || '';
  if (item.mode === 'texto' || /\.txt$/i.test(f)) return 'texto';
  if (item.mode === 'audio' || /\.(mp3|m4a|aac|opus|ogg|flac|wav)$/i.test(f)) return 'audio';
  return 'video';
}

/** Si el medio no se puede ver aquí, el botón del sistema pasa a ser el principal; si ya no existe, sobran los dos. */
function avisoHoja(texto, sinArchivo = false) {
  const a = $('#hojaAviso');
  a.hidden = !texto;
  a.querySelector('span').textContent = texto || '';
  $('[data-h="sistema"]').classList.toggle('secundario', !texto);
  $$('[data-h="sistema"], [data-h="carpeta"]').forEach((b) => { b.hidden = sinArchivo; });
}
const NO_ESTA = 'El archivo ya no está en el disco.';

async function fallo(url) {
  const r = await fetch(url).catch(() => null);
  r?.body?.cancel();
  if (r?.status === 404) return avisoHoja(NO_ESTA, true);
  avisoHoja('Chrome no puede reproducir este formato aquí. Ábrelo con el reproductor del sistema.');
}

function reproducir(item, ref) {
  if (!item) return;
  destino = ref;
  textoHoja = '';
  const tipo = clase(item);
  const url = `${BASE}/api/media?${ref.id ? 'id=' + encodeURIComponent(ref.id) : 'f=' + encodeURIComponent(ref.filepath || '')}`;
  $('#hojaTitulo').textContent = item.title || 'Sin título';
  $('#hojaSub').textContent = [item.uploader, tiempo(item.duration), tam(item.size || item.total)].filter(Boolean).join(' · ');
  $('[data-h="copiar"]').hidden = tipo !== 'texto';
  $('[data-h="sistema"]').textContent = tipo === 'texto' ? 'Abrir en el editor' : 'Abrir con el reproductor';
  avisoHoja('');
  const escena = $('#escena');
  escena.dataset.t = tipo;

  if (tipo === 'texto') {
    escena.innerHTML = '<pre class="transcripcion">Cargando…</pre>';
    fetch(url).then(async (r) => {
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `error ${r.status}`);
      textoHoja = await r.text();
      escena.firstChild.textContent = textoHoja.trim() || 'La transcripción está vacía.';
    }).catch((e) => {
      escena.innerHTML = '';
      const falta = /no disponible|404/.test(e.message);
      avisoHoja(falta ? NO_ESTA : e.message, falta);
      $('[data-h="copiar"]').hidden = true;
    });
  } else {
    const portada = tipo !== 'audio' ? ''
      : item.thumbnail ? `<img class="caratula" src="${esc(item.thumbnail)}" alt="">` : `<span class="caratula">${icono('i-audio')}</span>`;
    const etiqueta = tipo === 'audio' ? 'audio' : 'video';
    escena.innerHTML = `${portada}<${etiqueta} controls autoplay playsinline preload="metadata" src="${esc(url)}"></${etiqueta}>`;
    const img = escena.querySelector('img.caratula');
    if (img) img.onerror = () => { img.outerHTML = `<span class="caratula">${icono('i-audio')}</span>`; };
    const medio = medioActual();
    medio.addEventListener('error', () => {
      if (tipo === 'video') medio.hidden = true;
      fallo(url);
    }, { once: true });
  }
  hoja.showModal();
  $('#hojaCerrar').blur();
}

hoja.addEventListener('close', () => {
  const medio = medioActual();
  if (medio) { medio.pause(); medio.removeAttribute('src'); medio.load(); }   // suelta el archivo
  $('#escena').innerHTML = '';
});
let pulsadoFuera = false;            // así, seleccionar texto y soltar fuera no la cierra
hoja.addEventListener('pointerdown', (e) => { pulsadoFuera = e.target === hoja; });
hoja.addEventListener('click', (e) => { if (pulsadoFuera && e.target === hoja) hoja.close(); });
$('#hojaCerrar').addEventListener('click', () => hoja.close());

async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); } catch {
    const sel = getSelection();
    sel.selectAllChildren($('#escena pre'));
    document.execCommand('copy');
    sel.removeAllRanges();
  }
}
$('.hojaAcciones').addEventListener('click', intentar(async (e) => {
  const h = e.target.closest('[data-h]')?.dataset.h;
  if (h === 'carpeta') return mostrarEnCarpeta(destino);
  if (h === 'copiar') { await copiar(textoHoja); return toast('Texto copiado'); }
  if (h === 'sistema') {
    medioActual()?.pause();
    await api('/api/play', destino);
    toast('Abriendo con el programa de Windows');
  }
}));

async function mostrarEnCarpeta(ref) {
  await api('/api/open', ref);        // si ya no existe, el motor responde 404 y intentar() lo avisa
  toast('Abriendo en el Explorador');
}

// -------------------------------------------------------------- carpetas

let abierta = null;
function pintarCarpetas() {
  const recientes = config.recientes || [];
  $('#carpetas').innerHTML = Object.entries(TIPOS).map(([t, info]) => {
    const dir = config[info.clave] || '';
    const editor = abierta === t ? `
      <div class="editor">
        <input class="campo" value="${esc(dir)}" spellcheck="false" aria-label="Ruta de la carpeta" data-campo="${t}">
        <div class="linea">
          <button type="button" class="boton mini" data-c="elegir">Elegir…</button>
          <button type="button" class="boton mini secundario" data-c="abrir">Abrir</button>
          <button type="button" class="boton mini secundario" data-c="restablecer">Restablecer</button>
        </div>
        ${recientes.filter((r) => r !== dir).length ? `<div class="recientes">${recientes.filter((r) => r !== dir).map((r) => `<button type="button" data-r="${esc(r)}" title="${esc(r)}">${esc(nombreCarpeta(r))}</button>`).join('')}</div>` : ''}
      </div>` : '';
    return `<div class="carpeta" data-t="${t}">
      <div class="cab">
        <span class="icono">${icono(info.icono)}</span>
        <span class="nombre"><b>${info.nombre}</b><small title="${esc(dir)}">${esc(dir)}</small></span>
        <button type="button" class="texto-btn" data-c="editar">${abierta === t ? 'Listo' : 'Cambiar'}</button>
      </div>${editor}</div>`;
  }).join('');
}

const fijarCarpeta = intentar(async (tipo, dir) => {
  config = await api('/api/folder', { tipo, dir });
  pintarConfig();
  pintarCarpetas();
  toast(`${TIPOS[tipo].nombre} → ${nombreCarpeta(config[TIPOS[tipo].clave])}`);
});

$('#carpetas').addEventListener('click', intentar(async (e) => {
  const t = e.target.closest('.carpeta')?.dataset.t;
  const c = e.target.closest('[data-c]')?.dataset.c;
  const r = e.target.closest('[data-r]')?.dataset.r;
  if (!t) return;
  if (r) return fijarCarpeta(t, r);
  if (c === 'editar') { abierta = abierta === t ? null : t; pintarCarpetas(); return $(`[data-campo="${t}"]`)?.focus(); }
  if (c === 'elegir') return elegirCarpeta(t);
  if (c === 'abrir') return api('/api/open', { tipo: t });
  if (c === 'restablecer') return fijarCarpeta(t, '');
}));
$('#carpetas').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset.campo) fijarCarpeta(e.target.dataset.campo, e.target.value);
  if (e.key === 'Escape') { abierta = null; pintarCarpetas(); }
});

// ----------------------------------------------------------- herramientas

function pintarHerramientas() {
  if (!herramientas) return;
  $('#herramientas').innerHTML = Object.values(herramientas.tools).map((h) => {
    const listo = h.status === 'listo' || (h.path && h.version);
    const estado = listo ? `<small class="ok">${esc(h.version || 'Instalado')}</small>`
      : h.status === 'descargando' || h.status === 'instalando' ? `<small>Instalando ${Math.round(h.pct || 0)} %</small>`
        : `<small>${esc(h.status)}${h.required ? '' : ' · opcional'}</small>`;
    return `<div class="fila herr"><span>${esc(h.label)}</span>${estado}</div>`;
  }).join('');
}
$('#btnActualizar').addEventListener('click', intentar(async () => {
  toast('Buscando actualización de yt-dlp…');
  const d = await api('/api/tools/update', { force: true });
  toast(d.pendiente ? 'Se actualizará al terminar las descargas' : d.actualizado ? `yt-dlp actualizado a ${d.version}` : `yt-dlp ya está al día (${d.version})`);
}));

// ------------------------------------------------------------------ inicio

leerPestana();
chrome.runtime.sendMessage({ tipo: 'pedir-estado' }).then(pintarMotor).catch(() => {});
conectar();
