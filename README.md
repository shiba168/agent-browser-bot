# Agent Browser Bot

You message a Telegram bot → a Claude agent gets its **own fresh cloud browser** (and optionally its **own Linux computer** on Vercel Sandbox) → it does the task → you get screenshots + a report. Everything is thrown away after each task.

```
Telegram ──► src/index.ts (bot, allowlist, progress, /stop)
                 │
                 ▼
            src/agent.ts (Claude tool loop, step + $ limits)
             │                         │
             ▼                         ▼
 src/tools/browser.ts           src/tools/sandbox.ts
 Steel / Browserbase / local    Vercel Sandbox (optional)
 navigate · read_page · click   run_shell
 type_text · scroll · screenshot
 seo_audit
```

## 1. Get your keys (≈10 min)

| What | Where | Needed? |
|---|---|---|
| `ANTHROPIC_API_KEY` | console.anthropic.com → API keys (set a monthly spend limit!) | Yes |
| `TELEGRAM_BOT_TOKEN` | Message **@BotFather** → `/newbot` | Yes |
| `TELEGRAM_ALLOWED_USER_IDS` | Message **@userinfobot** to get your numeric ID | Yes |
| `STEEL_API_KEY` | steel.dev → sign up (free $30 credits) | Yes (or Browserbase) |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` | vercel.com/account/tokens; team & project IDs from project Settings | Optional — enables the agent's own computer |

## 2. Run it

```bash
npm install
cp .env.example .env      # paste your keys in
npm run test:browser      # checks the browser tools, no keys needed (uses local Chrome)
npx tsx scripts/test-agent.ts "Audit the on-page SEO of https://example.com"   # one task in the terminal
npm start                 # start the Telegram bot
```

Then in Telegram: send `/start`, then a task like
*"Audit the on-page SEO of https://yourbrand.com and screenshot the hero section."*

## 3. Host it on Vercel (recommended, no server to manage)

On Vercel the bot runs as a webhook. Telegram calls `/api/telegram`, the function replies instantly, and the agent keeps working in the background for up to about 4 minutes per task. The agent's own computer (Vercel Sandbox) logs in automatically through the deployment's identity, so you don't need a Vercel token.

```bash
cd agent-browser-bot
npm install
npx vercel login
npx vercel deploy --prod          # first run creates the "agent-browser-bot" project
```

Then in **Vercel → agent-browser-bot → Settings → Environment Variables** (Production), add:

| Key | Value |
|---|---|
| `ANTHROPIC_API_KEY` | your key |
| `TELEGRAM_BOT_TOKEN` | from @BotFather |
| `TELEGRAM_ALLOWED_USER_IDS` | your numeric ID |
| `STEEL_API_KEY` | from steel.dev |
| `BROWSER_PROVIDER` | `steel` |
| `TELEGRAM_WEBHOOK_SECRET` | any long random string (`openssl rand -hex 24`) |

Redeploy (`npx vercel deploy --prod`), then open this once in your browser:

```
https://<your-project>.vercel.app/api/setup?key=<TELEGRAM_WEBHOOK_SECRET>
```

It should return `"telegram": "connected"` with all env checks `true`. Now message your bot.

Notes for Vercel:
- Function limit is 300s, so tasks are capped at `MAX_TASK_SECONDS=240`. When the cap is hit, the agent writes its report from what it has. For longer jobs, use the VPS mode below.
- `BROWSER_PROVIDER=local` doesn't work on Vercel. Use `steel` or `browserbase`.
- `/stop` is best-effort on Vercel, because each update may land on a different instance. The step, $ and time limits still apply.

## 4. Or run it 24/7 on your VPS

```bash
# on the Vultr box (Node 22+)
git clone <your repo> agent-bot && cd agent-bot && npm install
cp .env.example .env && nano .env
npm i -g pm2 && pm2 start "npm start" --name agent-bot && pm2 save && pm2 startup
```

The bot uses long polling, so no domain, webhook or open port is needed. The VPS only runs the "brain"; browsing happens in Steel's cloud and shell work in Vercel Sandbox.

## Agent Hub (web)

Open `https://agent-browser-bot.vercel.app`. It's a chat interface for your team of agents:

- **Agents** (left): click one to chat with it, **⋯** to edit, **＋ New** to create one. Each agent has a name, emoji, description, instructions, a **model** (any model on Vercel AI Gateway: Claude, GPT, Gemini, Grok…), and tools: own browser, apps (Composio) and own computer (Vercel Sandbox).
- **Delegation:** agents with "Can delegate" get an `ask_agent` tool and can hand work to teammates. The teammates share the same browser, budget and time limit, and you can watch each hand-off in the steps.
- **Model picker** (top right): use a different model for this chat without changing the agent.
- **Allow changes:** off means read-only. On means the agent may send email, edit DNS, deploy, and so on.
- Chats, messages and screenshots are saved in Supabase (project `agent-hub`), so the same history shows up on any device.
- The password is `WEB_PASSWORD`, or `TELEGRAM_WEBHOOK_SECRET` if `WEB_PASSWORD` isn't set.

Telegram uses the same agents: `/agents`, `/agent <name>`, `/new`, `/do`, `/apps`, `/connect`.

### Required settings (Vercel → Environment Variables)
| Key | Value |
|---|---|
| `SUPABASE_URL` | `https://cgenwbuadljoamjnonwz.supabase.co` |
| `SUPABASE_SECRET_KEY` | Supabase → agent-hub → Settings → API Keys → **Secret key** (`sb_secret_…`) |
| AI models | Nothing to add on Vercel: AI Gateway signs in with the deployment's identity. Top up or add your own provider keys under Vercel → AI Gateway. |

## Apps (Gmail, Vercel, Supabase, Hostinger, OpenSEO) via Composio

Composio is the vault. It stores each app's login (OAuth token or API key) and refreshes it. The bot only holds `COMPOSIO_API_KEY`.

1. Create a key at platform.composio.dev, then add `COMPOSIO_API_KEY` in Vercel and redeploy.
2. In Telegram, run `/connect gmail`, `/connect vercel` and `/connect supabase`. Open each link and approve.
3. Hostinger (API key) and OpenSEO (OAuth) aren't managed by Composio itself. In the Composio dashboard, go to **Auth Configs → Create** for `hostinger` and `openseo_mcp`, then add their ids to Vercel:
   `COMPOSIO_AUTH_CONFIGS={"hostinger":"ac_...","openseo_mcp":"ac_..."}`. After that, `/connect hostinger` asks for your Hostinger API token on Composio's page, not in Telegram.
4. `/apps` shows what's connected.

**Read-only by default.** A normal message hides every app tool that creates, updates or deletes. Start the message with `/do` to allow changes, for example `/do email this audit to client@example.com` or `/do add an A record for brand.com`. The agent is told to make only the changes you asked for and to list them in its report.

## Cost controls (built in)

- `MAX_STEPS` (default 30) and `MAX_TASK_USD` (default $1) per task. When either is hit the agent stops and writes a report from what it has.
- Only the last 2 screenshots stay in the model's context. Older ones are dropped, because they're the biggest cost.
- Prompt caching on the system prompt and tools.
- Every report ends with steps, approximate $ and seconds, so you can watch spend.
- Switch `AGENT_MODEL` to a cheaper model for routine audits (update `PRICE_*` so the meter stays accurate).

## Safety (built in)

- Only Telegram IDs in `TELEGRAM_ALLOWED_USER_IDS` can command it. The bot refuses to start if the list is empty.
- The browser refuses to type into password or payment fields.
- The system prompt treats web page text as data, not instructions (prompt-injection defence), and forbids accounts, purchases and deposits.
- A fresh browser and sandbox for every task, destroyed afterwards (`finally` block), so nothing leaks between tasks.
- Never put your real logins in `.env`. If an agent needs to log in somewhere later, give it a dedicated limited account.

## Next steps

- **Plug into your agent team:** `runAgent({ task, browser, computer })` is a plain function, so your orchestrator can call it as the "browser worker".
- **More tools:** add one entry to `tools` in `src/agent.ts` and one `case` in `execTool`, for example a Lighthouse run via `run_shell`, or pushing results to Supabase.
- **Scheduled audits:** call `runAgent` from a cron job for each brand domain every Monday and post the report to a Telegram group.
