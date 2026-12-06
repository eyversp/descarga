// Descarga - fondo de la extension.
// Mantiene vivo el motor (Native Messaging: Chrome lo arranca y lo cierra con el
// navegador), pone el numero de descargas en el icono, avisa al terminar y
// atiende el clic derecho, los atajos y la sesion de Instagram, TikTok o X.
const HOST = 'com.eyverqt.talaria';
const BASE = 'http://127.0.0.1:5241';
const NOMBRES = { video: 'Vídeo', audio: 'Audio', texto: 'Transcripción' };

let puerto = null;
let espera = 1000;
let estado = { motor: 'apagado', error: '' };
let activos = 0;                                  // descargas en marcha (para devolver la cifra al icono tras un aviso)
const ultimaSesion = {};                          // sitio -> ultima vez que se paso su sesion al motor

// ------------------------------------------------------------------ motor

function fijar(cambio) {
  estado = { ...estado, ...cambio };
  chrome.storage.session.set({ estado }).catch(() => {});
  chrome.runtime.sendMessage({ tipo: 'estado', estado }).catch(() => {});    // el panel puede estar cerrado
}

function conectar() {
  if (puerto) return;
  try {
    puerto = chrome.runtime.connectNative(HOST);
  } catch (e) {
    return fijar({ motor: 'sin-instalar', error: String(e.message || e) });
  }
  fijar({ motor: 'arrancando', error: '' });
  puerto.onMessage.addListener(alMensaje);
  puerto.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message || '';
    puerto = null;
    const sinInstalar = /not found|forbidden|no se encontr/i.test(error);
    fijar({ motor: sinInstalar ? 'sin-instalar' : 'apagado', error });
    insignia(0);
    if (sinInstalar) return;
    setTimeout(conectar, espera);                 // se cayo: vuelve a arrancarlo (si el worker se duerme, lo hace la alarma)
    espera = Math.min(espera * 2, 60000);
  });
}

function alMensaje(m) {
  if (m.tipo === 'motor') {
    fijar({ motor: m.estado, error: m.error || '' });
    if (m.estado === 'listo') espera = 1000;
  } else if (m.tipo === 'resumen') {
    insignia(m.activos);
  } else if (m.tipo === 'listo') {
    chrome.notifications.create(`listo:${m.id}`, {
      type: 'basic', iconUrl: 'icons/128.png', priority: 0,
      title: `${NOMBRES[m.mode] || 'Descarga'} lista`, message: m.title || '', contextMessage: 'Clic para verla en la carpeta',
    });
  } else if (m.tipo === 'fallo') {
    chrome.notifications.create(`fallo:${m.id}`, {
      type: 'basic', iconUrl: 'icons/128.png', priority: 1,
      title: 'No se pudo descargar', message: `${m.title || ''}\n${m.error || ''}`.trim(),
    });
  }
}

function insignia(n) {
  activos = n || 0;
  chrome.action.setBadgeBackgroundColor({ color: '#0A84FF' });
  chrome.action.setBadgeTextColor?.({ color: '#FFFFFF' });
  chrome.action.setBadgeText({ text: n ? String(n) : '' });
}

chrome.notifications.onClicked.addListener((id) => {
  const [tipo, job] = id.split(':');
  if (tipo === 'listo') api('/api/open', { id: job }).catch(() => {});
  else chrome.windows.getCurrent().then((w) => chrome.sidePanel.open?.({ windowId: w.id })).catch(() => {});
  chrome.notifications.clear(id);
});

// ------------------------------------------------------------------- api

async function vivo() {
  try {
    const r = await fetch(`${BASE}/api/ping`, { signal: AbortSignal.timeout(800) });
    return (await r.json()).app === 'talaria';
  } catch {
    return false;
  }
}

async function api(ruta, cuerpo) {
  const r = await fetch(BASE + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `error ${r.status}`);
  return d;
}

/** Espera a que el motor responda (lo arranca si hace falta). */
async function listo() {
  if (await vivo()) return true;
  conectar();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await vivo()) return true;
  }
  return false;
}

function aviso(texto, color) {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text: texto });
  setTimeout(() => insignia(activos), 2500);
}

function fallar(texto) {
  aviso('!', '#FF453A');
  chrome.notifications.create('fallo:motor', {
    type: 'basic', iconUrl: 'icons/128.png', priority: 1,
    title: 'No se pudo descargar', message: texto, contextMessage: 'Clic para abrir el panel',
  });
}

async function descargar(url, mode) {
  if (!/^https?:/.test(url || '')) return fallar('Esta pestaña no tiene un enlace que se pueda descargar.');
  if (!(await listo())) return fallar('El motor no responde. Abre el panel de Descarga y pulsa Reintentar.');
  try {
    await api('/api/add', { text: url, options: { mode } });
    aviso('✓', '#30D158');
  } catch (e) {
    fallar(String(e.message || e).slice(0, 200));
  }
}

chrome.runtime.onMessage.addListener((m, _remitente, responder) => {
  if (m?.tipo === 'pedir-estado') {
    conectar();
    responder(estado);
  } else if (m?.tipo === 'reintentar-motor') {
    espera = 1000;
    conectar();
    responder(estado);
  }
});

// --------------------------------------------------- menus, atajos y panel

function preparar() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  chrome.contextMenus.removeAll(() => {
    const ctx = ['page', 'link', 'video', 'audio'];
    chrome.contextMenus.create({ id: 'raiz', title: 'Descarga', contexts: ctx });
    chrome.contextMenus.create({ id: 'video', parentId: 'raiz', title: 'Descargar vídeo', contexts: ctx });
    chrome.contextMenus.create({ id: 'audio', parentId: 'raiz', title: 'Descargar solo el audio', contexts: ctx });
    chrome.contextMenus.create({ id: 'texto', parentId: 'raiz', title: 'Descargar la transcripción', contexts: ctx });
  });
}
chrome.runtime.onInstalled.addListener(() => { preparar(); conectar(); });
chrome.runtime.onStartup.addListener(() => { preparar(); conectar(); });

chrome.contextMenus.onClicked.addListener((info, tab) => {
  descargar(info.linkUrl || info.srcUrl || info.pageUrl || tab?.url, info.menuItemId);
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  const mode = { 'bajar-video': 'video', 'bajar-audio': 'audio', 'bajar-texto': 'texto' }[cmd];
  if (!mode) return;
  const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  descargar(t?.url, mode);
});

// ------------------------------------------------- sesion de Chrome al motor

// Al abrir Instagram, TikTok, X... pasa tu sesion al motor (solo a 127.0.0.1).
const SITIOS = ['instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'facebook.com', 'threads.net', 'youtube.com', 'vimeo.com']; // = SITIOS en server/downloads.mjs

chrome.tabs.onUpdated.addListener(async (_id, info, tab) => {
  try {
    if (info.status !== 'complete' || !tab.url || !tab.url.startsWith('http')) return;
    const host = new URL(tab.url).hostname;
    const site = SITIOS.find((s) => host === s || host.endsWith('.' + s));
    if (!site || Date.now() - (ultimaSesion[site] || 0) < 30000 || !(await vivo())) return;   // una vez cada 30 s por sitio
    ultimaSesion[site] = Date.now();
    const cookies = await chrome.cookies.getAll({ domain: site });
    await fetch(`${BASE}/api/cookies`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site, cookies }) });
  } catch { /* sin motor o sin permiso: no pasa nada, se reintenta en la siguiente carga */ }
});

// El worker se duerme y pierde los setTimeout: la alarma reconecta con el motor si se cayo (o se instalo despues).
chrome.alarms.create('motor', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'motor') conectar(); });

conectar();      // cada vez que el fondo despierta; mientras el puerto viva, sigue despierto
