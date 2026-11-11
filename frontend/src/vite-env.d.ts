/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Backend base URL: `/api` (the Vite proxy in development, worker/index.ts in production), or the backend's own address. */
  readonly VITE_API_URL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** Changes whenever the API's shapes do (src/api/schema.ts); see vite.config.ts. */
declare const __API_VERSION__: string
