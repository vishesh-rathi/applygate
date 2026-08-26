# ApplyGate

**The agent that applies for you — only when you say send.**

ApplyGate is a **TrueForge-first** agentic workflow. You paste a live job URL; the agent fetches the real posting, parses it together with your resume inside a **Daytona sandbox**, delegates fit to **exactly one fit subagent** with a strict JSON verdict, builds a one-page apply packet, protects you from duplicate applications through a **purpose-built SQLite agent tool**, and finally sends the application through a **connected Gmail account — but only after your explicit approval, and only to a preconfigured demo address.**

```
live job URL → fetch (free: Exa MCP / sandbox fallback)
            → sandbox extraction (HTML + resume PDF) + deterministic jd_hash
            → fit subagent (strict JSON verdict)
            → good fit: continue automatically · bad fit: human decides
            → apply packet PDF (sandbox)
            → SQLite tracker: duplicate check + state machine
            → ✋ human send approval (ALWAYS)
            → Gmail send (dummy account → DEMO_TO_ADDRESS only)
            → Gmail read-back verification
            → tracker state = applied
```

## TrueForge-first capability mapping

Everything below is provided by TrueForge natively; ApplyGate adds only the tracker tool, the agent instructions, and the terminal driver.

| ApplyGate capability | TrueForge primitive |
| --- | --- |
| Fetch the live posting | **Exa MCP** from the shipped connector catalog (keyless/free), sandbox-fetch fallback |
| Agent-written parsing + packet PDF | **Daytona sandbox** (sandbox-as-tool; files persist per session) |
| Fit evaluation | **Dynamic subagent** via built-in `create_sub_agent` (strict JSON-only verdict) |
| Bad-fit continue/stop | Built-in **`ask_user_question`** human checkpoint |
| Duplicate protection + tracking | **Purpose-built local MCP tool** (`applygate-tracker`) |
| Send gate | Native **tool approval** (`require_approval_for_tools` on Gmail send tools) |
| Gmail send + read-back | **Gmail MCP connector** registered via TrueForge's connector mechanism |
| `applied` only after verification | Tracker tool refuses `mark_applied` unless read-back id matches |
| Provider-portable LLM | TrueForge **custom OpenAI-compatible provider** configured from `.env` |
| Sessions / persistence / streaming | TrueForge sessions + turns (survive reconnects) |

## Repository layout

```
applygate/
├── agent/
│   ├── applygate.agent.base.json    # agent manifest (model, connectors, approval gates, config)
│   └── applygate.instructions.md    # the agent playbook (workflow + absolute rules)
├── tracker/
│   ├── db.ts                        # SQLite state layer: UNIQUE(jd_hash) + strict state machine
│   ├── server.ts                    # purpose-built MCP server (streamable HTTP, no SQL surface)
│   └── smoke.ts                     # end-to-end lifecycle test through a real MCP client
├── driver/
│   ├── cli.tsx                      # terminal entry point (Ink)
│   ├── app.tsx                      # TUI state machine: feed, gates, composer
│   ├── ui.tsx                       # presentational components (cards, gates, status bar)
│   ├── humanize.ts                  # turns raw tool calls into friendly narration (no raw JSON)
│   ├── session.ts                   # TrueForge SDK orchestration: streaming, pauses, resumes
│   ├── bootstrap.ts                 # idempotent setup: provider, sandbox, connectors, agent
│   ├── env.ts                       # .env validation (fail fast)
│   └── ui-preview.tsx               # renders every UI element for design checks
├── docker-compose.yml               # workspace-mcp (Gmail) for the demo account
├── fixture/
│   └── Sneha Ahmed.pdf              # demo resume (fictional candidate)
├── design/                          # product + stack requirement docs (local only, gitignored)
│   └── IDEA.md / STACK.md / JOBS.md #   incl. implementation amendments
└── .env.example
```

## Quickstart

**Prereqs:** Node ≥ 22.14, Docker, a TrueForge server, Daytona API key, a **dummy** Google account + Google Cloud OAuth client, and an OpenAI-compatible inference endpoint.

```bash
# 0. install dependencies
npm install

# 1. configure
cp .env.example .env      # fill in OPENAI_BASE_URL / OPENAI_API_KEY / MAIN_AGENT_MODEL /
                          # DAYTONA_API_KEY / DEMO_TO_ADDRESS

# 2. start TrueForge (separate terminal) — http://localhost:8790
npx @truefoundry/trueforge@latest

# 3. start the application tracker tool (separate terminal)
npm run tracker

# 4. start the Gmail capability and authorize the DUMMY account once in the browser
docker compose up -d      # then open http://localhost:8000 and sign in with the dummy account

# 5. register everything with TrueForge (idempotent)
npm run bootstrap

# 6. run ApplyGate
npm run driver            # paste a live job URL and watch it work
```

The same agent is also available directly in the TrueForge chat UI (`http://localhost:8790`) — the terminal driver is a thin SDK client, not a parallel orchestration layer.

## Demo walkthrough (~3 minutes)

1. Paste a **messy live URL** → the agent fetches it, writes parser code in the sandbox, and retries until extraction is clean.
2. Resume + JD go to the **single fit subagent** → a strict verdict card appears.
3. A **bad fit** → ApplyGate pauses and asks *continue anyway or stop?*
4. Continue → packet builds → tracker checks `jd_hash` and records the application.
5. Paste the **same job again** → the tracker tool blocks the duplicate.
6. A **good-fit** URL → no extra fit approval; it proceeds straight to the packet.
7. The agent reaches the **send gate** → a red approval panel shows exactly what will be sent (and to which demo address). Nothing is sent without `y`.
8. Approve → send via the connected dummy Gmail account.
9. The agent **reads the sent message back** through Gmail.
10. Only then does the tracker flip the row to `applied`.

## Safety rules (enforced, not suggested)

- **No real inboxes, ever.** Sends go only to `DEMO_TO_ADDRESS` from `.env`. Real hiring addresses are extracted, displayed at the gate, and stored in the tracker — never mailed.
- **No personal mailbox.** Gmail runs through a dedicated dummy Google account.
- **No auto-send.** Good fit never skips the separate send approval.
- **No duplicate applications.** `UNIQUE(jd_hash)` is enforced server-side in the tracker.
- **`applied` is verified.** The tracker refuses to mark `applied` unless the Gmail read-back message id matches the sent message id.
- **No secrets in the repo.** `.env` is gitignored; connectors hold their own credentials.

## Tests

```bash
npm run tracker:smoke   # full lifecycle over real MCP: duplicate, state machine, read-back verification
npm run ui:preview      # renders every TUI element (cards, gates, status bar)
npm run typecheck       # strict TypeScript across tracker + driver
```

## Built for

Agent Harness Hackathon — TrueForge track, with Qodo reviewing every PR from the first commit.
