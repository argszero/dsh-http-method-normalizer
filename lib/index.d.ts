import type { Context } from '@deepseek-ai/cordis'

export declare const name: 'http-method-normalizer'

/** Methods the Fetch standard treats case-insensitively. */
export declare const KNOWN_METHODS: readonly string[]

export interface Config {
  /**
   * `normalize` rewrites the method, `observe` reports without rewriting,
   * `off` registers no listener at all. Default `normalize`.
   */
  mode?: 'normalize' | 'observe' | 'off'
  /**
   * Extra method tokens to treat as canonicalisable, on top of the standard
   * set. Default `[]` — an unknown token is never rewritten.
   */
  methods?: string[]
  /** Cap on `observe`-mode reports per mount. Default `20`, `0` silences. */
  warnLimit?: number
}

export declare const DEFAULTS: Readonly<Required<Pick<Config, 'mode' | 'warnLimit'>> & { methods: readonly string[] }>

/**
 * The spelling the method should carry, or `undefined` when nothing is to be
 * done. Returns `undefined` for an already-canonical method and for any token
 * that does not name a known HTTP method.
 */
export declare function normalizeMethod(method: unknown, extra?: readonly string[]): string | undefined

export interface ObserveReport {
  original: string
  canonical: string
  url: string
  /** True on the report that reaches `warnLimit`. */
  suppressed: boolean
}

export type HttpFetchListener = (
  url: URL,
  init: RequestInit | undefined,
  config: unknown,
  next: () => Promise<Response>,
) => Promise<Response>

/** Build the `http/fetch` listener; `report` is called only in `observe` mode. */
export declare function createListener(config?: Config, report?: (info: ObserveReport) => void): HttpFetchListener

export declare const Config: { '~standard': { version: 1, vendor: string, validate(value: unknown): unknown } }

export declare function apply(ctx: Context, config?: Config): void

declare const plugin: { name: typeof name, Config: typeof Config, apply: typeof apply }
export default plugin
