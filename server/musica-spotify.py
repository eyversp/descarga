# Datos de Spotify para la musica: caratula del album, artista, album, pista, año.
# El audio lo baja el motor (yt-dlp, YouTube Music); este proceso solo busca y etiqueta.
# Lo arranca spotify.mjs una vez y se queda vivo (la sesion de Spotify tarda ~20 s en abrir):
#   stdin  {"n": 1, "op": "buscar", "q": "Queen - Bohemian Rhapsody"}  -> cancion
#          {"n": 2, "op": "pista",  "url": "https://open.spotify.com/track/..."} -> cancion
#          {"n": 3, "op": "lista",  "url": "https://open.spotify.com/playlist/..."} -> {nombre, canciones}
#          {"n": 4, "op": "etiquetar", "ruta": "C:/.../x.mp3", "cancion": {...}}
#   stdout {"n": 1, "ok": true, "r": ...} o {"n": 1, "ok": false, "error": "..."}
import json
import os
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from spotapi import client as sc

CLAVES = Path.home() / 'Documents' / 'Talaria' / 'spotify-claves.json'
_original = sc.BaseClient.get_sha256_hash


def _con_cache(self):
    # El reproductor web reparte sus claves en ~80 archivos JS (~22 s). Solo cambian
    # cuando Spotify publica otra version (otro js_pack): se guardan en disco.
    if self.js_pack is sc._Undefined:
        self.get_session()
    try:
        d = json.loads(CLAVES.read_text('utf-8'))
    except Exception:
        d = {}
    if d.get('js') == str(self.js_pack) and d.get('claves'):
        self.raw_hashes = d['claves']
        return
    _original(self)
    claves = ''.join(f'"{n}","{t}","{h}"' for n, t, h in re.findall(r'"(\w+)","(query|mutation)","([0-9a-f]{64})"', str(self.raw_hashes)))
    if claves:
        CLAVES.parent.mkdir(parents=True, exist_ok=True)
        tmp = CLAVES.with_suffix(f'.{os.getpid()}.tmp')
        tmp.write_text(json.dumps({'js': str(self.js_pack), 'claves': claves}), 'utf-8')
        os.replace(tmp, CLAVES)


sc.BaseClient.get_sha256_hash = _con_cache

from spotdl.types.song import Song  # noqa: E402  (despues del parche)
from spotdl.utils.config import DEFAULT_CONFIG  # noqa: E402
from spotdl.utils.metadata import embed_metadata  # noqa: E402
from spotdl.utils.search import get_simple_songs  # noqa: E402
from spotdl.utils.spotify import SpotifyClient  # noqa: E402

salida = threading.Lock()


def responder(n, **r):
    with salida:
        sys.stdout.write(json.dumps({'n': n, **r}, ensure_ascii=False) + '\n')
        sys.stdout.flush()


def buscar(m):
    return Song.from_search_term(m['q']).json


def pista(m):
    return Song.from_url(m['url']).json


def lista(m):
    canciones = get_simple_songs([m['url']])
    return {'nombre': canciones[0].list_name if canciones else None, 'canciones': [s.json for s in canciones]}


def etiquetar(m):
    embed_metadata(Path(m['ruta']), Song.from_dict(m['cancion']))
    return True


OPS = {'buscar': buscar, 'pista': pista, 'lista': lista, 'etiquetar': etiquetar}


def atender(m):
    try:
        responder(m.get('n'), ok=True, r=OPS[m['op']](m))
    except Exception as e:  # noqa: BLE001 — cualquier fallo vuelve al motor como texto
        responder(m.get('n'), ok=False, error=str(e) or e.__class__.__name__)


def calentar():
    # Abre la sesion antes de la primera busqueda: la primera cancion no espera 20 s mas
    try:
        SpotifyClient().search('a', type='track', limit=1)
    except Exception:
        pass


def main():
    SpotifyClient.init(client_id=DEFAULT_CONFIG['client_id'], client_secret=DEFAULT_CONFIG['client_secret'], headless=True)
    hilos = ThreadPoolExecutor(max_workers=8)
    hilos.submit(calentar)
    responder(0, ok=True, r='listo')
    for linea in sys.stdin:
        linea = linea.strip()
        if not linea:
            continue
        try:
            m = json.loads(linea)
        except ValueError:
            continue
        hilos.submit(atender, m)


if __name__ == '__main__':
    main()
