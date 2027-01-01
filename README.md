# AgentGuard

**Let AI agents work on real company systems, with a person in charge.**

**Undo is the point.** When an AI agent gets something wrong on a real company system, a manager puts it back with one click. To make that possible, AgentGuard sits between AI agents and the company's systems, and every action an agent wants to take goes through it first:

1. It is **checked** against the company's rules by plain code. AI never decides whether an action is allowed.
2. If it is risky, it **waits for a person** to approve it.
3. It is **recorded**: which agent, working for whom, which rule decided, who approved it.
4. If it was a mistake, a manager can **undo** it with one click.

Several actions that belong together can arrive as [one plan](#plans-several-actions-one-approval): one approval, and if a step fails, AgentGuard puts the earlier ones back by itself. An agent that starts behaving strangely is [paused automatically](#safety-stop).

> Built with MongoDB, Express, React and Node.js (TypeScript throughout). Automated tests cover concurrency, company boundaries, approvals, recovery and external API failures.

**Live demo:** [agentguard.sritaraksolutions.in](https://agentguard.sritaraksolutions.in) (free hosting: the first visit can take about a minute to wake up). Click any demo account to sign in.

![Approvals inbox: a manager sees the agent's request as one sentence, why it needs a person, and Approve / Reject](docs/screenshots/approvals.png)

---

## Why this exists

AI agents now take real actions: refunds, cancellations, account changes. In 2026 the hard part is not building an agent. It is trusting one:

- Agents sometimes take expensive actions nobody approved.
- "The AI did it" is not an audit trail.
- Teams can see that something went wrong, but cannot reverse it.

AgentGuard answers all three with one layer every agent must pass through.

## How this compares

Other tools solve part of the same problem. This is how I understand them (details change quickly, so check their own docs):

| Tool | What it gives you | What it leaves to you |
| --- | --- | --- |
| [LangGraph](https://langchain-ai.github.io/langgraph/) human-in-the-loop | `interrupt()` pauses a run until a person answers; saved checkpoints let you resume. | The approval screen, who may approve, the rules, and reversing anything the agent already did in your systems. |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/human_in_the_loop/) approvals | Mark a tool `needs_approval` (a rule can look at the arguments); the run pauses until it is approved or rejected. | The same: it lives inside the developer's code, and there is no business-user inbox or undo. |
| [AWS AgentCore Policy](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-getting-started.html) | Cedar rules checked by plain code on every tool call through an AgentCore Gateway, default deny. | Written by engineers in Cedar, inside AWS. It allows or denies; it does not ask a person, and it does not undo. |
| [Rubrik Agent Rewind](https://www.businesswire.com/news/home/20250812418116/en/Rubrik-Unveils-Agent-Rewind-For-When-AI-Agents-Go-Awry) | Snapshots before agent actions, so changes to applications and data can be rolled back. | It is about recovery. It is not where rules are written or where a manager approves a risky request first. |

**What AgentGuard adds:** rules that business people can read, approvals for business users (in the web app or Slack, with expiry and separation of duties), and one-click undo by a manager, all in one layer that any agent reaches through REST or MCP. It decides with plain code, never with AI.

## Guided portfolio demo

Open [/walkthrough](https://agentguard.sritaraksolutions.in/walkthrough) and sign in as a demo manager. Six numbered steps take a visitor through one booking:

1. **Start a sample booking:** a fresh ₹7,500 practice booking, just for this visitor.
2. **The AI agent asks to cancel it.**
3. **AgentGuard explains why it needs you:** the rule that paused it, in plain words. Approve.
4. **See the result:** cancelled, ₹7,500 refunded (practice money).
5. **Watch the recording:** "View recording" opens that exact journey in AgentReplay (when recording is configured).
6. **Undo it:** here, or from the action AgentReplay links back to.

- **Each attempt has its own booking,** inside the visitor's [own practice company](#every-visitor-gets-their-own-practice-company), so other visitors' rules and limits never get in the way. Practice creation is limited to ten attempts per IP per hour.
- **Repeated clicks are safe.** Each "Prepare" click sends an attempt id, so a retry returns the same booking. A booking can be asked about only once: the idempotency key is `guided-booking:<booking code>`. Approve and Undo were already atomic.
- **The journey lives in the address** (`/walkthrough?booking=…&action=…`). A refresh, or signing in again, comes back to the same step.

## Every visitor gets their own practice company

Pressing a demo account of Acme Travels opens a private copy of that company, with its own bookings, rules, daily limits, agents and a week of sample history. One visitor can cancel every booking or delete every rule, and the next visitor still sees a fresh demo.

- **A copy is an ordinary workspace,** so the same checks that keep companies apart keep visitors apart.
- **The browser keeps a random visitor id** (only its hash is stored). Signing in as the manager and then as the admin leads to the same company. **Start over** on *Try an agent* puts it back to the beginning.
- **Copies are deleted 48 hours after the last sign-in.** At most 300 exist at once; past that, visitors share the main company instead of being turned away.
- **Links still work.** A link to a guided-demo action (from an AgentReplay recording) opens the company that action belongs to. Other actions in a copy stay private.
- **What stays shared:** Sunrise Home Care (ShiftPilot sends its plans there), and the main Acme company, which opens by signing in with an email and password. Slack approvals are set per company, so a channel connected to the main company is not used by the copies.

## Guided demo recording in AgentReplay

When `AGENTREPLAY_API_KEY` is set, the journey is recorded once a person decides (approve, reject, or refused by a rule). The recording is one run, named after the booking. It has four steps: the agent's request, AgentGuard's rule check, the manager's decision and the result. Every step carries `externalRef { system: "agentguard", id: <action id>, url: <CLIENT_ORIGIN>/activity?action=<id> }`.

```mermaid
sequenceDiagram
    participant V as Visitor
    participant G as AgentGuard
    participant R as AgentReplay
    V->>G: Prepare (attemptId) / Request (booking code)
    G-->>V: pending_approval + why
    V->>G: Approve
    G-->>V: done (booking cancelled)
    G--)R: SDK: one run, 4 steps, each linked to the action (background)
    V->>G: recording status (polls)
    G->>R: GET /api/ingest/runs/:runId?ref=:actionId (SDK key, server-side)
    G-->>V: pending → available + link
    V->>R: View recording → Try the demo → that exact run
    R-->>V: "Open this action in AgentGuard"
    V->>G: /activity?action=… → Undo (managers only)
```

- **Accurate states.** `GET /api/demo/walkthrough/actions/:id/recording` answers `waiting` (nobody has decided yet), `pending`, `available` or `unavailable`, each with a plain sentence. It says `available` only when AgentReplay confirms that this run arrived **and links to this action**, so an unrelated recording is never offered. A run that has not arrived within 2 minutes is reported `unavailable`, and still becomes available if it arrives later.
- **Never in the way.** Recording starts after the decision, in the background. An AgentReplay outage never changes the approval, the booking or Undo, and tests cover this.
- **Once per action.** An atomic claim on the action (`replayRecording`) means double clicks, several tabs and several servers record it once. A decided journey that was never recorded (for example after a restart) is recorded on the next status check.
- **Company boundaries.** The status endpoint only finds the signed-in person's own company's actions. Guided requests only accept `DEMO-` practice bookings.
- **Credentials stay server-side.** The SDK key is used only by the server. The browser receives the viewing link and nothing else.
- **Who does what.** AgentReplay only shows the recording and lets people make simulated forks. Approvals and Undo happen only in AgentGuard, by signed-in managers and admins.

**Configuration (no secret values here):**

| Where | Setting | Value |
| --- | --- | --- |
| AgentGuard | `AGENTREPLAY_API_KEY` | an SDK key `ar_` + 48 hex characters (secret) |
| AgentGuard | `AGENTREPLAY_URL` | empty for the hosted AgentReplay, or its address |
| AgentGuard | `CLIENT_ORIGIN` | AgentGuard's public https address (used in the links back) |
| AgentReplay | `AGENTGUARD_DEMO_SDK_KEY` | **the same key** (secret). It creates the protected "AgentGuard guided demo" app in AgentReplay's demo workspace, so "Try the demo" opens the recording. |

Make a key with `node -e "console.log('ar_' + require('crypto').randomBytes(24).toString('hex'))"`. Set it in both hosts' secret settings, never in a file. Without it, the walkthrough says recording is not turned on and everything else works the same.

**Check the whole journey across both products in a browser (desktop and phone):**

```bash
npm --prefix ../agent_replay ci && npm --prefix ../agent_replay run build -w client
AGENTREPLAY_DIR=../agent_replay TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run check:linked-journey
```

Screenshots are saved in `checks/screenshots/linked-journey/`.

## Real GitHub sandbox integration

An optional private-workspace adapter labels a real GitHub issue through REST or MCP, always requires human approval, and can remove its label again after checking for newer changes. It is disabled on public demo servers and public demo workspaces. See [setup, tests and external concurrency limits](docs/github-sandbox.md). GitHub writes cannot be made atomic with AgentGuard's database; ambiguous writes require manual reconciliation.

## The 3-minute demo

Sign in as **Karan Shah (Manager)** and open **Try an agent**:

| Run this | What happens | What it shows |
| --- | --- | --- |
| Cancel a small booking (₹4,500) | Runs on its own | Rules let safe actions run without slowing anyone down |
| Cancel a big booking (₹7,500) | Waits in **Approvals** | A person decides risky actions |
| Split one big refund into many small ones | The ones that push today's total past ₹20,000 are **blocked** | Daily limits stop an agent from getting around a rule by splitting it up |
| Send a plan: three steps, one approval | Waits once in **Approvals**, then runs in order | A person reads the whole plan and decides once |
| Send a plan that goes wrong halfway | Step 3 fails, and steps 2 and 1 are **put back** by themselves | Work is never left half done |
| Give a 40% discount | **Blocked** | Some things are never allowed |
| Email a customer | Waits for approval | Actions that cannot be undone always need a person |
| Reach into another company's booking | Not found | Each company's data is completely separate |
| Use an action that is not registered | Blocked and logged | Agents can only use actions you registered |

Then approve the big cancellation, open **Activity**, press **Undo**, and check **Company data**: the booking is back. **Audit log** shows the whole story.

| Try an agent | Activity with Undo | Full history of one action |
| --- | --- | --- |
| ![Playground](docs/screenshots/try-an-agent.png) | ![Activity](docs/screenshots/activity.png) | ![History](docs/screenshots/action-history.png) |

## Works with AgentReplay

[AgentReplay](https://github.com/deepak-r-fullstack/agent_replay) is the sister project that records every step of an AI run so you can replay it. The two link both ways, and the link only ever **opens** things:

- **A direct link to one action.** `/activity?action=<id>` opens the Activity screen with that action's details already open. Closing the details takes `?action=` out of the address. A wrong or malformed id, or one that belongs to another company, shows "We could not find that action." and the normal list. Someone who is signed out is sent to sign in and lands on the same link afterwards.
- **The guided demo's recording:** see [Guided demo recording in AgentReplay](#guided-demo-recording-in-agentreplay).
- **Optional recording of playground runs.** Set `AGENTREPLAY_API_KEY` (an SDK key starting with `ar_`, from AgentReplay's *Apps and keys* screen) and each **Try an agent** request is recorded with [`@sritarak/agentreplay`](https://www.npmjs.com/package/@sritarak/agentreplay): one run named after the request, for the person the agent worked for; the AI planning call as an `llm` step; and each guarded action as a `tool` step whose output is its result or status (`done`, `pending_approval`, `denied`...). Every action step carries a link back here, `{ system: "agentguard", id: <action id>, url: <CLIENT_ORIGIN>/activity?action=<action id> }`, so a person replaying the run can jump to the action.
- **Off by default.** Without the key nothing is recorded, nothing is sent and the package is never started. `AGENTREPLAY_URL` is only for a self-hosted AgentReplay.
- **Never in the way.** Steps are queued and sent in the background with a short timeout. If AgentReplay is down, the playground answers exactly as before (a test covers this).
- **No undo from outside.** Neither AgentReplay nor any agent key can undo anything. Undo stays with signed-in managers and admins, and every undo is in the audit log with the person's name.

## Works with ShiftPilot

[ShiftPilot](https://github.com/deepak-r-fullstack/shiftpilot) is an AI scheduling assistant for home care coordinators. When a coordinator approves a schedule plan there, it arrives here as **one** action, `schedule.applyPlan`, in the **Sunrise Home Care (demo)** company:

- **Rules decide.** Plans that change up to 10 existing visits run at once; bigger ones wait for a manager. Dana Lopez (coordinator@sunrise.test) sends the plans, so she cannot approve her own: Sam Ortiz (manager@sunrise.test) can.
- **AgentGuard runs it by calling ShiftPilot back** (`POST /api/internal/plans/:id/run`, shared secret, 25-second timeout, no redirects, no automatic retries). ShiftPilot re-checks every scheduling rule and applies the whole plan in one transaction, or refuses with a reason that is shown here.
- **Undo** calls ShiftPilot to put every visit back, refused if any visit changed since. ShiftPilot's "Undo in AgentGuard" link opens that exact action (`/activity?action=<id>`).
- **Only Sunrise can use it**, and the action is hidden unless ShiftPilot is connected. Sunrise has no public admin account, so nobody can make agent keys for it. ShiftPilot itself only runs a plan its coordinator has sent.

| Setting | Value |
| --- | --- |
| `SHIFTPILOT_URL` | ShiftPilot's address |
| `SHIFTPILOT_INTERNAL_SECRET` | the same secret ShiftPilot has (secret) |
| `SHIFTPILOT_AGENT_KEY` | a fixed `agk_` key for the ShiftPilot agent, the same one ShiftPilot uses (secret). Without it the key is random and changes on every reseed. |

Make a key with `node -e "console.log('agk_' + require('crypto').randomBytes(24).toString('hex'))"`.

## Architecture

```mermaid
flowchart LR
    A[AI agent] -->|x-agent-key| G[Guard]
    G --> R[Action registry<br/>look up trusted facts]
    R --> P[Policy engine<br/>plain code, no AI]
    P -->|allow| E[Run action<br/>save before-snapshot]
    P -->|needs approval| Q[Approvals inbox]
    Q -->|manager approves| E
    P -->|deny| X[Refused with reason]
    E --> C[(Company system)]
    E --> L[(Audit log)]
    U[Undo button] -->|compensating action| C
```

```
agentguard/
  server/                      Express + TypeScript + Mongoose
    src/
      api/routes.ts            every endpoint and who may call it
      controllers/             thin HTTP layer
      services/
        actions/actionRegistry.ts   the ONLY things an agent may do, each with run + undo
        actions/plan.service.ts     several actions as one plan: one decision, run in order, put back on failure
        actions/guard.service.ts    request -> check -> record -> run / wait / refuse; approve; undo
        policy/policyEngine.ts      pure decision logic (unit tested, no database)
        policy/policySchemas.ts     one validation path for hand-built and AI-drafted rules
        llm/                        provider-agnostic AI (OpenAI, Claude, Ollama) for drafting only
        policy/dailyLimit.service.ts atomic daily-limit counters (reserve / give back)
        agents/                     add, pause and resume agents, and the safety stop
        approvals/                  approvals that expire (sweep + the admin setting)
        actions/recovery.service.ts settles actions a crash left half-done
        audit/                      append-only, hash-chained audit trail + verify + CSV export
      loaders/maintenance.ts   background jobs (recovery + expiry), safe on several servers
      models/                  Mongoose schemas
    tests/                     Jest + Supertest + in-memory MongoDB
  client/                      React 18 + Vite + Tailwind + React Query + Zustand
    src/screens/               home, approvals, activity, rules, playground, company, audit, agents
```

## Key decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Who decides allow / deny | Plain code evaluating stored rules | Fast, predictable and testable. An attacker cannot talk a rule engine into saying yes. |
| Where AI is used | Drafting rules from a sentence, and the demo agent's planning | AI helps non-technical admins write rules, but a person confirms every rule and AI never makes the final call. |
| Whose numbers count | Facts the registry looks up from the system of record | An agent that claims "this refund is ₹1" is ignored; the params schema rejects unknown fields. |
| How undo works | Each action saves a before-snapshot and has a compensating `undo` | Same idea as the Saga pattern used in payments. Undo refuses if the record changed since, so it never overwrites newer work. |
| Several actions that belong together | One plan: the strictest step decides, one approval, compensating undo in reverse order if a step fails (the Saga pattern) | A database transaction cannot cover an email, GitHub or ShiftPilot. Undoing step by step can, and a step that cannot be undone may only come last. |
| A strange-behaving agent | Counting refusals and requests over the last 10 minutes, then pressing the existing Pause (a circuit breaker) | Plain counting is predictable and easy to explain. Only a person can resume the agent. |
| Time between approval and run | The amount is looked up again just before running, and must still be what the person approved | An approval is for what they saw. If the refund grew while it waited, nothing runs. |
| Irreversible actions | Marked `irreversible`, always need approval, no Undo button | Honest design: what cannot be reversed must be stopped before it happens. |
| Splitting a big action into small ones | Daily limits per agent or per company; pending requests count too; room is reserved atomically | Queuing ten small requests, or sending them all at the same instant, does not get around the limit. |
| Double clicks and retries | Idempotency keys (unique index) and atomic state changes (`findOneAndUpdate` with a status filter) | Twenty Undo clicks at once undo exactly once. A retried request never acts twice. |
| Identity | Every action stores the agent **and** the person it worked for | Fixes the "the AI did it" audit problem. A manager cannot approve work requested for themselves. |
| No rule matches | A person must approve | Safe by default. |

## Run it on your Mac

You need **Node.js 20+** and **MongoDB**.

MongoDB, either:
- local: `brew tap mongodb/brew && brew install mongodb-community && brew services start mongodb-community`, or
- a free [MongoDB Atlas](https://www.mongodb.com/cloud/atlas) cluster: put its connection string in `MONGO_URI` (step 2).

```bash
# 1. Install everything (server + client)
npm install

# 2. Optional: your own settings (MongoDB address, AI provider)
cp server/env/local.env.example server/env/local.env

# 3. Create the demo companies, users and agent keys
npm run seed

# 4. Start the API (port 5050) and the app (port 5173)
npm run dev
```

Open http://localhost:5173 and pick a demo account. Every demo password is `Demo@1234`.

### Turn on AI (optional)

In `server/env/local.env`:

```bash
# Free and local, with Ollama installed:
LLM_PROVIDER=ollama
LLM_MODEL=llama3.1

# Or a hosted model:
LLM_PROVIDER=openai        # or anthropic
LLM_API_KEY=your-key
LLM_MODEL=                 # leave empty for the default
```

Restart `npm run dev`. The **Rules** page then drafts rules from a sentence, and **Try an agent** accepts plain-English instructions.

## Deploy (free)

The website and API run as one service, so there is one URL to share.

1. **Database:** create a free **M0** cluster on [MongoDB Atlas](https://www.mongodb.com/cloud/atlas). Add a database user, allow access from anywhere (`0.0.0.0/0`), and copy the connection string. Add `/agentguard` before the `?` so the data has its own database.
2. **App:** on [Render](https://render.com), choose **New > Blueprint** and pick this repository. `render.yaml` sets everything up. Paste the Atlas string into `MONGO_URI` when asked.
3. Open the Render URL. The demo companies are created on the first start (`SEED_ON_START=true`).

AI stays off on the public demo so strangers cannot run up an API bill.

## Tests

```bash
npm test
```

The first run downloads a MongoDB binary (about 100 MB) for the in-memory database. To use an existing MongoDB instead: `TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm test`.

What is covered (328 tests):

- **Policy engine (pure):** every operator, the strictest rule wins, the safe default, daily limits, failing closed when an amount cannot be measured, irreversible actions, wildcard and disabled rules.
- **Rule validation:** unknown actions, invented fields, wrong value types.
- **End to end over HTTP:** auto-run, approval, the split attack, pending requests counting towards limits, cross-company isolation, unregistered actions, an agent sending its own "amount", role checks, separation of duties, idempotent retries, **20 simultaneous Undo clicks undo once**, refusing a stale undo, permanent actions, audit order, CSV formula-injection protection, AI drafting being optional.

- **Reliability (new):** ten simultaneous requests never pass the limit; room given back on reject, undo, failure and expiry (and only once); a counter created mid-day still counts earlier actions; interrupted actions settled once even with six servers running the job; a late finish not overwriting recovery; expiry by sweep and at approval time; `expired` seen by agents over REST and MCP and in Slack; the admin setting; the audit chain (OK, edited, removed, cut off, relinked, per company, 40 simultaneous writes, entries from before the chain, demo reset).
- **Practice companies (11 tests):** one visitor's bookings, limits and rules never reach another; the same visitor comes back to the same company; simultaneous clicks make one copy; the sample history passes the audit check and can be undone; links, expiry, clean-up and the limit on copies.
- **Plans (15 tests):** the strictest step decides, one approval runs every step in order, daily limits added up across the steps, putting back in reverse order, a step that cannot be put back, a server that stops in the middle, two managers approving at once, rejected and expired plans giving their room back, undo as a whole, retries, other companies, and the same checks over MCP. One more test: an approved refund does not run when the amount changed while it waited.
- **Safety stop (5 tests):** off until an admin turns it on, pauses after refusals or too many requests, says why, starts counting again after Resume, ignores old requests and other agents, and tells Slack.
- **Pause agent (6 tests):** stops REST, MCP and approvals at once, resumes, counts attempts, one audit entry per pause, admins of the same company only.
- **Test a rule (8 tests):** changes, edited rules, stricter rules, daily limits replayed per day and agent, and proof that a test writes nothing.
- **Home and group undo (8 tests):** what Home counts and lists, a group undone newest first, one that fails never stopping the others, and roles, limits and other companies.
- **Add agent and form boxes (12 tests):** a new agent's key works at once under the company's rules, only its hash is stored, names stay unique also for a double click, admins only, the limit, and every action has exactly one form box per detail.
- **AgentReplay link (12 tests):** the deep link finds only the signed-in person's own company's action (another company's, made-up and malformed ids all say not found); recording is off and the package untouched without a key; with a key, one run with an AI step and a linked step per action (done, waiting, refused, failed); the playground still answers quickly when AgentReplay refuses the connection or never replies; no agent key, header or MCP tool can undo, and a manager still can.
- **Guided journey with AgentReplay (21 tests):** the complete journey (why approval is needed, approve, a four-step recording linked to the action, available link, Undo restores the booking); rejected and refused journeys; one booking per attempt and one request per booking under simultaneous clicks; approve, record and undo exactly once; AgentReplay down, slow or unreachable (pending, then unavailable, and a late arrival still becomes available); a run linked to another action is never offered; recording off; recovery after a missed recording (also with simultaneous checks); expired requests; sign-in, roles, other companies, non-practice bookings and demo mode off. The SDK key never reaches the browser.
- **MCP (20 tests):** initialize, tools/list (names, hints, input shape), an allowed call, one that needs approval and then completes, a denied one, idempotent retries (also across MCP and REST), `Authorization: Bearer` and `x-agent-key`, unknown fields refused, agents seeing only their own actions, unexpected errors hidden from the agent.
- **Slack (31 tests, Slack faked by mocking `fetch`):** signature accepted or rejected (wrong secret, changed body, stale timestamp), the approval message and its buttons, Slack down never failing the agent, the Slack user mapped by email, roles, same company and channel, separation of duties, two clicks at once, web decisions updating the message, the Connections settings, and channel changes in the audit log.

## Home

The first screen after signing in answers three questions: what is waiting for a decision, what was blocked today, and what was done in the last 7 days and can still be undone. Each card shows the count, up to three examples, and a link to the full list. Paused agents are named at the top.

- API (any signed-in person): `GET /api/home?since=` (`since` is the start of the person's own day, so "today" matches their clock).

## Undo several actions at once

When an agent made many wrong changes, press **Undo several** in **Activity**, tick the actions (or pick **All by** one agent), and confirm once.

- Each action goes through the same undo as the single button, so it keeps its own checks and its own audit entry. One more entry records the group.
- They are undone newest first, one at a time. One that cannot be undone never stops the others: the result lists what was put back, what was not, and why.
- It is not all-or-nothing, and one request can undo up to 50 actions.
- API (admins and managers): `POST /api/actions/undo-group` with `{ actionIds }`.

## Pause an agent (emergency stop)

On the **Agents** page an admin can pause an agent with one click. From its next request on, every new action is refused over REST, MCP and the playground, whatever the rules say. Its waiting requests cannot be approved until someone resumes it, but they can be rejected. It can still read the status of earlier actions.

- The page shows who paused it, when, and how many times it has tried to act since. The audit log gets one entry per pause, not one per attempt, so an agent stuck in a loop cannot flood it.
- An action that was already running when Pause was pressed is allowed to finish. Use Undo for it.
- API (admin only): `POST /api/agents/:id/pause`, `POST /api/agents/:id/resume`.

## Plans: several actions, one approval

Real tasks are rarely one action. "Move the booking, give 10% off and tell the customer" is three, and doing only two of them is worse than doing none. An agent can send them as **one plan**.

- **One decision.** Every step is checked by the same rules as a single action. The strictest answer decides for the whole plan: one refused step refuses it all, before anything has happened. Daily limits are added up across the steps, so a big refund cannot be split inside a plan.
- **One approval.** The manager sees all the steps on one card, in the web app or Slack.
- **Never half done.** The steps run in order. If one fails, AgentGuard undoes the finished ones in reverse order (the **Saga pattern**) and says so. If something cannot be put back, or the server stopped in the middle of a step, the plan is marked **Please check** instead of pretending all is well.
- **Permanent steps come last.** A step that cannot be undone, like an email, is only accepted as the last one. Otherwise a later failure could not be put back.
- **Undo the whole plan** from Activity. A sent email stays, and the screen says that.

```bash
curl -X POST http://localhost:5050/api/agent/plans \
  -H "content-type: application/json" \
  -H "x-agent-key: agk_..." \
  -d '{
    "title": "Give Ananya 10% off and tell her",
    "onBehalfOf": "Ravi (support team)",
    "idempotencyKey": "chat-4821-plan-1",
    "steps": [
      { "action": "booking.applyDiscount", "params": { "bookingCode": "BK-1003", "percent": 10 } },
      { "action": "notification.sendEmail", "params": { "customerCode": "CU-103", "subject": "Good news", "body": "Hello Ananya, you have 10% off." } }
    ]
  }'
```

- A plan has 2 to 10 steps. Check later with `GET /api/agent/plans/:id`. Over MCP the tools are `submit_plan` and `get_plan_status`.
- API for people: `GET /api/plans`, `GET /api/plans/:id`, and `POST /api/plans/:id/approve`, `/reject` and `/undo` (admins and managers).
- It is not a database transaction: between two steps, other people can see the first one done. That is the normal price for plans that reach outside systems.

| One card, one decision | A step failed, so the rest was put back |
| --- | --- |
| ![A plan with three numbered steps and one Approve button](docs/screenshots/plan-waiting.png) | ![A plan whose third step failed; steps one and two show Undone](docs/screenshots/plan-put-back.png) |

## Safety stop

An admin can turn this on in **Rules**. It pauses an agent without waiting for a person to notice, when within 10 minutes:

- the rules refuse too many of its requests (5 to start with), or
- it sends too many requests of any kind (60 to start with), which usually means it is stuck in a loop.

It uses the same Pause as the button on the **Agents** page, which then shows the reason. The audit log and Slack say so too. Only an admin can resume the agent, and the counting then starts again. It is off for a company until an admin turns it on, except in practice companies, where visitors can try it.

- API: `GET /api/settings/safety-stop` (any signed-in person), `PUT /api/settings/safety-stop` with `{ enabled, maxRefusals, maxRequests }` (admin only).

## Test a rule before saving it

**Test this rule** in the rule editor runs the company's requests from the last 7 days through the same policy engine twice: with today's rules, and with the new rule added (or with the edited rule in place of the saved one). It answers in a sentence, such as "This rule would change 4 of the last 8 requests", and lists them. Nothing is saved, run or counted towards a limit.

- Daily limits are replayed in order, per day and per agent.
- It is an estimate: it uses the facts as they were at the time, and cannot know what an agent would have done next if it had been stopped.
- API (admin only): `POST /api/policies/test` with `{ policy, policyId?, days? }`.

## Ready-made rules

On the **Rules** page an admin can fill in one number and get a working rule, such as "Refunds above ₹___ need a manager". **Test** shows first what it would have changed in the last 7 days. If the company already has that kind of rule, the new number changes it instead of adding a second one. They are ordinary rules: the same API, checks and audit entries.

## Form boxes for every action

**Send any action** on the **Try an agent** page shows one box per detail, with bookings and customers picked from a list. Each action in `actionRegistry.ts` lists its boxes in `inputFields`, so a new action gets its form automatically. A test fails if a detail has no box.

## Connect your own agent

Any agent, in any language, calls one endpoint. On the **Agents** page an admin presses **Add agent**, copies its key (shown once), and gets the examples below with the site's own address filled in. API (admin only): `POST /api/agents` with `{ name, description? }`, up to 20 agents per company. Then:

```bash
curl -X POST http://localhost:5050/api/agent/actions \
  -H "content-type: application/json" \
  -H "x-agent-key: agk_..." \
  -d '{
    "action": "booking.cancel",
    "params": { "bookingCode": "BK-1003" },
    "reason": "Customer asked in chat",
    "onBehalfOf": "Ravi (support team)",
    "idempotencyKey": "chat-4821-cancel-1"
  }'
```

Responses: `200` with `status: "done"` or `"denied"` (and the reasons), or `202` with `status: "pending_approval"`. Check later with `GET /api/agent/actions/:id`. `GET /api/agent/catalog` lists the allowed actions.

**Money is never a bare number.** Every amount an agent receives (in `result`, in `facts`, and in the `reasons` text) comes with the company's currency (`Workspace.currency`, `INR` by default) and a ready-to-read string, over REST and MCP alike:

```json
{ "refundAmount": 3900, "currency": "INR", "refundAmountFormatted": "₹3,900" }
```

The top-level reply also has `currency`. These fields are only ever added next to the existing ones. Which fields are money is declared per action (`moneyFields` in `actionRegistry.ts`), so a new action only has to list its own.

## Connect any AI agent with MCP

[MCP](https://modelcontextprotocol.io) (Model Context Protocol) is the standard way AI tools such as Claude, Cursor or your own agents discover and call tools. AgentGuard speaks it, so an MCP-capable agent can use your guarded actions with no custom code.

- **Address:** `POST /api/mcp` (stateless Streamable HTTP; replies are plain JSON). `GET` and `DELETE` return `405`.
- **Key:** the same agent keys as the REST API, sent as `Authorization: Bearer agk_...` (the `x-agent-key` header still works everywhere).
- **Tools:** one per action in the registry, named after the action with the dots turned into `_` (`booking.cancel` becomes `booking_cancel`), plus a read-only `get_action_status`, and `submit_plan` with `get_plan_status` for [plans](#plans-several-actions-one-approval). A new action in `actionRegistry.ts` shows up as a new tool automatically.
- **Every call goes through the guard.** A tool call is turned into `requestAction()`, so rules, approvals, the audit trail and Undo apply exactly as for the REST API. The reply is the same short JSON (`done`, `pending_approval`, `denied`...). If an action is waiting, the agent checks it later with `get_action_status` (an agent can only read its own actions).
- **Tool inputs:** the action's own fields, plus `onBehalfOf`, `idempotencyKey` (8-100 characters) and an optional `reason`. Tools carry hints: `destructiveHint` for actions that cannot be undone, `idempotentHint` always.
- Inputs are strict, like the REST API: a field an action does not define is refused.
- Only AgentGuard's own plain-language messages are returned to the agent. Anything unexpected becomes a generic message (the details go to the server log).

Add it to Claude Code (admins can copy this from the **Connections** page):

```bash
claude mcp add --transport http agentguard https://YOUR-APP/api/mcp \
  --header "Authorization: Bearer agk_..."
```

Try it on the live demo: press **Meera Nair, Admin**, open **Agents**, create a key for Support Copilot, add the server as above, then ask the agent to "cancel booking BK-1001". It will say the request is waiting; approve it on the **Approvals** page.

## Team (admins)

The **Team** page lets an admin manage the people in their own company without touching the database: see everyone (name, email, role, active), add a person with a one-time temporary password, change a role, and turn an account off or on. People are never deleted, so the audit log keeps their names.

- A turned-off person cannot sign in, and their existing session stops working on their very next request (every request checks the person's current record, so a role change is instant too). They also cannot approve in Slack.
- An admin cannot turn off or demote themselves, and a company always keeps at least one active admin (also when two admins act at the same moment).
- Added, role changed, turned off and turned on are all written to the audit log. **Reset demo data** keeps the people, and these audit entries.
- The email in someone's Slack profile must match their email here, or their Slack approvals will not work.
- Users that existed before the `active` field was added have no value for it and count as active, so no data migration is needed.
- API (admin only, own company only): `GET /api/team`, `POST /api/team`, `PUT /api/team/:id/role`, `POST /api/team/:id/deactivate`, `POST /api/team/:id/reactivate`.

## Slack approvals

Optional. When an agent's action needs a person's OK, AgentGuard posts it to a Slack channel with **Approve** and **Reject** buttons. Managers and admins can decide right in Slack; the message is then updated to show who decided and what happened (the same happens when the decision is made in the web app).

- **Off by default.** It only works when `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` are set; without them nothing changes.
- **Per company.** An admin saves the channel ID on the **Connections** page and can send a test message there.
- **Never in the agent's way.** The message is sent after the agent has its answer. If Slack is slow or down, the agent is not delayed and the approval still works in the web app. Only ids are logged.
- **Safe clicks.** Every click is checked: Slack's signature (v0 HMAC-SHA256, constant-time compare, requests older than 5 minutes are refused), then the Slack person is matched to an AgentGuard user by email (`users.info`), who must be an admin or manager of the **same** company, clicking in that company's own channel. The decision then goes through the same `approveAction` / `rejectAction` as the web app, so nobody approves work requested on their own behalf and a request can only be decided once.

Setup (about 10 minutes, with a ready-made app manifest): [docs/slack-setup.md](docs/slack-setup.md).

## Reliability: four guarantees

These close the "known limits" the first version listed. Every state change is still one atomic, workspace-scoped update, and the rules are still plain code: no AI is involved in any of this.

**Daily limits cannot be raced.** A daily limit used to be "add up today's actions, then decide", so two requests arriving at the same instant both saw room and both went through. Now each limit has a counter (per company, rule, agent and day), and a request takes its share with one conditional update: "add my amount, but only if it still fits". The database applies those one at a time, so the total can never go over, even with ten requests at once (there is a test that fires ten with `Promise.all`). The room is given back when the action is denied, rejected, fails, expires or is undone, and waiting requests keep their room, as before. A "day" is the UTC calendar day.

**Interrupted actions are settled.** If the server stops while an action is running, its record used to stay "executing" forever. At startup and every 5 minutes a job looks for actions stuck in "executing" or "undoing" for more than 10 minutes. An "executing" one becomes **failed** with the message "This action was interrupted; please check the booking.", and an "undoing" one goes back to **done** so Undo can be tried again. Each gets an audit event. The job changes a record with one conditional update, so when several servers run it together, exactly one of them settles each record; and a slow action that finishes after the job gave up on it cannot overwrite the job's decision.

**Approvals expire.** A request that needs a person gets an `expiresAt` (24 hours by default). Admins change the number on the **Rules** screen, for new requests. When the time passes (checked every minute, and at the moment someone tries to approve), the request becomes **expired**: nothing is done, its daily-limit room is freed, the audit log gets an entry, the Slack message turns into "Expired", and it can no longer be approved or rejected. Agents see `status: "expired"` over REST and MCP and can simply ask again.

**The audit log shows if it was changed.** Each company's audit entries are numbered 1, 2, 3... and each stores the hash of the one before it plus its own hash (SHA-256 of the previous hash and the entry's canonical JSON). Edit or delete an old entry and every hash after it stops matching. `GET /api/audit/verify` walks the chain and answers either OK or the first broken entry, and the **Audit log** screen shows a "History verified" badge. Two entries written at the same instant cannot take the same number (a unique index; the loser reads again and retries). **Reset demo data** starts a new chain with a `chain_started` entry; the record of who was added to the team is carried over into it. Entries written before this existed sit outside the chain, and the check says how many.

## Security notes

- Agent keys are random, shown once, and stored only as SHA-256 hashes.
- Passwords use bcrypt; the login error never reveals whether an email exists.
- Every query is scoped to the caller's workspace (company).
- Helmet headers, CORS allow-list, JSON body limit, rate limits on login, the agent API (including MCP) and Slack.
- Logs contain ids and structure only, never names, emails, params or request bodies.
- AI output is validated by the same schema as hand-built rules, and user text is passed to the model as data.

## Known limitations (and what I would do next)

- **A daily limit is a UTC calendar day,** not a rolling 24 hours: the count starts again at midnight UTC.
- **Recovery does not look at the company system.** An interrupted action is marked failed (or done again, for an undo) and a person checks the booking; the job does not try to find out what really happened. Next step: ask the system of record.
- **The audit chain proves changes, not the loss of the newest entries.** Deleting the last few entries leaves a valid shorter chain. The verify result includes the latest hash (`headHash`); write it down somewhere else (or have a scheduled job do it) to catch that. Writes also take turns per company, which is fine at this scale but would need a different design for very high volume.
- **Approval reminders** (a nudge before a request expires) are not built; requests simply expire.
- **Guided demo recordings are shared demo data.** They land in AgentReplay's public demo workspace, which every "Try the demo" visitor can see (practice data only). They are kept for 24 hours, and the demo's 5 MB a day storage limit applies. If that limit is reached, the walkthrough honestly reports the recording as unavailable. Undo after the recording is not added to it; the action's current state is always in AgentGuard.
- **Slack messages are not retried.** If Slack was down at the moment a request was made, no message is posted later. The request is still in the web app.
- **The demo company system lives in the same database.** In real use the registry's `run` and `undo` would call the customer's own APIs.
- **Reset demo data** clears that company's audit log and starts a new chain (keeping the record of team changes). It only exists in demo mode (`DEMO_MODE=false` turns it off).

## Built with AI, verified by me

Claude was my coding assistant. The safety design is mine to explain and defend, and behaviour is verified by the test suite, including mutation checks: breaking the code on purpose to confirm the tests catch it.

## License

MIT
