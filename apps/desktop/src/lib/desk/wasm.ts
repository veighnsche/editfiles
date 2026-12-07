export function wasmAssetUrl(asset: string): string {
  const base = import.meta.env.BASE_URL;
  if (base.startsWith("http")) return `${base.replace(/\/?$/, "/")}${asset}`;
  if (base.startsWith("/")) return `${base.replace(/\/?$/, "/")}${asset}`;
  const path = self.location.pathname;
  const marker = path.indexOf("/_app/");
  const root = marker >= 0 ? path.slice(0, marker + 1) : "/";
  return `${self.location.origin}${root}${asset}`;
}

export function createWasmLoader(
  asset: string,
  initialize: (url: string) => Promise<unknown>,
): () => Promise<void> {
  let loading: Promise<void> | null = null;
  return () => {
    if (!loading) {
      loading = Promise.resolve(initialize(wasmAssetUrl(asset)))
        .then(() => undefined)
        .catch((error) => {
          loading = null;
          throw error;
        });
    }
    return loading;
  };
}

/** A Batch output from core-text or core-table: the new file and what changed. */
export interface BatchFileResult {
  bytes: Uint8Array;
  extension: string;
  changed: number;
  message: string;
}
