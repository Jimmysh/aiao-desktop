export interface TlsOptions {
  host: string;
  port: number;
  cert: string;
  key: string;
}

export function privateAddress(host: string): boolean;
export function tlsListenerOptions(env: NodeJS.ProcessEnv): TlsOptions | undefined;
