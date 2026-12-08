# @argszero/dsh-http-method-normalizer

Canonicalise HTTP method names at the `http/fetch` waterfall, so the lowercase
`http.get()` / `http.delete()` shortcuts stop hitting handlers that compare the
method exactly.

## The gap it answers

On dsh 0.2.3-alpha.4 the vendored http plugin compares the method exactly in
both of its local-scheme handlers:

```ts
// @deepseek-ai/cordis-plugin-http, file: and data: handlers
if (init.method !== "GET") return new Response(null, { status: 405, statusText: "Method Not Allowed" })
```

while its own shortcuts dispatch the lowercase spelling:

```ts
for (const method of ["get", "delete"]) defineProperty(Http.prototype, method, async function (url, config) {
  const response = await this(url, { method, validateStatus, ...config })
```

So `http.get('file:…')` and `http.get('data:…')` answer **405 Method Not
Allowed**, and only an explicit `{ method: 'GET' }` works. Measured against
`@deepseek-ai/cordis-plugin-http` 1.6.1-alpha.3:

| call | before | after |
|---|---|---|
| `http.get('data:text/plain,hi')` | 405 | 200 |
| `http.get('file:///…/sample.txt')` | 405 | 200 |
| `http(url, { method: 'get' })` | 405 | 200 |
| `http(url, { method: 'GET' })` | 200 | 200 |
| `http.delete('data:…')` | 405 | 405 (still) |

This is not cosmetic. `im_send_file` hands the adapter either a `file:` URL or a
`data:…;base64` URL — `packages/experimental/im/src/tools.ts` builds a `file:`
URL on a host-backed world and a `data:` URL otherwise — and the adapter reads
the bytes back through `http.get(src, …)`
(`vendor/im/core/src/resource.ts`). Every `http.get` on either scheme is a 405,
so file sending fails on **every** IM adapter, reported to the chat platform as
`The chat platform refused the publication`.

The Fetch standard normalises a known method to uppercase before a request is
made, so a handler is entitled to see `"GET"`. This plugin restores that
guarantee at the outermost place both handlers read: the `http/fetch`
waterfall.

## Install

```sh
dsh plugin add github:argszero/dsh-http-method-normalizer#v0.1.0
```

or mount it in a profile's `cordis.yml`:

```yaml
- id: http-method-normalizer
  plugin: '@argszero/dsh-http-method-normalizer'
```

## Mount it after the `http` plugin

Both this plugin and the vendored `file:` / `data:` handlers register on the
`http/fetch` waterfall with `{ prepend: true }`, and cordis **unshifts** a
prepended listener — so the one registered later runs first. Measured on the
shipped pair:

| mount order | `http.get('data:…')` |
|---|---|
| `http` then this plugin | 200 |
| this plugin then `http` | 405 (the listener never sees the request) |

A profile mounts its vendor services before the plugins added to it, so the
ordinary case is the working one. Mounted the other way round, this plugin does
nothing and the 405 returns.

## What it does and does not touch

- **Known methods only.** `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`,
  `OPTIONS`, `TRACE`, `CONNECT` — the set the Fetch standard treats
  case-insensitively. A token that names no known method (`PROPFIND`,
  `X-CUSTOM`) is passed through exactly as written: rewriting an unknown token
  would be inventing a rule rather than following one. `methods: ['propfind']`
  widens the set deliberately.
- **One object, corrected in place.** The waterfall's `next()` takes no
  arguments, and the `init` a listener receives is the object the terminal fetch
  is called with, so the method is corrected there. Uppercasing a known method
  is what the Fetch standard does anyway, so the request on the wire is
  unchanged apart from the spelling that was wrong.
- **Not a whitelist.** It does not decide which methods are allowed: a
  `DELETE` on a `data:` URL still answers 405, because the handler's own rule
  is untouched.

## Config

| key | default | meaning |
|---|---|---|
| `mode` | `'normalize'` | `normalize` rewrites; `observe` reports without rewriting; `off` registers no listener |
| `methods` | `[]` | extra method tokens to canonicalise, on top of the standard set |
| `warnLimit` | `20` | cap on `observe` reports per mount; `0` silences |

An unknown key is a validation issue at mount, not a silent no-op.

## Verification

`node --test test/*.spec.mjs` — 15 tests. The integration cases mount the real
`@deepseek-ai/cordis-plugin-http` 1.6.1-alpha.3 with `@deepseek-ai/cordis`
4.2.0-alpha.3 and read a real temporary file through `file:`; one case asserts
the **unmounted** baseline really is 405, so the suite cannot pass by the
defect having already disappeared. Six mutation arms were each run against the
suite and each reddened the assertion it targets: mutation removed (normalise
does nothing), lowercase instead of uppercase, registered without
`{ prepend: true }`, the known-method gate removed, `observe` mode mutating,
and `warnLimit` ignored.

## Boundary

This is a workaround at the plugin layer, not the fix the http plugin itself
needs. The durable change is the case-insensitive comparison in those two
handlers (or an explicit `method: 'GET'` at the `im` call site); once that
lands, unmount this plugin. It also only touches `http/fetch` — a handler that
receives a method from anywhere else is out of its reach.
