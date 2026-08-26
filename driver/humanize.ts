/**
 * Humanizer — turns raw tool calls and results into friendly, plain-language
 * narration. The UI never shows raw JSON or technical payloads: every agent
 * action gets an icon, a one-line description, and at most one short detail.
 */

export interface ToolNarration {
  icon: string;
  label: string;
  detail?: string;
}

export interface FitVerdict {
  fit: 'good' | 'bad';
  justification: string;
  skills_in_resume?: string[];
  skills_reqd_by_jd?: string[];
  skills_matched: string[];
  skills_missing: string[];
}

const FRIENDLY_ARG_KEYS = [
  'query',
  'url',
  'urls',
  'path',
  'file_path',
  'filename',
  'title',
  'subject',
  'question',
  'name',
  'job_url',
  'command',
];

function parseArgs(argsJson: string | undefined): Record<string, unknown> | null {
  if (!argsJson) return null;
  try {
    const parsed: unknown = JSON.parse(argsJson);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function shorten(value: string, max = 92): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

function friendlyArg(args: Record<string, unknown> | null): string | undefined {
  if (!args) return undefined;
  for (const key of FRIENDLY_ARG_KEYS) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return shorten(value);
    if (Array.isArray(value) && typeof value[0] === 'string') return shorten(value[0] as string);
  }
  return undefined;
}

export function narrateToolCall(
  serverName: string | undefined,
  toolName: string,
  argsJson: string | undefined,
): ToolNarration {
  const args = parseArgs(argsJson);
  const detail = friendlyArg(args);
  const name = toolName.toLowerCase();
  const server = (serverName ?? '').toLowerCase();

  if (name === 'create_sub_agent') {
    const subName = typeof args?.name === 'string' ? args.name.toLowerCase() : '';
    const input = typeof args?.input === 'string' ? args.input.toLowerCase() : '';
    if (subName.includes('fit') || input.includes('fit')) {
      return { icon: '🧠', label: 'Fit evaluator is comparing your resume with the job', detail: 'subagent' };
    }
    return { icon: '🧠', label: `Working on: ${typeof args?.name === 'string' ? args.name : 'a subtask'}`, detail: 'subagent' };
  }

  if (server.includes('exa') || name.includes('exa')) {
    if (name.includes('search')) return { icon: '🔍', label: 'Searching the web for the job posting', detail };
    return { icon: '📖', label: 'Reading the live job page', detail };
  }

  if (name.startsWith('tracker_')) {
    switch (name) {
      case 'tracker_check_duplicate':
        return { icon: '🗂️', label: 'Checking you haven’t already applied to this job' };
      case 'tracker_record_evaluation': {
        const title = typeof args?.title === 'string' ? args.title : undefined;
        return { icon: '📇', label: 'Saving this job to your application tracker', detail: title && shorten(title) };
      }
      case 'tracker_record_packet':
        return { icon: '📦', label: 'Logging your application packet' };
      case 'tracker_record_send_approval':
        return { icon: '✅', label: 'Recording your approval to send' };
      case 'tracker_record_sent':
        return { icon: '📮', label: 'Recording the sent email' };
      case 'tracker_mark_applied':
        return { icon: '🎯', label: 'Marking this job as applied' };
      default:
        return { icon: '🗂️', label: 'Looking up your application tracker' };
    }
  }

  if (name.includes('send') && (name.includes('mail') || name.includes('email') || server.includes('gmail'))) {
    const to = typeof args?.to === 'string' ? args.to : undefined;
    return { icon: '📧', label: 'Sending your application email', detail: to };
  }
  if ((name.includes('search') || name.includes('list') || name.includes('read') || name.includes('get')) && server.includes('gmail')) {
    return { icon: '🔎', label: 'Verifying your email landed in the Sent folder' };
  }

  if (/(exec|run|command|shell|bash|code)/.test(name)) {
    return { icon: '💻', label: 'Running code in the secure sandbox', detail };
  }
  if (/(write|create|save)/.test(name) && /file/.test(name)) {
    return { icon: '✍️', label: 'Writing a file in the sandbox', detail };
  }
  if (/read/.test(name) && /file/.test(name)) {
    return { icon: '📄', label: 'Reading a file in the sandbox', detail };
  }
  if (name.includes('download')) {
    return { icon: '⬇️', label: 'Fetching a file', detail };
  }

  return { icon: '🛠️', label: toolName, detail };
}

/** Short friendly summary of a tool result. `undefined` = show nothing extra. */
export function narrateToolResult(toolName: string, resultText: string, isError: boolean): string | undefined {
  if (isError) {
    if (/DUPLICATE/i.test(resultText)) return 'Already in your tracker — duplicate blocked.';
    if (/verification failed/i.test(resultText)) return 'Read-back verification failed.';
    return undefined; // the card already shows ✗ failed
  }
  const name = toolName.toLowerCase();
  if (name.startsWith('tracker_')) {
    try {
      const parsed = JSON.parse(resultText) as { state?: string; duplicate?: boolean };
      if (parsed.duplicate === false) return 'Not applied yet — good to proceed.';
      if (parsed.duplicate === true) return 'Already applied — stopping here.';
      if (parsed.state === 'applied') return 'Tracker status: applied 🎉';
      if (parsed.state) return `Tracker status: ${parsed.state.replace(/_/g, ' ')}`;
    } catch {
      /* not JSON — ignore */
    }
    return undefined;
  }
  if (name.includes('send')) return 'Email sent.';
  return undefined;
}

/** Extracts the strict fit verdict JSON from free text, if present. */
export function tryParseVerdict(text: string): FitVerdict | null {
  const markers = ['"fit"', "'fit'", '“fit”'];
  let start = -1;
  for (const marker of markers) {
    const idx = text.indexOf(marker);
    if (idx === -1) continue;
    const brace = text.lastIndexOf('{', idx);
    if (brace !== -1 && idx - brace < 20) {
      start = brace;
      break;
    }
  }
  if (start === -1) return null;

  let depth = 0;
  let end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;

  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (parsed.fit !== 'good' && parsed.fit !== 'bad') return null;
    if (typeof parsed.justification !== 'string') return null;
    const listOf = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    return {
      fit: parsed.fit,
      justification: parsed.justification,
      skills_in_resume: listOf(parsed.skills_in_resume),
      skills_reqd_by_jd: listOf(parsed.skills_reqd_by_jd),
      skills_matched: listOf(parsed.skills_matched),
      skills_missing: listOf(parsed.skills_missing),
    };
  } catch {
    return null;
  }
}

/** First meaningful slice of long text, for compact panel previews. */
export function previewText(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}
