/**
 * ApplyGate application tracker — SQLite state layer.
 *
 * This is the enforcement layer for duplicate protection and the application
 * state machine. It exposes only the operations ApplyGate needs and never
 * accepts raw SQL, so the agent cannot bypass the rules through ordinary
 * SQL text.
 *
 * Rules enforced here:
 *  - `jd_hash` is UNIQUE. A second application for the same posting is
 *    refused at insert time.
 *  - State moves strictly forward, one step at a time:
 *    evaluated -> packet_built -> send_approved -> sent -> applied
 *  - `applied` is only reachable when the Gmail read-back verification
 *    message id matches the message id recorded at send time.
 */

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export const STATES = ['evaluated', 'packet_built', 'send_approved', 'sent', 'applied'] as const;
export type ApplicationState = (typeof STATES)[number];

export interface EvaluationInput {
  jd_hash: string;
  job_url: string;
  title: string;
  employer: string;
  real_apply_email?: string | undefined;
  fit: 'good' | 'bad';
  justification: string;
  skills_matched: string[];
  skills_missing: string[];
}

export interface ApplicationView {
  jd_hash: string;
  job_url: string;
  title: string;
  employer: string;
  real_apply_email: string | null;
  fit: 'good' | 'bad' | null;
  justification: string | null;
  skills_matched: string[];
  skills_missing: string[];
  state: ApplicationState;
  packet_summary: string | null;
  demo_recipient: string | null;
  gmail_message_id: string | null;
  verified_message_id: string | null;
  created_at: string;
  updated_at: string;
  history: Array<{ from_state: string | null; to_state: string; note: string | null; at: string }>;
}

export class DuplicateApplicationError extends Error {
  constructor(jdHash: string, existingState: string) {
    super(
      `DUPLICATE: an application for jd_hash ${jdHash} already exists (state: ${existingState}). ` +
        'Duplicate protection refuses a second application to the same posting.',
    );
    this.name = 'DuplicateApplicationError';
  }
}

export class ApplicationNotFoundError extends Error {
  constructor(jdHash: string) {
    super(`No application found for jd_hash ${jdHash}.`);
    this.name = 'ApplicationNotFoundError';
  }
}

export class StateTransitionError extends Error {
  constructor(jdHash: string, from: string, to: string, expected: string) {
    super(
      `Illegal state transition for ${jdHash}: ${from} -> ${to}. ` +
        `The next allowed state is ${expected}.`,
    );
    this.name = 'StateTransitionError';
  }
}

export class VerificationError extends Error {
  constructor(jdHash: string) {
    super(
      `Read-back verification failed for ${jdHash}: the verified Gmail message id does not match ` +
        'the message id recorded at send time. The application cannot be marked as applied.',
    );
    this.name = 'VerificationError';
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jd_hash TEXT NOT NULL UNIQUE,
  job_url TEXT NOT NULL,
  title TEXT NOT NULL,
  employer TEXT NOT NULL,
  real_apply_email TEXT,
  fit TEXT CHECK (fit IN ('good', 'bad')),
  justification TEXT,
  skills_matched TEXT NOT NULL DEFAULT '[]',
  skills_missing TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'evaluated'
    CHECK (state IN ('evaluated', 'packet_built', 'send_approved', 'sent', 'applied')),
  packet_summary TEXT,
  demo_recipient TEXT,
  gmail_message_id TEXT,
  verified_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS state_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jd_hash TEXT NOT NULL REFERENCES applications(jd_hash),
  from_state TEXT,
  to_state TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_state_log_hash ON state_log(jd_hash);
`;

interface ApplicationRow {
  jd_hash: string;
  job_url: string;
  title: string;
  employer: string;
  real_apply_email: string | null;
  fit: string | null;
  justification: string | null;
  skills_matched: string;
  skills_missing: string;
  state: string;
  packet_summary: string | null;
  demo_recipient: string | null;
  gmail_message_id: string | null;
  verified_message_id: string | null;
  created_at: string;
  updated_at: string;
}

export class TrackerDb {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /** Returns the existing application for this jd_hash, if any. */
  checkDuplicate(jdHash: string): ApplicationView | null {
    const row = this.findRow(jdHash);
    return row ? this.toView(row) : null;
  }

  /** Creates the application record in `evaluated` state. Refuses duplicates. */
  recordEvaluation(input: EvaluationInput): ApplicationView {
    const existing = this.findRow(input.jd_hash);
    if (existing) {
      throw new DuplicateApplicationError(input.jd_hash, existing.state);
    }
    const insert = this.db.prepare(`
      INSERT INTO applications
        (jd_hash, job_url, title, employer, real_apply_email, fit, justification, skills_matched, skills_missing, state)
      VALUES
        (@jd_hash, @job_url, @title, @employer, @real_apply_email, @fit, @justification, @skills_matched, @skills_missing, 'evaluated')
    `);
    const tx = this.db.transaction(() => {
      insert.run({
        jd_hash: input.jd_hash,
        job_url: input.job_url,
        title: input.title,
        employer: input.employer,
        real_apply_email: input.real_apply_email ?? null,
        fit: input.fit,
        justification: input.justification,
        skills_matched: JSON.stringify(input.skills_matched),
        skills_missing: JSON.stringify(input.skills_missing),
      });
      this.logState(input.jd_hash, null, 'evaluated', 'fit verdict recorded');
    });
    tx();
    return this.toView(this.mustFind(input.jd_hash));
  }

  recordPacket(jdHash: string, packetSummary: string): ApplicationView {
    return this.transition(jdHash, 'packet_built', { packet_summary: packetSummary }, 'apply packet built in sandbox');
  }

  recordSendApproval(jdHash: string, demoRecipient: string): ApplicationView {
    return this.transition(
      jdHash,
      'send_approved',
      { demo_recipient: demoRecipient },
      `human approved send to demo address ${demoRecipient}`,
    );
  }

  recordSent(jdHash: string, gmailMessageId: string): ApplicationView {
    return this.transition(
      jdHash,
      'sent',
      { gmail_message_id: gmailMessageId },
      `sent via Gmail (message ${gmailMessageId})`,
    );
  }

  /**
   * Final step. Only succeeds when the message id verified through the Gmail
   * read-back matches the message id recorded at send time.
   */
  markApplied(jdHash: string, verifiedGmailMessageId: string): ApplicationView {
    const row = this.mustFind(jdHash);
    if (row.gmail_message_id !== verifiedGmailMessageId) {
      throw new VerificationError(jdHash);
    }
    return this.transition(
      jdHash,
      'applied',
      { verified_message_id: verifiedGmailMessageId },
      'sent message verified via Gmail read-back',
    );
  }

  getApplication(jdHash: string): ApplicationView {
    return this.toView(this.mustFind(jdHash));
  }

  listApplications(): ApplicationView[] {
    const rows = this.db
      .prepare('SELECT * FROM applications ORDER BY created_at DESC')
      .all() as ApplicationRow[];
    return rows.map((r) => this.toView(r));
  }

  // ── internals ────────────────────────────────────────────────────────────

  private transition(
    jdHash: string,
    to: ApplicationState,
    fields: Record<string, string | null>,
    note: string,
  ): ApplicationView {
    const row = this.mustFind(jdHash);
    const fromIndex = STATES.indexOf(row.state as ApplicationState);
    const toIndex = STATES.indexOf(to);
    if (toIndex !== fromIndex + 1) {
      throw new StateTransitionError(jdHash, row.state, to, STATES[fromIndex + 1] ?? '(terminal)');
    }
    const setClauses = Object.keys(fields)
      .map((k) => `${k} = @${k}`)
      .join(', ');
    const update = this.db.prepare(`
      UPDATE applications
      SET state = @to, ${setClauses}, updated_at = datetime('now')
      WHERE jd_hash = @jd_hash
    `);
    const tx = this.db.transaction(() => {
      update.run({ to, jd_hash: jdHash, ...fields });
      this.logState(jdHash, row.state, to, note);
    });
    tx();
    return this.toView(this.mustFind(jdHash));
  }

  private logState(jdHash: string, from: string | null, to: string, note: string): void {
    this.db
      .prepare('INSERT INTO state_log (jd_hash, from_state, to_state, note) VALUES (?, ?, ?, ?)')
      .run(jdHash, from, to, note);
  }

  private findRow(jdHash: string): ApplicationRow | null {
    const row = this.db.prepare('SELECT * FROM applications WHERE jd_hash = ?').get(jdHash) as
      | ApplicationRow
      | undefined;
    return row ?? null;
  }

  private mustFind(jdHash: string): ApplicationRow {
    const row = this.findRow(jdHash);
    if (!row) throw new ApplicationNotFoundError(jdHash);
    return row;
  }

  private toView(row: ApplicationRow): ApplicationView {
    const history = this.db
      .prepare('SELECT from_state, to_state, note, at FROM state_log WHERE jd_hash = ? ORDER BY id ASC')
      .all(row.jd_hash) as ApplicationView['history'];
    return {
      jd_hash: row.jd_hash,
      job_url: row.job_url,
      title: row.title,
      employer: row.employer,
      real_apply_email: row.real_apply_email,
      fit: row.fit as ApplicationView['fit'],
      justification: row.justification,
      skills_matched: JSON.parse(row.skills_matched) as string[],
      skills_missing: JSON.parse(row.skills_missing) as string[],
      state: row.state as ApplicationState,
      packet_summary: row.packet_summary,
      demo_recipient: row.demo_recipient,
      gmail_message_id: row.gmail_message_id,
      verified_message_id: row.verified_message_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      history,
    };
  }
}
