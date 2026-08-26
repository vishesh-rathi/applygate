/**
 * UI preview — renders every ApplyGate UI element once, without input.
 * Useful for design checks and screenshots:  npm run ui:preview
 */

import React from 'react';
import { Box, Static, Text, render } from 'ink';
import {
  ApprovalGateView,
  FeedItemView,
  Header,
  QuestionGateView,
  StatusBar,
  extractEmailPreview,
  type FeedItem,
} from './ui.js';
import type { FitVerdict } from './humanize.js';

const verdict: FitVerdict = {
  fit: 'bad',
  justification:
    'The role centres on conference operations, budgeting and vendor management. The resume shows strong coordination and communication evidence, but no budget ownership or AV/production experience.',
  skills_in_resume: ['event coordination', 'stakeholder communication', 'team leadership'],
  skills_reqd_by_jd: ['conference operations', 'budget management', 'vendor management', 'AV production'],
  skills_matched: ['event coordination', 'stakeholder communication'],
  skills_missing: ['budget management', 'vendor management', 'AV production'],
};

const items: FeedItem[] = [
  { kind: 'note', id: 'n1', icon: '🚀', text: 'Starting a new application run for https://www.jobs.ac.uk/job/DSQ449/conference-and-events-manager', tone: 'info' },
  { kind: 'tool', id: 't1', narration: { icon: '🔍', label: 'Searching the web for the job posting', detail: 'Conference and Events Manager, St Edmund Hall' }, status: 'ok' },
  { kind: 'tool', id: 't2', narration: { icon: '📖', label: 'Reading the live job page', detail: 'jobs.ac.uk/job/DSQ449' }, status: 'ok' },
  { kind: 'note', id: 'n2', icon: '🧪', text: 'Secure sandbox ready — code runs isolated there.', tone: 'info' },
  { kind: 'tool', id: 't3', narration: { icon: '💻', label: 'Running code in the secure sandbox', detail: 'extract_jd.py' }, status: 'ok', summary: undefined },
  { kind: 'tool', id: 't4', narration: { icon: '🧠', label: 'Fit evaluator is comparing your resume with the job', detail: 'subagent' }, status: 'ok' },
  { kind: 'subagent', id: 's1', title: 'fit-evaluator', status: 'done', preview: 'Comparing 9 required skills against the resume…' },
  { kind: 'verdict', id: 'v1', verdict },
  { kind: 'tool', id: 't5', narration: { icon: '🗂️', label: 'Checking you haven’t already applied to this job' }, status: 'ok', summary: 'Not applied yet — good to proceed.' },
  { kind: 'tool', id: 't6', narration: { icon: '📇', label: 'Saving this job to your application tracker', detail: 'Conference and Events Manager' }, status: 'ok', summary: 'Tracker status: evaluated' },
  { kind: 'tool', id: 't7', narration: { icon: '💻', label: 'Running code in the secure sandbox', detail: 'build_packet.py' }, status: 'ok' },
  { kind: 'tool', id: 't8', narration: { icon: '📦', label: 'Logging your application packet' }, status: 'ok', summary: 'Tracker status: packet built' },
  { kind: 'assistant', id: 'a1', text: 'Your packet is ready. The posting asks you to apply to recruitment@seh.ox.ac.uk — but this demo only ever sends to your safe demo address. Approve the send below when you are ready.' },
];

const emailArgs = JSON.stringify({
  to: 'applygate.demo@gmail.com',
  subject: 'Application: Conference and Events Manager — Sneha Ahmed',
  body: 'Dear Hiring Committee, please find attached my application for the Conference and Events Manager position at St Edmund Hall. My experience coordinating events and leading student teams…',
});

function Preview(): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Header model="demo-model" baseUrl="http://localhost:8790" />
      <Static items={items}>
        {(item) => <FeedItemView key={item.id} item={item} />}
      </Static>
      <QuestionGateView
        question="This is not a strong match. Continue with the application anyway, or stop here?"
        options={['Continue anyway', 'Stop here']}
        selected={0}
      />
      <ApprovalGateView
        narration={{ icon: '📧', label: 'Sending your application email', detail: 'applygate.demo@gmail.com' }}
        email={extractEmailPreview(emailArgs)}
        demoToAddress="applygate.demo@gmail.com"
        busy={false}
      />
      <Box marginTop={1}>
        <Text color="gray">› https://www.jobs.ac.uk/job/DSQ449/conference-and-events-manager</Text>
      </Box>
      <StatusBar busy={false} sandboxId="sbx-4f2a9c1e" trackerState="send approved" />
    </Box>
  );
}

const { unmount, waitUntilExit } = render(<Preview />);
void waitUntilExit();
setTimeout(() => {
  unmount();
  process.exit(0);
}, 300);
