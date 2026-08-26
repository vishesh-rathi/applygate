/**
 * ApplyGate app — wires the TrueForge session to the terminal UI.
 * Every agent action flows through the humanizer; gates are interactive.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Static, Text, useApp, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { ApplyGateSession, type ApprovalGate, type QuestionGate } from './session.js';
import type { ApplyGateEnv } from './env.js';
import { previewText } from './humanize.js';
import {
  ApprovalGateView,
  extractEmailPreview,
  FeedItemView,
  Header,
  QuestionGateView,
  StatusBar,
  type FeedItem,
} from './ui.js';

type Phase = 'input' | 'running' | 'approval' | 'question';
type GateState = { kind: 'approval'; gate: ApprovalGate } | { kind: 'question'; gate: QuestionGate } | null;

let counter = 1;
const uid = (): string => `item-${counter++}`;

export function App({ env, resumePath }: { env: ApplyGateEnv; resumePath?: string }): React.ReactNode {
  const { exit } = useApp();
  const [staticItems, setStaticItems] = useState<FeedItem[]>([]);
  const [liveAssistant, setLiveAssistant] = useState<string>('');
  const [liveTools, setLiveTools] = useState<FeedItem[]>([]);
  const [liveSubagents, setLiveSubagents] = useState<Record<string, { title: string; preview: string }>>({});
  const [phase, setPhase] = useState<Phase>('input');
  const [inputValue, setInputValue] = useState('');
  const [gate, setGate] = useState<GateState>(null);
  const [selected, setSelected] = useState(0);
  const [freeText, setFreeText] = useState('');
  const [busyResume, setBusyResume] = useState(false);
  const [sandboxId, setSandboxId] = useState<string | undefined>();
  const [trackerState, setTrackerState] = useState<string | undefined>();
  const [authNotice, setAuthNotice] = useState<string | undefined>();
  const [hasSession, setHasSession] = useState(false);

  const buffersRef = useRef<Record<string, string>>({});
  const sessionRef = useRef<ApplyGateSession | null>(null);

  const commit = (item: FeedItem) => setStaticItems((prev) => [...prev, item]);

  const flushMainAssistant = () => {
    const text = buffersRef.current['main'];
    delete buffersRef.current['main'];
    setLiveAssistant('');
    if (text && text.trim()) commit({ kind: 'assistant', id: uid(), text });
  };

  const session = useMemo(() => {
    const instance = new ApplyGateSession(env, {
      onAssistantDelta: (threadId, content) => {
        buffersRef.current[threadId] = (buffersRef.current[threadId] ?? '') + content;
        if (threadId === 'main') {
          setLiveAssistant(buffersRef.current['main'] ?? '');
        } else {
          setLiveSubagents((prev) => {
            const current = prev[threadId];
            if (!current) return prev;
            return { ...prev, [threadId]: { ...current, preview: previewText(buffersRef.current[threadId] ?? '', 140) } };
          });
        }
      },
      onToolStart: (_threadId, info) => {
        setLiveTools((prev) => [
          ...prev,
          { kind: 'tool', id: info.toolCallId, narration: info.narration, status: 'running' },
        ]);
      },
      onToolEnd: (_threadId, toolCallId, ok, summary) => {
        setLiveTools((prev) => {
          const card = prev.find((item) => item.id === toolCallId && item.kind === 'tool');
          const rest = prev.filter((item) => item.id !== toolCallId);
          if (card && card.kind === 'tool') {
            commit({ ...card, status: ok ? 'ok' : 'fail', summary });
            if (summary?.startsWith('Tracker status:')) setTrackerState(summary.replace('Tracker status:', '').trim());
          }
          return rest;
        });
      },
      onSubagentStart: (threadId, title) => {
        buffersRef.current[threadId] = '';
        setLiveSubagents((prev) => ({ ...prev, [threadId]: { title, preview: '' } }));
      },
      onSubagentDone: (threadId, ok, outputText) => {
        setLiveSubagents((prev) => {
          const current = prev[threadId];
          const rest = { ...prev };
          delete rest[threadId];
          if (current) {
            commit({
              kind: 'subagent',
              id: uid(),
              title: current.title,
              status: ok ? 'done' : 'error',
              preview: outputText ? previewText(outputText, 140) : undefined,
            });
          }
          return rest;
        });
      },
      onVerdict: (verdict) => commit({ kind: 'verdict', id: uid(), verdict }),
      onSandbox: (id) => {
        setSandboxId(id);
        commit({ kind: 'note', id: uid(), icon: '🧪', text: 'Secure sandbox ready — code runs isolated there.', tone: 'info' });
      },
      onMcpAuth: (servers) => {
        const lines = servers.map((s) => `${s.name}: ${s.authUrl}`).join(' · ');
        setAuthNotice(`🔑 A connector needs authorization — open: ${lines}, then continue.`);
      },
      onApprovalNeeded: (approvalGate) => {
        flushMainAssistant();
        setGate({ kind: 'approval', gate: approvalGate });
        setPhase('approval');
      },
      onQuestionNeeded: (questionGate) => {
        flushMainAssistant();
        setSelected(0);
        setFreeText('');
        setGate({ kind: 'question', gate: questionGate });
        setPhase('question');
      },
      onTurnDone: (status, message) => {
        flushMainAssistant();
        if (status === 'error') {
          commit({ kind: 'note', id: uid(), icon: '✗', text: message ?? 'The run failed.', tone: 'error' });
        } else if (status === 'cancelled') {
          commit({ kind: 'note', id: uid(), icon: '⏹', text: 'Run cancelled.', tone: 'warn' });
        }
        setGate(null);
        setPhase('input');
      },
      onStatus: (text) => commit({ kind: 'note', id: uid(), icon: 'ℹ', text, tone: 'info' }),
    });
    sessionRef.current = instance;
    return instance;
  }, [env]);

  const runGuarded = async (fn: () => Promise<void>): Promise<void> => {
    setPhase('running');
    try {
      await fn();
      // phase returns via onTurnDone
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const friendly = /ECONNREFUSED|fetch failed/i.test(message)
        ? 'Cannot reach the TrueForge server. Start it with: npx @truefoundry/trueforge'
        : message;
      commit({ kind: 'note', id: uid(), icon: '✗', text: friendly, tone: 'error' });
      setPhase('input');
    }
  };

  const submitInput = async (value: string): Promise<void> => {
    const text = value.trim();
    setInputValue('');
    if (!text) return;
    if (text === 'quit' || text === 'q' || text === 'exit') {
      exit();
      return;
    }
    setAuthNotice(undefined);
    if (!session.hasSession) {
      commit({ kind: 'note', id: uid(), icon: '🚀', text: `Starting a new application run for ${text}`, tone: 'info' });
      await runGuarded(async () => {
        await session.start(text, resumePath);
        setHasSession(true);
      });
    } else {
      await runGuarded(async () => {
        await session.sendFollowUp(text);
      });
    }
  };

  const answerApproval = async (allow: boolean): Promise<void> => {
    if (gate?.kind !== 'approval') return;
    const approvalGate = gate.gate;
    setBusyResume(true);
    commit({
      kind: 'note',
      id: uid(),
      icon: allow ? '✅' : '⛔',
      text: allow ? 'Approved — the agent will send the email now.' : 'Denied — nothing will be sent.',
      tone: allow ? 'success' : 'warn',
    });
    setGate(null);
    setBusyResume(false);
    await runGuarded(async () => {
      await session.approve(approvalGate, allow, allow ? undefined : 'Denied by the human at the send gate');
    });
  };

  const answerWith = async (answer: string): Promise<void> => {
    if (gate?.kind !== 'question') return;
    const questionGate = gate.gate;
    commit({ kind: 'note', id: uid(), icon: '💬', text: `Your answer: ${answer}`, tone: 'info' });
    setGate(null);
    setFreeText('');
    await runGuarded(async () => {
      await session.answerQuestion(questionGate, answer);
    });
  };

  // ── keyboard ─────────────────────────────────────────────────────────────

  useInput((inputChar, key) => {
    if (phase === 'approval') {
      if (inputChar === 'y' || inputChar === 'Y') void answerApproval(true);
      if (inputChar === 'n' || inputChar === 'N') void answerApproval(false);
      return;
    }
    if (phase === 'question' && gate?.kind === 'question') {
      const optionCount = gate.gate.options.length;
      if (key.upArrow && optionCount > 0) setSelected((s) => (s - 1 + optionCount) % optionCount);
      if (key.downArrow && optionCount > 0) setSelected((s) => (s + 1) % optionCount);
      if (key.return) {
        if (freeText.trim()) void answerWith(freeText.trim());
        else if (optionCount > 0) void answerWith(gate.gate.options[selected]);
      }
    }
  });

  // ── render ───────────────────────────────────────────────────────────────

  const emailPreview = gate?.kind === 'approval' ? extractEmailPreview(gate.gate.argsJson) : undefined;

  return (
    <Box flexDirection="column">
      <Header model={env.mainAgentModel} baseUrl={env.trueforgeBaseUrl} />

      <Static items={staticItems}>
        {(item) => <FeedItemView key={item.id} item={item} />}
      </Static>

      {liveTools.map((item) => (
        <FeedItemView key={item.id} item={item} />
      ))}

      {Object.entries(liveSubagents).map(([threadId, sub]) => (
        <FeedItemView
          key={threadId}
          item={{ kind: 'subagent', id: threadId, title: sub.title, status: 'running', preview: sub.preview }}
        />
      ))}

      {liveAssistant ? (
        <Box marginTop={1} flexDirection="column">
          <Text color="cyan" bold>
            ❯ ApplyGate
          </Text>
          <Box paddingLeft={2}>
            <Text wrap="wrap">{liveAssistant}</Text>
          </Box>
        </Box>
      ) : null}

      {authNotice ? (
        <Box marginTop={1}>
          <Text color="yellow" wrap="wrap">
            {authNotice}
          </Text>
        </Box>
      ) : null}

      {gate?.kind === 'approval' ? (
        <ApprovalGateView
          narration={gate.gate.narration}
          email={emailPreview}
          demoToAddress={env.demoToAddress}
          busy={busyResume}
        />
      ) : null}

      {gate?.kind === 'question' ? (
        <Box flexDirection="column">
          <QuestionGateView question={gate.gate.question} options={gate.gate.options} selected={selected} />
          <Box paddingLeft={2}>
            <Text color="gray">› </Text>
            <TextInput value={freeText} onChange={setFreeText} placeholder="type an answer (or pick above)" />
          </Box>
        </Box>
      ) : null}

      {phase === 'input' ? (
        <Box marginTop={1}>
          <Text color="green" bold>
            ❯{' '}
          </Text>
          <TextInput
            value={inputValue}
            onChange={setInputValue}
            onSubmit={(value) => void submitInput(value)}
            placeholder={hasSession ? 'paste another job URL, chat with the agent, or type quit' : 'paste a live job URL to start (e.g. from design/JOBS.md)'}
          />
        </Box>
      ) : null}

      <StatusBar busy={phase === 'running' || busyResume} sandboxId={sandboxId} trackerState={trackerState} />
    </Box>
  );
}
