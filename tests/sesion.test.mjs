// node --test tests/  — sesion de Chrome y limites por sitio
import test from 'node:test'
import assert from 'node:assert/strict'
import { sitioDe, fusionarCookies } from '../server/downloads.mjs'

test('sitioDe reconoce subdominios y deja el resto igual', () => {
  assert.equal(sitioDe('https://www.instagram.com/reel/abc'), 'instagram.com')
  assert.equal(sitioDe('.tiktok.com'), 'tiktok.com')
  assert.equal(sitioDe('https://soundcloud.com/x'), 'soundcloud.com')
})

test('fusionarCookies sustituye solo el sitio y descarta cookies ajenas', () => {
  const previo = fusionarCookies('', 'x.com', [{ domain: '.x.com', name: 'auth_token', value: 'viejo', secure: true }])
  const ig = [{ domain: '.instagram.com', name: 'sessionid', value: 'a\tb', path: '/', expirationDate: 1790000000.7 },
    { domain: '.evil.com', name: 'robo', value: 'z' }]
  const txt = fusionarCookies(previo, 'instagram.com', ig)
  const filas = txt.split('\n').filter((l) => l && !l.startsWith('#'))
  assert.equal(filas.length, 2)
  assert.ok(filas.includes('.x.com\tTRUE\t/\tTRUE\t0\tauth_token\tviejo'))
  assert.ok(filas.includes('.instagram.com\tTRUE\t/\tFALSE\t1790000000\tsessionid\tab'))
  const otra = fusionarCookies(txt, 'x.com', [{ domain: '.x.com', name: 'auth_token', value: 'nuevo' }])
  assert.ok(otra.includes('nuevo') && !otra.includes('viejo') && otra.includes('sessionid'))
})
