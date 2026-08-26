/**
 * Environment loading + fail-fast validation (design/STACK.md: "Configuration
 * and validation"). Everything ApplyGate needs comes from the local .env file.
 */

import dotenv from 'dotenv';

dotenv.config();

export interface ApplyGateEnv {
  openaiBaseUrl: string;
  openaiApiKey: string;
  mainAgentModel: string;
  trueforgeBaseUrl: string;
  trueforgeToken?: string | undefined;
  daytonaApiKey?: string | undefined;
  demoToAddress: string;
  trackerDbPath: string;
  trackerPort: number;
  workspaceGmailUrl?: string | undefined;
}

export class ConfigError extends Error {
  constructor(missing: string[]) {
    super(
      'ApplyGate is missing required configuration in .env:\n' +
        missing.map((v) => `  • ${v}`).join('\n') +
        '\nCopy .env.example to .env and fill in the values.',
    );
    this.name = 'ConfigError';
  }
}

export function loadEnv(): ApplyGateEnv {
  const required = ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'MAIN_AGENT_MODEL', 'DEMO_TO_ADDRESS'];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new ConfigError(missing);
  }
  return {
    openaiBaseUrl: process.env.OPENAI_BASE_URL!.trim(),
    openaiApiKey: process.env.OPENAI_API_KEY!.trim(),
    mainAgentModel: process.env.MAIN_AGENT_MODEL!.trim(),
    trueforgeBaseUrl: process.env.TRUEFORGE_BASE_URL?.trim() || 'http://localhost:8790',
    trueforgeToken: process.env.TRUEFORGE_TOKEN?.trim() || undefined,
    daytonaApiKey: process.env.DAYTONA_API_KEY?.trim() || undefined,
    demoToAddress: process.env.DEMO_TO_ADDRESS!.trim(),
    trackerDbPath: process.env.TRACKER_DB_PATH?.trim() || './data/applygate.db',
    trackerPort: Number(process.env.TRACKER_PORT ?? 8941),
    workspaceGmailUrl: process.env.WORKSPACE_GMAIL_MCP_URL?.trim() || undefined,
  };
}
