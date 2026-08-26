/**
 * ApplyGate tracker — purpose-built MCP server (streamable HTTP).
 *
 * This is the "dedicated agent tool" required by design/IDEA.md: a small server that
 * exposes ONLY the SQLite operations the ApplyGate workflow needs. It is not
 * a generic SQLite MCP — there is no SQL surface at all, and the duplicate
 * rule plus the state machine are enforced here, so the agent cannot bypass
 * them through ordinary SQL text.
 *
 * TrueForge connects to it as a remote MCP server (Settings → Connectors →
 * Add MCP Server → http://localhost:<TRACKER_PORT>/mcp).
 */

import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import express, { type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import dotenv from 'dotenv';
import { TrackerDb, type ApplicationView } from './db.js';

dotenv.config();

const JD_HASH_SCHEMA = {
  jd_hash: z
    .string()
    .min(8)
    .describe('Deterministic hash of the normalized job description text.'),
};

function ok(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

export function createTrackerServer(db: TrackerDb): McpServer {
  const server = new McpServer({ name: 'applygate-tracker', version: '0.1.0' });

  // ── read tools ───────────────────────────────────────────────────────────

  server.registerTool(
    'tracker_check_duplicate',
    {
      title: 'Check for a duplicate application',
      description:
        'Check whether an application for this jd_hash already exists. Call this BEFORE doing ' +
        'packet work. Returns { duplicate: true, application } when the job was already handled; ' +
        'the workflow must stop and report the duplicate in that case.',
      inputSchema: JD_HASH_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ jd_hash }) => {
      try {
        const existing = db.checkDuplicate(jd_hash);
        return ok(existing ? { duplicate: true, application: existing } : { duplicate: false });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'tracker_get_application',
    {
      title: 'Get application state',
      description: 'Retrieve the full application record (state, history, packet, send details) for a jd_hash.',
      inputSchema: JD_HASH_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ jd_hash }) => {
      try {
        return ok(db.getApplication(jd_hash));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'tracker_list_applications',
    {
      title: 'List all applications',
      description: 'List every tracked application, newest first.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return ok(db.listApplications());
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ── write tools (state machine, enforced server-side) ────────────────────

  server.registerTool(
    'tracker_record_evaluation',
    {
      title: 'Record a new application (evaluated)',
      description:
        'Create the application record after the fit verdict. Starts the state machine at ' +
        "'evaluated'. REFUSES duplicates: if the jd_hash already exists this fails and the " +
        'workflow must stop.',
      inputSchema: {
        ...JD_HASH_SCHEMA,
        job_url: z.string().url().describe('Live URL of the job posting.'),
        title: z.string().min(1).describe('Job title.'),
        employer: z.string().min(1).describe('Employer name.'),
        real_apply_email: z
          .string()
          .email()
          .optional()
          .describe('The real hiring address extracted from the posting (recorded, never mailed in the demo).'),
        fit: z.enum(['good', 'bad']).describe('Fit verdict from the fit subagent.'),
        justification: z.string().min(1).describe('Fit justification from the fit subagent.'),
        skills_matched: z.array(z.string()).describe('Skills matched between resume and JD.'),
        skills_missing: z.array(z.string()).describe('Skills required by the JD but missing from the resume.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        return ok(db.recordEvaluation(args));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'tracker_record_packet',
    {
      title: 'Record packet built',
      description: "Record that the one-page apply packet was built in the sandbox. Moves state to 'packet_built'.",
      inputSchema: {
        ...JD_HASH_SCHEMA,
        packet_summary: z.string().min(1).describe('Short human-readable summary of the packet (file name + contents).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ jd_hash, packet_summary }) => {
      try {
        return ok(db.recordPacket(jd_hash, packet_summary));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'tracker_record_send_approval',
    {
      title: 'Record send approval',
      description:
        'Record that the human explicitly approved sending. Call ONLY after the human approved at the ' +
        "send gate. Moves state to 'send_approved'.",
      inputSchema: {
        ...JD_HASH_SCHEMA,
        demo_recipient: z
          .string()
          .email()
          .describe('The demo recipient address the email will actually go to (DEMO_TO_ADDRESS).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ jd_hash, demo_recipient }) => {
      try {
        return ok(db.recordSendApproval(jd_hash, demo_recipient));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'tracker_record_sent',
    {
      title: 'Record email sent',
      description:
        "Record the Gmail send with the returned Gmail message id. Moves state to 'sent'. " +
        'This does NOT mark the job as applied — read-back verification must still happen.',
      inputSchema: {
        ...JD_HASH_SCHEMA,
        gmail_message_id: z.string().min(1).describe('Message id returned by the Gmail send tool.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ jd_hash, gmail_message_id }) => {
      try {
        return ok(db.recordSent(jd_hash, gmail_message_id));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'tracker_mark_applied',
    {
      title: 'Mark application as applied',
      description:
        'Final step. Call ONLY after the sent message was verified to exist via the Gmail read-back. ' +
        'The verified message id must match the one recorded at send time, otherwise this fails. ' +
        "Moves state to 'applied'.",
      inputSchema: {
        ...JD_HASH_SCHEMA,
        verified_gmail_message_id: z
          .string()
          .min(1)
          .describe('Message id found in the Gmail sent folder during read-back verification.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ jd_hash, verified_gmail_message_id }) => {
      try {
        return ok(db.markApplied(jd_hash, verified_gmail_message_id));
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}

export interface TrackerServerHandle {
  url: string;
  close: () => Promise<void>;
}

/**
 * Starts the tracker MCP server over streamable HTTP at /mcp.
 * Each MCP session gets its own transport bound to the shared TrackerDb.
 */
export async function startTrackerServer(options: {
  dbPath: string;
  port: number;
}): Promise<TrackerServerHandle> {
  const db = new TrackerDb(options.dbPath);
  const transports: Record<string, StreamableHTTPServerTransport> = {};

  const app = express();
  app.use(express.json());

  app.all('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    if (req.method === 'POST') {
      if (sessionId && transports[sessionId]) {
        await transports[sessionId].handleRequest(req, res, req.body);
        return;
      }
      if (!sessionId && isInitializeRequest(req.body)) {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            transports[sid] = transport;
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) delete transports[transport.sessionId];
        };
        const server = createTrackerServer(db);
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: No valid session ID provided' },
        id: null,
      });
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (sessionId && transports[sessionId]) {
        await transports[sessionId].handleRequest(req, res);
        return;
      }
      res.status(400).send('Invalid or missing session ID');
      return;
    }

    res.status(405).send('Method Not Allowed');
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'applygate-tracker' });
  });

  const httpServer = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(options.port, () => resolve(s));
  });

  const url = `http://localhost:${options.port}/mcp`;
  return {
    url,
    close: async () => {
      for (const transport of Object.values(transports)) {
        await transport.close();
      }
      await new Promise<void>((resolve, reject) =>
        httpServer.close((err) => (err ? reject(err) : resolve())),
      );
      db.close();
    },
  };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const port = Number(process.env.TRACKER_PORT ?? 8941);
  const dbPath = process.env.TRACKER_DB_PATH ?? './data/applygate.db';
  startTrackerServer({ port, dbPath })
    .then(({ url }) => {
      console.log(`✔ applygate-tracker listening at ${url}`);
      console.log(`  database: ${dbPath}`);
      console.log('  register it in TrueForge: Settings → Connectors → Add MCP Server →', url);
    })
    .catch((error) => {
      console.error('Failed to start applygate-tracker:', error);
      process.exit(1);
    });
}

