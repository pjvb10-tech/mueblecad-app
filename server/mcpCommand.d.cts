export interface McpLaunch { command: string; args: string[]; env: Record<string, string> }
export interface ClientBlock { title: string; mode: 'stdio' | 'http'; file?: string; text: string; note?: string }
export interface ClientConfig { id: string; label: string; intro: string; blocks: ClientBlock[]; check: string }
export const TOKEN_MARK: string;
export function mcpCommands(launch: McpLaunch, platform?: string): { claudeCode: string; json: string };
export function clientConfigs(launch: McpLaunch, url: string | null, platform?: string, home?: string, appData?: string): ClientConfig[];
