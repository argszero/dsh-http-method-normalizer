import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'

import * as lib from '../lib/index.js'

const plugin = { name: lib.name, Config: lib.Config, apply: lib.apply }
const asRaw = (r) => r

/** Mount the shipped http plugin, then this one — the order the patch file asks for. */
async function mount(config = {}) {
  const ctx = new Context()
  await ctx.plugin(Http, {})
  await ctx.plugin(plugin, config)
  return ctx
}

async function mountHttpOnly() {
  const ctx = new Context()
  await ctx.plugin(Http, {})
  return ctx
}

/** The status a call settles at: a handler's 405 arrives as a thrown HttpError. */
async function statusOf(promise) {
  try {
    const res = await promise
    return res instanceof Response ? res.status : res
  } catch (error) {
    return error?.response?.status ?? `threw:${error?.message}`
  }
}

function sampleFile() {
  const dir = mkdtempSync(join(tmpdir(), 'hmn-'))
  const path = join(dir, 'sample.txt')
  writeFileSync(path, 'hello-from-file')
  return pathToFileURL(path)
}

// --- the defect this plugin answers, measured on the shipped artifact ---------

test('baseline: without the plugin the lowercase shortcut answers 405', async () => {
  const ctx = await mountHttpOnly()
  assert.equal(await statusOf(ctx.http.get('data:text/plain,hi', { responseType: asRaw })), 405)
  assert.equal(await statusOf(ctx.http.get(sampleFile(), { responseType: asRaw })), 405)
})

test('a data: URL reads through http.get once the plugin is mounted', async () => {
  const ctx = await mount()
  const res = await ctx.http.get('data:text/plain,hi', { responseType: asRaw })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'hi')
})

test('a file: URL reads through http.get, bytes intact', async () => {
  const ctx = await mount()
  const res = await ctx.http.get(sampleFile(), { responseType: asRaw })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'hello-from-file')
})

test('an explicit lowercase method is corrected too', async () => {
  const ctx = await mount()
  const res = await ctx.http('data:text/plain,hi', { method: 'get', responseType: asRaw })
  assert.equal(res.status, 200)
})

test('a non-GET method is still rejected after normalisation', async () => {
  const ctx = await mount()
  assert.equal(await statusOf(ctx.http.delete('data:text/plain,hi', { responseType: asRaw })), 405)
  assert.equal(await statusOf(ctx.http.post('data:text/plain,hi', 'x', { responseType: asRaw })), 405)
})

// --- the modes ---------------------------------------------------------------

test("mode 'off' registers no listener, so the 405 stands", async () => {
  const ctx = await mount({ mode: 'off' })
  assert.equal(await statusOf(ctx.http.get('data:text/plain,hi', { responseType: asRaw })), 405)
})

test("mode 'observe' reports the change without making it", async () => {
  const ctx = await mount({ mode: 'observe' })
  assert.equal(await statusOf(ctx.http.get('data:text/plain,hi', { responseType: asRaw })), 405)
})

test('an unknown config key is a validation issue, not a silent no-op', async () => {
  const ctx = new Context()
  await ctx.plugin(Http, {})
  // `ctx.plugin()` returns a Fiber — thenable, but not a Promise — so
  // assert.rejects() cannot be handed it; the throw is caught directly.
  let error
  try {
    await ctx.plugin(plugin, { method: 'get' })
  } catch (caught) {
    error = caught
  }
  assert.ok(error, 'mounting with an unknown config key must fail')
  assert.match(String(error?.message ?? error), /unknown config key/)
})

// --- the listener, driven without a Context ---------------------------------

test('normalize mode rewrites the method the terminal fetch will see', async () => {
  const seen = []
  const listener = lib.createListener({}, (info) => seen.push(info))
  const init = { method: 'get' }
  const res = await listener(new URL('data:text/plain,hi'), init, {}, async () => new Response('ok'))
  assert.equal(res.status, 200)
  assert.equal(init.method, 'GET')
  assert.deepEqual(seen, [], 'normalize mode must not report')
})

test('observe mode leaves the request alone and reports once per change', async () => {
  const seen = []
  const listener = lib.createListener({ mode: 'observe' }, (info) => seen.push(info))
  const init = { method: 'Get' }
  await listener(new URL('data:text/plain,hi'), init, {}, async () => new Response('ok'))
  assert.equal(init.method, 'Get')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].original, 'Get')
  assert.equal(seen[0].canonical, 'GET')
  assert.equal(seen[0].url, 'data:text/plain,hi')
})

test('warnLimit caps observe-mode reports', async () => {
  const seen = []
  const listener = lib.createListener({ mode: 'observe', warnLimit: 2 }, (info) => seen.push(info))
  for (let i = 0; i < 5; i += 1) {
    await listener(new URL('data:text/plain,hi'), { method: 'get' }, {}, async () => new Response('ok'))
  }
  assert.equal(seen.length, 2)
  assert.equal(seen[1].suppressed, true)
})

test('an already-canonical or unknown method is passed through untouched', async () => {
  const listener = lib.createListener({})
  for (const method of ['GET', 'propfind', '', undefined]) {
    const init = { method }
    await listener(new URL('data:text/plain,hi'), init, {}, async () => new Response('ok'))
    assert.equal(init.method, method)
  }
})

// --- the pure decision -------------------------------------------------------

test('normalizeMethod maps the standard set and refuses everything else', () => {
  assert.equal(lib.normalizeMethod('get'), 'GET')
  assert.equal(lib.normalizeMethod('Get'), 'GET')
  assert.equal(lib.normalizeMethod('patch'), 'PATCH')
  assert.equal(lib.normalizeMethod('delete'), 'DELETE')
  assert.equal(lib.normalizeMethod('connect'), 'CONNECT')
  // nothing to do
  assert.equal(lib.normalizeMethod('GET'), undefined)
  // not a known method: never rewritten
  assert.equal(lib.normalizeMethod('propfind'), undefined)
  assert.equal(lib.normalizeMethod('x-custom'), undefined)
  // not a method at all
  assert.equal(lib.normalizeMethod(''), undefined)
  assert.equal(lib.normalizeMethod(undefined), undefined)
  assert.equal(lib.normalizeMethod(null), undefined)
  assert.equal(lib.normalizeMethod(42), undefined)
})

test('the methods config widens the set deliberately', () => {
  assert.equal(lib.normalizeMethod('propfind'), undefined)
  assert.equal(lib.normalizeMethod('propfind', ['propfind']), 'PROPFIND')
  assert.equal(lib.normalizeMethod('propfind', ['PROPFIND']), 'PROPFIND')
})

test('the exposed method list is the standard set and cannot be mutated', () => {
  assert.deepEqual([...lib.KNOWN_METHODS], ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT'])
  assert.throws(() => { lib.KNOWN_METHODS.push('X') })
})
