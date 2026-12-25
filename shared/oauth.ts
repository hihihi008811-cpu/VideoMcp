// Shared by the website and the Worker for the Claude connection.

export const MCP_PATH = '/mcp';
export const SCOPE = 'studio';

export interface ConsentRequest {
  clientName: string;
  redirectHost: string;
  /** True when the app receives the answer on this device (a local program). */
  loopback: boolean;
}

export interface Connection {
  id: string;
  clientName: string;
  redirectHost: string;
  grantedAt: number;
  lastUsedAt: number | null;
}
