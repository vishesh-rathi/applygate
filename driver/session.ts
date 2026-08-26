/**
 * ApplyGate session — drives the TrueForge agent over the SDK:
 * streams turns, indexes tool calls, resolves approval/question gates,
 * and resumes paused turns. All UI concerns live elsewhere; this layer
 * emits friendly, pre-humanized callbacks.
 */

import fs from 'node:fs';
import path from 'node:path';
import { TrueForge } from '@truefoundry/trueforge-sdk';
import type { ApplyGateEnv } from './env.js';
import {
  narrateToolCall,
  narrateToolResult,
  previewText,
  tryParseVerdict,
  type FitVerdict,
  type ToolNarration,
} from './humanize.js';

export interface ToolStartInfo {
  toolCallId: string;
  toolName: string;
  serverName?: string;
  narration: ToolNarration;
}

export interface ApprovalGate {
  threadId: string;
  toolCallId: string;
  toolName: string;
  serverName?: string;
  argsJson?: string;
  narration: ToolNarration;
}

export interface QuestionGate {
  threadId: string;
  toolCallId: string;
  question: string;
  options: string[];
}

export interface SessionEvents {
  onAssistantDelta(threadId: string, content: string): void;
  onToolStart(threadId: string, info: ToolStartInfo): void;
  onToolEnd(threadId: string, toolCallId: string, ok: boolean, summary?: string): void;
  onSubagentStart(threadId: string, title: string): void;
  onSubagentDone(threadId: string, ok: boolean, outputText?: string): void;
  onVerdict(verdict: FitVerdict): void;
  onSandbox(sandboxId: string): void;
  onMcpAuth(servers: Array<{ name: string; authUrl: string }>): void;
  onApprovalNeeded(gate: ApprovalGate): void;
  onQuestionNeeded(gate: QuestionGate): void;
  onTurnDone(status: 'done' | 'error' | 'cancelled', message?: string): void;
  onStatus(text: string): void;
}

interface IndexedToolCall {
  id: string;
  name: string;
  argsJson?: string;
  serverName?: string;
}

export class ApplyGateSession {
  private readonly client: TrueForge;
  private sessionId: string | null = null;
  private readonly toolCallsById = new Map<string, IndexedToolCall>();
  private readonly subagentTitles = new Map<string, string>();

  constructor(
    private readonly env: ApplyGateEnv,
    private readonly events: SessionEvents,
  ) {
    this.client = new TrueForge({
      baseUrl: env.trueforgeBaseUrl,
      timeoutInSeconds: 1800,
      ...(env.trueforgeToken ? { token: env.trueforgeToken } : {}),
    });
  }

  get hasSession(): boolean {
    return this.sessionId !== null;
  }

  /** Opens the session and sends the first turn: job URL + demo recipient + resume. */
  async start(jobUrl: string, resumePdfPath?: string): Promise<void> {
    const { data: session } = await this.client.sessions.create({ agent: { name: 'applygate' } });
    this.sessionId = session.id;

    const textParts = [
      `DEMO_RECIPIENT: ${this.env.demoToAddress}`,
      `Apply to this live job posting: ${jobUrl}`,
    ];
    if (resumePdfPath) {
      textParts.push('The candidate resume is attached as a PDF.');
    } else {
      textParts.push('Ask me for the resume if you need it.');
    }

    const content: Array<Record<string, unknown>> = [{ type: 'text', text: textParts.join('\n\n') }];
    if (resumePdfPath) {
      const bytes = fs.readFileSync(path.resolve(resumePdfPath));
      content.push({
        type: 'file',
        name: path.basename(resumePdfPath),
        data: `data:application/pdf;base64,${bytes.toString('base64')}`,
      });
    }

    await this.streamTurn([{ type: 'user.message', content }]);
  }

  /** Sends a plain follow-up message (used for chat-style interaction). */
  async sendFollowUp(text: string): Promise<void> {
    await this.streamTurn([{ type: 'user.message', content: text }]);
  }

  /** Resumes a paused turn with an allow/deny decision. */
  async approve(gate: ApprovalGate, allow: boolean, reason?: string): Promise<void> {
    await this.streamTurn([
      {
        type: 'user.tool_approval',
        threadId: gate.threadId,
        toolCallId: gate.toolCallId,
        approval: allow ? { status: 'allow' } : { status: 'deny', ...(reason ? { reason } : {}) },
      },
    ]);
  }

  /** Resumes a paused turn with the human's answer to ask_user_question. */
  async answerQuestion(gate: QuestionGate, answer: string): Promise<void> {
    await this.streamTurn([
      { type: 'user.tool_response', threadId: gate.threadId, toolCallId: gate.toolCallId, content: answer },
    ]);
  }

  // ── internals ────────────────────────────────────────────────────────────

  private async streamTurn(input: unknown[]): Promise<void> {
    if (!this.sessionId) throw new Error('No session — call start() first.');
    const response = await this.client.sessions.createTurnStream(this.sessionId, {
      input: input as never,
    });
    const stream = await response;

    for await (const { data: event } of stream.withMetadata()) {
      this.handleEvent(event as TrueForgeEvent);
    }
  }

  private handleEvent(event: TrueForgeEvent): void {
    switch (event.type) {
      case 'model.message': {
        for (const call of event.toolCalls ?? []) {
          const serverName = call.toolInfo?.type === 'mcp' ? call.toolInfo.serverName : undefined;
          const info: IndexedToolCall = {
            id: call.id,
            name: call.function?.name ?? 'unknown',
            argsJson: call.function?.arguments,
            serverName,
          };
          this.toolCallsById.set(call.id, info);
          this.events.onToolStart(event.threadId, {
            toolCallId: call.id,
            toolName: info.name,
            serverName,
            narration: narrateToolCall(serverName, info.name, info.argsJson),
          });
        }
        const text = messageText(event.content);
        if (text) {
          const verdict = tryParseVerdict(text);
          if (verdict) this.events.onVerdict(verdict);
        }
        break;
      }

      case 'model.message.delta': {
        if (typeof event.content === 'string' && event.content) {
          this.events.onAssistantDelta(event.threadId, event.content);
        }
        break;
      }

      case 'tool.response': {
        const call = this.toolCallsById.get(event.toolCallId);
        const content = typeof event.content === 'string' ? event.content : '';
        const looksFailed = /"isError":\s*true|DUPLICATE:|Illegal state transition|verification failed/i.test(content);
        const summary = call ? narrateToolResult(call.name, content, looksFailed) : undefined;
        this.events.onToolEnd(event.threadId, event.toolCallId, !looksFailed, summary);
        const verdict = tryParseVerdict(content);
        if (verdict) this.events.onVerdict(verdict);
        break;
      }

      default:
        this.handleEventPart2(event);
    }
  }

  private handleEventPart2(event: TrueForgeEvent): void {
    switch (event.type) {
      case 'thread.created': {
        if (event.threadId && event.title) {
          this.subagentTitles.set(event.threadId, event.title);
          this.events.onSubagentStart(event.threadId, event.title);
        }
        break;
      }

      case 'thread.done': {
        if (!event.threadId) break;
        const title = this.subagentTitles.get(event.threadId) ?? 'subagent';
        const ok = event.state?.status !== 'error';
        const outputText = messageText(event.state?.output?.content);
        if (outputText) {
          const verdict = tryParseVerdict(outputText);
          if (verdict) this.events.onVerdict(verdict);
        }
        this.events.onSubagentDone(event.threadId, ok, outputText ?? title);
        break;
      }

      case 'sandbox.created': {
        if (event.sandboxId) this.events.onSandbox(event.sandboxId);
        break;
      }

      case 'mcp.auth_required': {
        this.events.onMcpAuth((event.mcpServers ?? []).map((s) => ({ name: s.name, authUrl: s.authUrl })));
        break;
      }

      case 'turn.done': {
        const state = event.state;
        if (!state) return;
        if (state.status === 'error') {
          this.events.onTurnDone('error', state.message);
          return;
        }
        if (state.status === 'cancelled') {
          this.events.onTurnDone('cancelled');
          return;
        }
        const actions = state.requiredActions ?? [];
        if (actions.length === 0) {
          this.events.onTurnDone('done');
          return;
        }
        for (const action of actions) {
          if (action.type === 'tool.approval_required') {
            for (const ref of action.toolCalls ?? []) {
              this.emitApprovalGate(action.threadId, ref.id);
            }
          } else if (action.type === 'tool.response_required') {
            for (const ref of action.toolCalls ?? []) {
              this.emitQuestionGate(action.threadId, ref.id);
            }
          } else if (action.type === 'mcp.auth_required') {
            this.events.onMcpAuth(
              (action.mcpServers ?? []).map((s) => ({ name: s.name, authUrl: s.authUrl })),
            );
          }
        }
        break;
      }

      default:
        break;
    }
  }

  private emitApprovalGate(threadId: string, toolCallId: string): void {
    const call = this.toolCallsById.get(toolCallId);
    const toolName = call?.name ?? 'unknown tool';
    const serverName = call?.serverName;
    this.events.onApprovalNeeded({
      threadId,
      toolCallId,
      toolName,
      serverName,
      argsJson: call?.argsJson,
      narration: narrateToolCall(serverName, toolName, call?.argsJson),
    });
  }

  private emitQuestionGate(threadId: string, toolCallId: string): void {
    const call = this.toolCallsById.get(toolCallId);
    let question = 'The agent needs your decision:';
    let options: string[] = [];
    try {
      const parsed = JSON.parse(call?.argsJson ?? '{}') as { question?: string; options?: string[] };
      if (typeof parsed.question === 'string') question = parsed.question;
      if (Array.isArray(parsed.options)) {
        options = parsed.options.filter((o): o is string => typeof o === 'string');
      }
    } catch {
      /* keep defaults */
    }
    this.events.onQuestionNeeded({ threadId, toolCallId, question, options });
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** Minimal structural typing for the parsed SDK stream events we consume. */
type TrueForgeEvent = {
  type: string;
  threadId: string;
  content?: unknown;
  toolCalls?: Array<{
    id: string;
    function?: { name?: string; arguments?: string };
    toolInfo?: { type: string; serverName?: string };
  }>;
  toolCallId: string;
  title?: string;
  sandboxId?: string;
  mcpServers?: Array<{ name: string; authUrl: string }>;
  state?: {
    status: 'done' | 'error' | 'cancelled' | 'running';
    message?: string;
    output?: { content?: unknown };
    requiredActions?: Array<{
      type: string;
      threadId: string;
      toolCalls?: Array<{ id: string; sourceEventId: string }>;
      mcpServers?: Array<{ name: string; authUrl: string }>;
    }>;
  };
};

function messageText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .filter((p): p is { type: string; text?: string } => typeof p === 'object' && p !== null)
      .map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : ''));
    const joined = parts.join('');
    return joined || undefined;
  }
  return undefined;
}
