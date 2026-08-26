/**
 * ApplyGate bootstrap — one-shot setup against a running TrueForge server.
 * Idempotent: registers the custom model provider, Daytona sandbox, the MCP
 * connectors (exa, tracker, gmail), and upserts the `applygate` agent.
 *
 * Usage: npm run bootstrap
 */

import fs from 'node:fs';
import path from 'node:path';
import { TrueForge } from '@truefoundry/trueforge-sdk';
import { loadEnv } from './env.js';

const PROVIDER_NAME = 'applygate-inference';
const AGENT_NAME = 'applygate';

type Step = { label: string; run: () => Promise<string> };

async function main(): Promise<void> {
  const env = loadEnv();
  const client = new TrueForge({
    baseUrl: env.trueforgeBaseUrl,
    timeoutInSeconds: 120,
    ...(env.trueforgeToken ? { token: env.trueforgeToken } : {}),
  });

  // Fail fast when the TrueForge server is unreachable (avoids long SDK timeouts).
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const probe = await fetch(`${env.trueforgeBaseUrl}/api/v1/agents`, {
      signal: controller.signal,
      ...(env.trueforgeToken ? { headers: { Authorization: `Bearer ${env.trueforgeToken}` } } : {}),
    });
    clearTimeout(timer);
    if (!probe.ok && probe.status !== 401) throw new Error(`HTTP ${probe.status}`);
  } catch {
    console.error(
      `✗ Cannot reach TrueForge at ${env.trueforgeBaseUrl}.\n` +
        '  Start it first in another terminal:  npx @truefoundry/trueforge@latest',
    );
    process.exit(1);
  }

  const steps: Step[] = [
    {
      label: 'model provider (OpenAI-compatible, from .env)',
      run: async () => {
        await client.settings.modelProviders.createOrUpdate({
          manifest: {
            type: 'custom',
            name: PROVIDER_NAME,
            base_url: env.openaiBaseUrl,
            auth: { api_key: env.openaiApiKey },
            models: [
              {
                name: env.mainAgentModel,
                model_id: env.mainAgentModel,
                properties: { context_length: 128000, max_output_tokens: 8192 },
              },
            ],
          } as never,
        });
        return `${PROVIDER_NAME} → ${env.openaiBaseUrl} (${env.mainAgentModel})`;
      },
    },
    {
      label: 'Daytona sandbox provider',
      run: async () => {
        if (!env.daytonaApiKey) return 'skipped — set DAYTONA_API_KEY to enable the sandbox';
        await client.settings.sandboxProviders.createOrUpdate({
          manifest: {
            type: 'daytona',
            auth: { apiKey: env.daytonaApiKey },
            execTimeoutMs: 60000,
            autoStopIntervalInMinutes: 5,
            autoArchiveIntervalInMinutes: 60,
            autoDeleteIntervalInMinutes: 7200,
          } as never,
        });
        return 'daytona connected';
      },
    },
    {
      label: 'connector: exa (free web fetch/search)',
      run: async () => {
        await client.settings.mcpServers.createOrUpdate({
          manifest: {
            type: 'remote',
            name: 'exa',
            url: 'https://mcp.exa.ai/mcp',
            description: 'Search the web, fetch page contents, and find similar pages.',
          } as never,
        });
        return 'exa registered (no API key needed)';
      },
    },
    {
      label: 'connector: applygate-tracker (local SQLite tool)',
      run: async () => {
        const trackerUrl = `http://localhost:${env.trackerPort}/mcp`;
        const healthUrl = `http://localhost:${env.trackerPort}/health`;
        try {
          const response = await fetch(healthUrl);
          if (!response.ok) throw new Error(`health returned ${response.status}`);
        } catch {
          return `skipped — tracker not running. Start it first: npm run tracker (expected at ${trackerUrl})`;
        }
        await client.settings.mcpServers.createOrUpdate({
          manifest: {
            type: 'remote',
            name: 'applygate-tracker',
            url: trackerUrl,
            description: 'Purpose-built application tracker: duplicate protection + application state.',
          } as never,
        });
        return `applygate-tracker registered at ${trackerUrl}`;
      },
    },
    {
      label: 'connector: workspace-gmail (dummy demo account)',
      run: async () => {
        const gmailUrl = env.workspaceGmailUrl ?? 'http://localhost:8000/mcp';
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          await fetch(gmailUrl, { method: 'GET', signal: controller.signal });
          clearTimeout(timer);
        } catch {
          return `skipped — Gmail MCP not reachable at ${gmailUrl}. Start workspace-mcp and re-run bootstrap.`;
        }
        await client.settings.mcpServers.createOrUpdate({
          manifest: {
            type: 'remote',
            name: 'workspace-gmail',
            url: gmailUrl,
            description: 'Gmail (dummy demo account) — send and read back application emails.',
          } as never,
        });
        return `workspace-gmail registered at ${gmailUrl}`;
      },
    },
  ];

  console.log('ApplyGate bootstrap →', env.trueforgeBaseUrl);
  for (const step of steps) {
    try {
      const detail = await step.run();
      console.log(`  ✓ ${step.label} — ${detail}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`  ✗ ${step.label} — ${message}`);
    }
  }

  await upsertAgent(client, env);
}

async function upsertAgent(client: TrueForge, env: ReturnType<typeof loadEnv>): Promise<void> {
  try {
    const base = JSON.parse(
      fs.readFileSync(path.resolve('agent/applygate.agent.base.json'), 'utf8'),
    ) as Record<string, unknown>;
    const instructions = fs.readFileSync(path.resolve('agent/applygate.instructions.md'), 'utf8');
    const manifest = { ...base, model: { name: env.mainAgentModel }, instructions };

    const { data: listed } = await client.agents.list();
    const items = Array.isArray(listed) ? listed : ((listed as { items?: unknown[] })?.items ?? []);
    const existing = (items as Array<{ id: string; name: string }>).find((a) => a.name === AGENT_NAME);

    if (existing) {
      await client.agents.update(existing.id, { manifest: manifest as never });
      console.log(`  ✓ agent '${AGENT_NAME}' updated (id ${existing.id})`);
    } else {
      await client.agents.create({ name: AGENT_NAME, manifest: manifest as never });
      console.log(`  ✓ agent '${AGENT_NAME}' created`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  ✗ agent '${AGENT_NAME}' — ${message}`);
  }
}

main().catch((error) => {
  console.error('Bootstrap failed:', error);
  process.exit(1);
});
