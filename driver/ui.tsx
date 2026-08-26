/**
 * ApplyGate terminal UI — Ink-based, Claude-Code-style interface.
 *
 * Design rules (from the product requirements):
 *  - Every agent step is displayed beautifully and in plain language.
 *  - No raw JSON or technical payloads — the humanizer narrates each action.
 *  - Gates (send approval, bad-fit decision) are unmissable, interactive panels.
 */

import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import type { FitVerdict, ToolNarration } from './humanize.js';

// ── feed item model ──────────────────────────────────────────────────────────

export type FeedItem =
  | { kind: 'assistant'; id: string; text: string }
  | {
      kind: 'tool';
      id: string;
      narration: ToolNarration;
      status: 'running' | 'ok' | 'fail';
      summary?: string;
    }
  | {
      kind: 'subagent';
      id: string;
      title: string;
      status: 'running' | 'done' | 'error';
      preview?: string;
    }
  | { kind: 'verdict'; id: string; verdict: FitVerdict }
  | { kind: 'note'; id: string; icon: string; text: string; tone: 'info' | 'success' | 'warn' | 'error' };

const DIM = 'gray';

// ── feed renderers ───────────────────────────────────────────────────────────

export function FeedItemView({ item }: { item: FeedItem }): React.ReactNode {
  switch (item.kind) {
    case 'assistant':
      return (
        <Box flexDirection="column" marginTop={1}>
          <Box>
            <Text color="cyan" bold>
              ❯ ApplyGate
            </Text>
          </Box>
          <Box paddingLeft={2}>
            <Text wrap="wrap">{item.text.trim()}</Text>
          </Box>
        </Box>
      );

    case 'tool':
      return <ToolCard narration={item.narration} status={item.status} summary={item.summary} />;

    case 'subagent':
      return <SubagentCard title={item.title} status={item.status} preview={item.preview} />;

    case 'verdict':
      return <VerdictCard verdict={item.verdict} />;

    case 'note': {
      const color =
        item.tone === 'success' ? 'green' : item.tone === 'warn' ? 'yellow' : item.tone === 'error' ? 'red' : DIM;
      return (
        <Box marginTop={1}>
          <Text color={color}>
            {item.icon} {item.text}
          </Text>
        </Box>
      );
    }
  }
}

function ToolCard({
  narration,
  status,
  summary,
}: {
  narration: ToolNarration;
  status: 'running' | 'ok' | 'fail';
  summary?: string;
}): React.ReactNode {
  return (
    <Box marginTop={1} paddingLeft={2}>
      <Box width={3} flexShrink={0}>
        {status === 'running' ? (
          <Text color="cyan">
            <Spinner type="dots" />
          </Text>
        ) : status === 'ok' ? (
          <Text color="green">✓</Text>
        ) : (
          <Text color="red">✗</Text>
        )}
      </Box>
      <Box flexDirection="column">
        <Text>
          {narration.icon} <Text bold>{narration.label}</Text>
          {narration.detail ? <Text color={DIM}> · {narration.detail}</Text> : null}
        </Text>
        {summary ? <Text color={DIM}>  {summary}</Text> : null}
      </Box>
    </Box>
  );
}

function SubagentCard({
  title,
  status,
  preview,
}: {
  title: string;
  status: 'running' | 'done' | 'error';
  preview?: string;
}): React.ReactNode {
  return (
    <Box marginTop={1} marginLeft={2} borderStyle="round" borderColor="magenta" flexDirection="column" paddingX={1}>
      <Text color="magenta" bold>
        🧠 subagent · {title}{' '}
        {status === 'running' ? '…working' : status === 'done' ? '· done' : '· error'}
      </Text>
      {preview ? <Text color={DIM}>{preview}</Text> : null}
    </Box>
  );
}

function VerdictCard({ verdict }: { verdict: FitVerdict }): React.ReactNode {
  const good = verdict.fit === 'good';
  const matched = verdict.skills_matched.slice(0, 6);
  const missing = verdict.skills_missing.slice(0, 6);
  return (
    <Box
      marginTop={1}
      borderStyle="double"
      borderColor={good ? 'green' : 'yellow'}
      flexDirection="column"
      paddingX={1}
    >
      <Text bold color={good ? 'green' : 'yellow'}>
        {good ? '✓ FIT VERDICT — GOOD MATCH' : '⚠ FIT VERDICT — NOT A STRONG MATCH'}
      </Text>
      <Text wrap="wrap">{verdict.justification}</Text>
      {matched.length > 0 ? (
        <Text color="green">  ✔ matched: {matched.join(' · ')}</Text>
      ) : null}
      {missing.length > 0 ? (
        <Text color="yellow">  ✘ missing: {missing.join(' · ')}</Text>
      ) : null}
    </Box>
  );
}

// ── gates ────────────────────────────────────────────────────────────────────

export interface EmailPreview {
  to?: string;
  subject?: string;
  bodyPreview?: string;
}

export function extractEmailPreview(argsJson?: string): EmailPreview | undefined {
  if (!argsJson) return undefined;
  try {
    const args = JSON.parse(argsJson) as Record<string, unknown>;
    const pick = (...keys: string[]): string | undefined => {
      for (const key of keys) {
        const value = args[key];
        if (typeof value === 'string' && value.trim()) return value;
      }
      return undefined;
    };
    const to = pick('to', 'recipient', 'recipients');
    const subject = pick('subject');
    const body = pick('body', 'message', 'content');
    if (!to && !subject && !body) return undefined;
    return { to, subject, bodyPreview: body ? body.replace(/\s+/g, ' ').slice(0, 200) : undefined };
  } catch {
    return undefined;
  }
}

export function ApprovalGateView({
  narration,
  email,
  demoToAddress,
  busy,
}: {
  narration: ToolNarration;
  email?: EmailPreview;
  demoToAddress: string;
  busy: boolean;
}): React.ReactNode {
  return (
    <Box marginTop={1} borderStyle="double" borderColor="red" flexDirection="column" paddingX={1}>
      <Text color="red" bold>
        ✋ APPROVAL NEEDED — the agent wants to send an email
      </Text>
      <Text>
        {narration.icon} {narration.label}
      </Text>
      {email ? (
        <Box flexDirection="column" marginTop={1}>
          {email.to ? (
            <Text>
              <Text color={DIM}>To:      </Text> {email.to}
              {email.to.toLowerCase() === demoToAddress.toLowerCase() ? (
                <Text color="green">  (safe demo address ✓)</Text>
              ) : (
                <Text color="red" bold>  ⚠ NOT the demo address!</Text>
              )}
            </Text>
          ) : null}
          {email.subject ? (
            <Text>
              <Text color={DIM}>Subject: </Text> {email.subject}
            </Text>
          ) : null}
          {email.bodyPreview ? <Text color={DIM}>“{email.bodyPreview}…”</Text> : null}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color={DIM}>The real hiring address is never mailed — demo sends go to {demoToAddress}.</Text>
      </Box>
      <Box marginTop={1}>
        {busy ? (
          <Text color="cyan">
            <Spinner type="dots" /> sending…
          </Text>
        ) : (
          <Text bold>
            Press <Text color="green" bold>y</Text> to approve · <Text color="red" bold>n</Text> to deny
          </Text>
        )}
      </Box>
    </Box>
  );
}

export function QuestionGateView({
  question,
  options,
  selected,
}: {
  question: string;
  options: string[];
  selected: number;
}): React.ReactNode {
  return (
    <Box marginTop={1} borderStyle="double" borderColor="yellow" flexDirection="column" paddingX={1}>
      <Text color="yellow" bold>
        ❓ DECISION NEEDED
      </Text>
      <Text wrap="wrap">{question}</Text>
      {options.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {options.map((option, index) => (
            <Text key={index} color={index === selected ? 'cyan' : undefined} bold={index === selected}>
              {index === selected ? '  ▸ ' : '    '}
              {option}
            </Text>
          ))}
          <Text color={DIM}>  ↑/↓ to choose · enter to confirm · or type a free-text answer</Text>
        </Box>
      ) : (
        <Text color={DIM}>Type your answer and press enter…</Text>
      )}
    </Box>
  );
}

// ── header + status bar ──────────────────────────────────────────────────────

const TIMELINE_STEPS = ['evaluated', 'packet built', 'send approved', 'sent', 'applied'] as const;

export function Header({ model, baseUrl }: { model: string; baseUrl: string }): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Text bold color="green">
        ┌─ ApplyGate ─────────────────────────────────────────────────────────┐
      </Text>
      <Text bold color="green">
        │ <Text color="white" bold>the agent that applies for you — only when you say send</Text>             │
      </Text>
      <Text color="green">
        └─ model: <Text color={DIM}>{model}</Text> · harness: <Text color={DIM}>{baseUrl}</Text>
      </Text>
    </Box>
  );
}

export function StatusBar({
  busy,
  sandboxId,
  trackerState,
}: {
  busy: boolean;
  sandboxId?: string;
  trackerState?: string;
}): React.ReactNode {
  const currentIndex = trackerState
    ? TIMELINE_STEPS.findIndex((step) => trackerState.toLowerCase().includes(step.split(' ')[0]))
    : -1;
  return (
    <Box marginTop={1} justifyContent="space-between">
      <Box flexShrink={0}>
        {busy ? (
          <Text color="cyan">
            <Spinner type="dots" /> agent is working…
          </Text>
        ) : (
          <Text color={DIM}>idle</Text>
        )}
        {sandboxId ? <Text color={DIM}>  · sandbox {sandboxId.slice(0, 8)}</Text> : null}
      </Box>
      <Box flexShrink={1}>
        {TIMELINE_STEPS.map((step, index) => (
          <Text key={step} color={index <= currentIndex ? 'green' : DIM}>
            {index > 0 ? ' → ' : ''}
            {step}
          </Text>
        ))}
      </Box>
    </Box>
  );
}
