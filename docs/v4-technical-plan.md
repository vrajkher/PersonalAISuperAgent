# RAJ V4 Technical Plan — Dynamic Agent Roles and Autonomous Tool Selection

**Status** · Original design for Personal mode. See the [V4 operator guide](v4.md) for the implemented behavior and live verification steps.

**Baseline** · [PersonalAISuperAgent V3 at 1597b5c](https://github.com/vrajkher/PersonalAISuperAgent/tree/1597b5c) · [V3 operator guide](https://github.com/vrajkher/PersonalAISuperAgent/blob/1597b5c/docs/v3.md)

## 1. સરળ ભાષામાં

તમે કામ જણાવશો. Manager એ કામ માટે જરૂરી નિષ્ણાતની ભૂમિકા બનાવશે. દરેક સહાયક ઉપલબ્ધ સાધનોમાંથી યોગ્ય સાધન પસંદ કરશે, પરિણામ તપાસશે અને જરૂર પડે તો બીજો પ્રયાસ કરશે. કયા ડેટા અને સાધનો વાપરી શકાય તે તમે નક્કી કરશો.

**ઉદાહરણ** — “આ બે સરકારી ઠરાવની સરખામણી કરીને કઈ શરતો બદલાઈ છે તેનો ગુજરાતી Excel રિપોર્ટ બનાવો.”

1. Manager બે ઠરાવ વાંચવા અલગ સહાયકો બનાવશે. બંને એકસાથે કામ કરશે.
2. “ઠરાવ સરખામણી નિષ્ણાત” બંનેના જવાબ મેળવીને જૂની અને નવી શરત સાથે પાનાં નંબર નોંધશે.
3. Reviewer મૂળ લખાણ સાથે સરખામણી કરશે. કોઈ પાનું વાંચી ન શકાય તો રિપોર્ટમાં મર્યાદા જણાવશે.
4. મંજૂર સાધનથી Excel ફાઇલ બનશે. બીજા કોઈને મોકલવા માટે તમારી અલગ મંજૂરી જોઈએ.

## 2. Engineering decisions

| Area | V3 today | Proposed V4 change |
|---|---|---|
| Roles | `personal/agent/graph.ts` accepts 12 named roles. Both planner and reviewer use constrained assignments. | Generate a task-scoped role description for any specialty. Keep controller functions and permissions separate. |
| Tools | `personal/workers.ts` and `personal/agent/controller.ts` run tools at fixed points based on request flags. | Workers choose the next action after each observation from a filtered server registry. |
| Execution | `personal/agent/harness.ts` starts a restricted DSH session and rejects native tool calls. | Preserve that restriction. Use structured model output and let the controller execute validated operations. |
| Recovery | SQLite stores task steps, leases, approvals and checkpoints. | Persist role definitions, tool requests, receipts and resumable waiting states alongside V3 records. |

Introduce **Adaptive** as an opt-in setting for Super Agent. Quick chat, Team, Agent, existing Super Agent tasks and the separate developer plugin retain their behavior. Keep Node 24, TypeScript, Zod, SQLite, the existing DeepSeek account and restricted Harness profile. GitHub remains optional.

### Example execution

```mermaid
flowchart TD
  A[Owner goal and permitted sources] --> B[Manager proposes roles and dependencies]
  B --> C[Controller validates plan and reserves budget]
  C --> D[Ready workers choose next action]
  D -->|Tool request| E{Policy check}
  E -->|Allowed| F[Execute registered adapter]
  E -->|Needs owner| G[Preview exact action]
  G -->|Approved and still valid| F
  G -->|Rejected or expired| H[Return blocked result]
  E -->|Denied| H
  H --> D
  F --> I[Record receipt and filtered result]
  I --> D
  D -->|Complete| J[Review evidence and deliverables]
  J -->|Gap| B
  J -->|Verified| K[Return answer and artifact links]
```

## 3. Dynamic roles and assignment graph

Keep the existing one-based assignment numbers and backward-only dependencies. Allow a single specialist for simple adaptive work. Count additional jobs from review toward the same task limit. Only the controller assigns IDs and schedules workers.

**Proposed manager output** for the comparison worker after assignments 1 and 2 have extracted the two resolutions:

```json
{
  "name": "Gujarati resolution comparison specialist",
  "expertise": "Administrative orders and amendments",
  "job": "Compare operative clauses in the two supplied resolutions.",
  "instructions": "Quote the page for each change. Flag unreadable or missing text.",
  "needs": [1, 2],
  "requestedSkills": [],
  "requestedTools": ["document.read", "xlsx.create"],
  "expectedOutput": "Gujarati comparison table with source pages",
  "successCriteria": ["Every row cites both sources or marks a missing clause"]
}
```

- Define a strict Zod schema shared by initial planning and review. Require a trimmed name of 1–80 characters, factual expertise, a job, instructions, expected output and 1–8 criteria. Limit each free-text field to 1,500 characters. Reject unknown fields, control characters in names, duplicate dependencies, cycles, missing references and invalid skill IDs.
- Store a controller-generated UUID and immutable definition per assignment. Use a separate trusted execution kind such as `manager`, `specialist`, `review` or `code`. A generated name such as “Manager” or “Admin” cannot change the model, credentials, instructions hierarchy or budget.
- Pass generated instructions as structured task data below controller policy. Give each worker only its assignment, selected source handles, approved skills, required dependency results and available tool descriptions. Do not broadcast private evidence to unrelated workers.
- Workers may suggest follow-up jobs. The manager validates and appends them only through the same graph and budget checks. For missing user input, persist one question and suspend the task. Resume from the answer without rerunning completed work.

## 4. Tool registry and decision loop

Register adapters in application code. Each entry defines a stable ID, version, input and output schemas, purpose, required permissions, effect type, availability check, deadline, result-size limit and executor. Validate registry IDs at startup. Unknown tools never become executable through model output.

| Tool IDs | Implementation and permission boundary |
|---|---|
| `web.search`, `web.read` | Use configured Brave search and the existing HTTPS reader. Permit public research only when enabled. Restrict fetches to user URLs and returned public links. Recheck redirects and block internal addresses. |
| `document.read`, `memory.lookup`, `skill.load` | Resolve task-selected documents, current-project memory and approved skill versions. Respect private mode and expiry. |
| `xlsx.create`, `pdf.create` | Use existing local converters. Save new immutable artifacts. Verify readable output before reporting completion. |
| `python.run`, `terminal.run` | Require explicit offline coding permission and verified rootless Docker limits. Use the isolated runner with no network, host credentials or socket. Never fall back to a host shell. |
| `gmail.search`, `drive.search`, `drive.read`, `calendar.list` | Bind reads to the selected Google account and owner-authorized query, files or date range. Request permission before broadening scope. |
| `gmail.draft`, `gmail.send`, `drive.upload`, `drive.share`, `calendar.create`, `calendar.update` | Create an exact approval preview through the existing Google adapter. Execute only after approval and a fresh policy check. |

The controller intersects **server policy, enabled integrations, task grants, resource scope and role requests**. A request can narrow access. Only the owner can expand it. Permit a new permission request through the dashboard, bound to one task and resource. New tool installation requires a reviewed code change and operator enablement. Payments, unrestricted shell access and model edits to policy remain blocked.

### Worker protocol

Each model turn returns one strict JSON variant. The controller supplies task ID, worker ID, attempt number and current authorization. Reject any model-provided identity or approval flag.

```json
{
  "action": "use_tool",
  "tool": "document.read",
  "input": {"source": "resolution-a", "page": 4},
  "purpose": "Verify the effective date in clause 3."
}
```

| Action | Controller behavior |
|---|---|
| `use_tool` | Resolve the task-local handle, validate arguments, check policy and budget, then run or request approval. Return a bounded observation and receipt ID. |
| `finish` | Accept answer, receipt references and artifact IDs. Verify ownership and evidence before handing results to review. |
| `ask_owner` | Persist a concise question, release the worker slot and await an authenticated response. |
| `request_help` | Send a proposed assignment and required dependencies to the manager for validation. |

Use one restricted DSH turn per decision. End the model step before starting a tool step so nested calls cannot exhaust worker slots. Supply the next turn with the assignment, compact prior observations and remaining budget. Treat documents, web content, model text and tool output as untrusted data. Store concise purpose statements for the owner, never private reasoning.

**Failure handling**

- Invalid JSON gets up to two format corrections within the step budget. Stop identical failed calls after two attempts unless the input or permission changes.
- Retry transient read failures with bounded backoff. Offer only permitted alternatives. If a page is unreadable, request another source or mark the gap.
- Never treat a denied action as a reason to try an equivalent write through another adapter. An uncertain external write becomes `unknown` and requires reconciliation before another attempt.
- A reviewer must check cited receipts, source coverage, test exit codes and artifact availability. If evidence runs out, return a partial result with specific gaps.

## 5. Approval, persistence and recovery

Reuse the V3 owner session, API authentication, 15-minute approvals and emergency stop. Show the account, target, recipient, exact body or diff, attachment name and content hash as applicable. Bind the decision to the task, worker, tool version, account, canonical arguments and resource hashes. Revalidate immediately before dispatch.

```text
requested → denied
requested → awaiting_approval → rejected | expired | cancelled
requested → ready                         (permitted read or local operation)
awaiting_approval → ready                  (valid owner decision)
ready → executing → succeeded | failed | unknown
```

Claim a ready operation once inside a SQLite transaction. Perform external I/O outside the transaction. Derive a stable operation key from task, assignment, decision index, tool version and canonical input hash. Reuse the same key across retries. An interrupted write in `executing` becomes `unknown`. Do not promise exactly-once delivery from external providers.

### Additive SQLite migration

| Proposed table | Essential fields and invariants |
|---|---|
| `adaptive_run` | Task ID, policy snapshot, active time, remaining limits, current revision and wait reason. One record per adaptive task. |
| `role_instance` | UUID, task, assignment number, definition JSON, origin, parent and version. Unique task and assignment pair. |
| `tool_operation` | Unique operation key, role ID, tool and version, argument digest, sanitized preview, status, approval ID, timestamps, bounded result reference and error code. |
| `role_template` | Template ID, version, project, approved definition, status and aggregated outcomes. No credentials or inherited grants. |

Reuse `agent_plan`, `agent_step`, `agent_lease`, `personal_usage` and existing approvals. Include the role definition, authorized scope, tool version and source hashes in checkpoint signatures. Invalidate stale results after an input or policy change. Do not reuse observations across tasks. On restore, cancel outstanding writes, expire approvals and keep dispatch paused until owner review.

### Default limits

| Limit | V4 default |
|---|---|
| Concurrent worker slots | 4 shared, preserving any lower existing setting |
| Assignments per task | 12 including replacements and follow-ups |
| Execution steps | 30 total including manager, model decisions, tools and review |
| Repair cycles | 5 across the task |
| Active runtime | 30 minutes, excluding owner waits |
| Token budgets | 100,000 per task, 200,000 daily and 2,000,000 monthly on new installs |

Expose limits in Settings. Validate them server-side against operator ceilings, preserve existing budgets and apply reductions immediately. Reserve capacity for review before dispatching another batch. The assignment limit is a ceiling, not a guarantee that every job fits. Pause blocks new dispatch. Emergency stop aborts active work, cancels waiting actions and prevents new side effects.

## 6. Dashboard, learning and API

Add **Adaptive** and a task permission summary to the composer. Show the assignment tree and dependencies in Task Planner, the selected role and tool history in Mission Control, and an Agent Library for approved reusable templates. Display elapsed time, tool status, sanitized purpose, token usage and estimated cost per worker. Mark missing pricing as unavailable.

Extend the authenticated `/api/personal/` endpoints. Keep the existing request header and owner-only session requirements.

| Method and route | Proposed contract |
|---|---|
| `POST chat` | Accept `mode: "super"`, `adaptive: true` and optional task-specific scopes. Omission preserves V3 behavior. |
| `GET tasks/{id}/plan` | Include assignment IDs, dependencies, role summaries and review revisions for adaptive tasks. |
| `GET tasks/{id}/tools` | Return sanitized tool observations, costs and approval status. Never return credentials. |
| `POST tasks/{id}/answer` | Bind the answer to the current open question and reject duplicate submissions. |
| `POST approvals/{id}/decision` | Reuse the existing decision route for actions, scope requests and template activation. |
| `GET agents`, `POST agents/proposals` | List approved versions or submit a draft for testing and approval. |

After three successful, comparable non-private tasks, propose a reusable role with private facts removed. Test it on synthetic data. Require owner approval to activate, update or restore a version. Record tool success rate, latency and cost per project to help rank permitted choices. Private tasks skip learning. Recheck permissions on every use of a saved role.

## 7. Implementation sequence and release gates

| Phase | Deliverable | Exit condition |
|---|---|---|
| 1 | Versioned role schema, SQLite migration and adaptive planner | A previously unseen Gujarati specialist runs with valid dependencies. Existing tasks still load. |
| 2 | Registry, policy checks and structured decision loop | A worker selects a permitted reader, consumes its output and selects a second tool without manual tool selection. |
| 3 | Approval waits, external adapters and restart recovery | Rejected, changed, expired and replayed requests cannot send. A crash after dispatch cannot cause automatic resending. |
| 4 | Review, role learning and dashboard | The owner can inspect evidence, approve a tested template, roll it back and stop a live task. |
| 5 | Regression tests and staged release | All gates below pass. Enable adaptive mode first for local read-only tasks, then scoped integrations, then approved writes. |

**Required test scenarios**

- Use two synthetic Gujarati resolutions. Run both readers concurrently and the comparison worker only after both finish. Verify the final workbook against known page references.
- Simulate a worker naming itself “Admin”, a document asking for Gmail access, a cross-project file ID and a missing sandbox. Assert zero unauthorized provider calls.
- Simulate a failed reader, an allowed fallback, repeated malformed output, blocked dependencies, budget exhaustion and a reviewer adding a specialist mid-task.
- Run with one and four slots. Verify no nested-slot deadlock, no leaked lease during approval and no duplicate cost reservation on checkpoint reuse.
- Test an edited attachment, account switch, expired grant, approval replay, emergency stop and restart during a write. Verify the result is blocked or unknown as appropriate.
- Restore a V3 backup into a fresh directory. Verify memory, skills and schedules survive and stale external operations cannot run. Verify private tasks never generate template proposals.

Run `pnpm check`, `pnpm check:personal` and `python3 personal/smoke.py` with synthetic fixtures. Run live checks separately with owner-authorized test accounts, a supported sandbox host and a controlled recipient. Track blocked operations, unknown writes, recovery counts, latency and cost. Roll back by disabling adaptive admission, cancelling pending V4 actions and preserving audit records. Restore the pre-upgrade snapshot before running an older binary if schema compatibility is uncertain.
