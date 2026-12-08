/**
 * Canonicalise HTTP method names at the `http/fetch` waterfall.
 *
 * Why this exists: the vendored http plugin's `file:` and `data:` fetch
 * handlers compare `init.method !== 'GET'` exactly, while its own `get` and
 * `delete` shortcuts dispatch the lowercase spellings `'get'` / `'delete'`.
 * Every `http.get('file:…')` or `http.get('data:…')` therefore answers 405,
 * which is what breaks `im_send_file` on every IM adapter: `vendor/im/core`'s
 * `resource.ts` reads a `file:` URL through `http.get(src, …)`.
 *
 * The Fetch standard normalises a known method to uppercase before the request
 * is made, so a handler is entitled to see `'GET'`. This plugin restores that
 * guarantee at the outermost point both handlers read: the `http/fetch`
 * waterfall, registered with `{ prepend: true }` so it runs before them.
 */

export const name = 'http-method-normalizer'

/** Methods the Fetch standard treats case-insensitively. */
export const KNOWN_METHODS = Object.freeze([
  'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT',
])

export const DEFAULTS = Object.freeze({
  mode: 'normalize',
  methods: Object.freeze([]),
  warnLimit: 20,
})

const MODES = Object.freeze(['normalize', 'observe', 'off'])

function canonicalSet(extra) {
  const set = new Set(KNOWN_METHODS)
  if (Array.isArray(extra)) {
    for (const method of extra) {
      if (typeof method === 'string' && method !== '') set.add(method.toUpperCase())
    }
  }
  return set
}

/**
 * The spelling this method should carry, or `undefined` when nothing is to be
 * done — the method is not a known one, or it is already canonical.
 *
 * Only methods that name a known HTTP method are touched: an extension token
 * such as `PROPFIND` or `X-CUSTOM` is passed through exactly as the caller
 * wrote it, because turning an unknown token into a different spelling would
 * be inventing a rule rather than following one.
 */
export function normalizeMethod(method, extra) {
  if (typeof method !== 'string' || method === '') return undefined
  const upper = method.toUpperCase()
  if (upper === method) return undefined
  if (!canonicalSet(extra).has(upper)) return undefined
  return upper
}

/**
 * Build the `http/fetch` listener. Exported so the behaviour can be driven
 * without a mounted Context, and so a caller can install it themselves.
 *
 * `report` receives one object per would-be change while `mode` is `observe`;
 * nothing else calls it.
 */
export function createListener(config = {}, report) {
  const mode = MODES.includes(config.mode) ? config.mode : DEFAULTS.mode
  const methods = config.methods ?? DEFAULTS.methods
  const warnLimit = typeof config.warnLimit === 'number' && config.warnLimit >= 0
    ? config.warnLimit
    : DEFAULTS.warnLimit
  let reported = 0

  return async function httpMethodNormalizer(url, init, _config, next) {
    if (mode === 'off' || init === undefined || init === null) return next()
    const canonical = normalizeMethod(init.method, methods)
    if (canonical === undefined) return next()

    if (mode === 'observe') {
      if (reported < warnLimit) {
        reported += 1
        report?.({
          original: init.method,
          canonical,
          url: url instanceof URL ? url.href : String(url),
          suppressed: reported === warnLimit,
        })
      }
      return next()
    }

    // `init` is the same object the terminal fetch is called with, and the
    // waterfall's `next` takes no arguments, so the request is corrected in
    // place. Uppercasing a known method is what the Fetch standard does anyway.
    init.method = canonical
    return next()
  }
}

/**
 * Hand-written Standard Schema: cordis reads only `Config['~standard'].validate`,
 * so a runtime dependency on a schema library would buy nothing here.
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-http-method-normalizer',
    validate(value) {
      const issues = []
      const config = value === undefined || value === null ? {} : value
      if (typeof config !== 'object' || Array.isArray(config)) {
        return { issues: [{ message: 'config must be an object' }] }
      }
      const known = new Set(['mode', 'methods', 'warnLimit'])
      for (const key of Object.keys(config)) {
        if (!known.has(key)) issues.push({ message: `unknown config key "${key}"` })
      }
      if (config.mode !== undefined && !MODES.includes(config.mode)) {
        issues.push({ message: `mode must be one of ${MODES.join(', ')}` })
      }
      if (config.methods !== undefined) {
        if (!Array.isArray(config.methods) || config.methods.some((m) => typeof m !== 'string')) {
          issues.push({ message: 'methods must be an array of strings' })
        }
      }
      if (config.warnLimit !== undefined
        && (typeof config.warnLimit !== 'number' || !Number.isInteger(config.warnLimit) || config.warnLimit < 0)) {
        issues.push({ message: 'warnLimit must be a non-negative integer' })
      }
      if (issues.length > 0) return { issues }
      return {
        value: {
          mode: config.mode ?? DEFAULTS.mode,
          methods: config.methods ?? [],
          warnLimit: config.warnLimit ?? DEFAULTS.warnLimit,
        },
      }
    },
  },
}

export function apply(ctx, config) {
  const resolved = config ?? {}
  if ((resolved.mode ?? DEFAULTS.mode) === 'off') {
    ctx.logger?.(name)?.debug('disabled by config; no listener registered')
    return
  }

  const log = ctx.logger?.(name)
  const listener = createListener(resolved, (info) => {
    log?.warn('would normalise method "%s" to "%s" for %s', info.original, info.canonical, info.url)
  })

  ctx.on('http/fetch', listener, { prepend: true })

  // Mount order decides whether this listener is in front of the http plugin's
  // own `file:` / `data:` handlers: both prepend, and a prepended listener
  // registered later runs first. Saying so once at mount is cheaper than
  // debugging a 405 that came back.
  if (ctx.get?.('http') === undefined) {
    log?.debug('the http service is not mounted yet; mount this plugin after `http` so the listener runs first')
  }
}

export default { name, Config, apply }
