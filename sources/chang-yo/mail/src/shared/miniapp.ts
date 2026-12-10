// This is the subset used by this package, from the official Mini App Node contract.
export interface MiniAppContext {
  pluginId: string;
  pluginRoot: string;
  dataDir: string;
  listen: { host: '127.0.0.1'; port: number };
  signal: AbortSignal;
  logger: { info(event: string): void; warn(event: string): void; error(event: string): void };
}

declare global {
  interface Window {
    miniapp?: {
      capabilities?: { has(name: string): boolean };
      host?: {
        ui?: {
          subscribe(listener: (state: { theme: 'light' | 'dark' }) => void): {
            dispose(): void;
          };
        };
      };
    };
  }
}
