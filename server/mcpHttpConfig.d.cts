export interface McpHttpConfig { port: number; autoStart: boolean; token: string | null }
export const DEFAULT_PORT: number;
export const CONFIG_NAME: string;
export function validPort(p: unknown): p is number;
export function validToken(t: unknown): t is string;
export function newToken(): string;
export function readConfig(file: string): McpHttpConfig;
export function writeConfig(file: string, cfg: McpHttpConfig): void;
