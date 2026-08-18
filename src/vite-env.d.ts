/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** FortyGuard API base URL. Unset in the mock build. */
  readonly VITE_FG_BASE_URL?: string
  /** FortyGuard API key, sent as the `api-key` header. Unset in the mock build. */
  readonly VITE_FG_API_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
