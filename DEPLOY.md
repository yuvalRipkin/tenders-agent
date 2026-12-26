# Deploy

The agent runs as one Docker container. A second one is optional (see Triage of a tender). Every day it copies the open tenders from mr.gov.il, which is free, and then starts a run. The home server and a cloud machine use the same files and the same commands. Only `.env` differs.

**Starting it approves a paid run every day for each business in `PROFILE`**, until it is stopped. One business is the default. With Telegram it also approves up to $0.10 a day for conversation, for all businesses together. With the default budget of $0.04, a run costs up to about $0.09, because the last step can go over the budget. After a good run, the new tenders are sorted into types of business. That can cost up to $0.05, and is usually well under a cent. Usually both cost less. As a second safeguard, also set a spending limit at the model provider.

## What the host needs

- Docker 25 or newer with the Compose plugin, set to start with the machine
- `git`. This repository is public, so the host needs no GitHub account or key
- a disk that stays when the container is replaced. A network drive can break the SQLite locks, so use a local or attached disk
- to be on all day if you want answers in Telegram at any hour. For the daily run it is enough to be on at some point between 04:15 and 08:15 UTC (in Israel 06:15 to 10:15 in winter, 07:15 to 11:15 in summer)

## Prepare an Ubuntu laptop

For a home server. A cloud machine needs only the last three checks.

1. Keep it awake when the lid is closed. Create `/etc/systemd/logind.conf.d/lid.conf` with these lines, then restart the laptop:

   ```ini
   [Login]
   HandleLidSwitch=ignore
   HandleLidSwitchExternalPower=ignore
   ```

2. Keep it plugged in and connected.
3. `uname -m` should print `x86_64`. The image was tested only on that. `aarch64` should work too.
4. `docker compose version` should print a version. If not, install Docker from https://docs.docker.com/engine/install/ubuntu/, which also lists the Ubuntu versions it supports.
5. `systemctl is-enabled docker` should print `enabled`, and `timedatectl` should say that the clock is synchronized.

If the laptop was off or asleep at 04:15 UTC, the work starts when it is back and online, until 08:15 UTC. After that, that day has no sync and no run.

## Start

```sh
git clone https://github.com/yuvalRipkin/tenders-agent.git
cd tenders-agent
cp env.example .env
chmod 600 .env      # then fill in the key, in an editor
docker compose up -d --build
docker compose logs -f
```

The log shows `waiting for the next run` with the time in UTC. A wrong setting shows an error instead, and the container keeps restarting until it is fixed. If the site is open for at least 30 more minutes, the first sync starts at once. It took 31 minutes on 2026-12-26, and then the first run starts. If the site closes before that, the run uses what was read, and the next sync continues. Later syncs take a few minutes and one request for each tender that is new or changed.

Use a separate model key for each host, so that one can be revoked alone. Anyone who can use Docker on the host can read the key.

## Settings

All are in `.env`. After a change, run `docker compose up -d`.

| Setting | Meaning | Default |
| --- | --- | --- |
| `MODEL_PROVIDER` | `openai` or `anthropic` | `openai` |
| `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | The key of that provider | none |
| `PROFILE` | A file in `profiles/`, or up to 5 with commas between them. See Several businesses | `profiles/software.json` |
| `RUN_AT_UTC` | Start of the daily sync, which the run follows, from 04:00 to 08:14 | `04:15` |
| `MAX_COST_USD` | A run stops looking at this cost. The last step can add about $0.05 | `0.04` |
| `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` | Where reports and alerts go. See the next section | none, so nothing is sent |
| `LANGSMITH_API_KEY` | Sends a copy of each run's trace to LangSmith. See Traces in LangSmith | none, so nothing is sent |
| `LANGSMITH_ENDPOINT` | Where the LangSmith account is: `https://api.smith.langchain.com` (US) or `https://eu.api.smith.langchain.com` | US |
| `LANGSMITH_WORKSPACE_ID` | The id of the workspace. Only a key of the whole organization needs it | none |
| `LANGSMITH_PROJECT` | The project there. It is made by itself | `tenders-agent` |
| `TELEGRAM_REMINDERS` | `ask`: the bot asks before each deadline reminder. `automatic`: reminders go out by themselves | `ask` |

Profiles are part of the image, so a changed file needs an update. A change that you accept in the conversation needs none, and counts before the file.

### Several businesses

One line in `.env` lists them, and `docker compose up -d` starts it:

```sh
PROFILE=profiles/software.json,profiles/training.json
```

**Each one adds a paid run every day**, of up to about $0.09 with the default budget. In the trials of 2026-12-26 a first run cost $0.03 to $0.04. A later run judges only new and changed tenders, so it should cost less. The site is still read once a day for all of them. A business that you add after the sync of the day gets its first run at once.

In Telegram, every report, reminder and answer then starts with the name of its business. To talk about another one, write only its name, such as `הדרכה`. `עסקים` lists them. Approving a report also switches to its business. The names are in the profile files.

## Reports and alerts in Telegram

Optional. The bot asks before it sends a report, and sends an alert by itself when a daily run failed or did not happen. It also reminds of tenders from approved reports, 7 and 2 days before they close.

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and choose a name. It answers with a token. Use a new bot for this, because two programs cannot read the answers of one bot.
2. On the host, in the project folder, open `.env` in an editor and put the token after `TELEGRAM_BOT_TOKEN=`. Never send the token to anyone, also not in a chat with an agent.
3. Find the number of your chat. Run this, then open your new bot in Telegram, press Start and send it any message:

   ```sh
   docker compose build
   docker compose run --rm agent node src/cli/send-telegram-test.ts
   ```

   It prints a line such as `TELEGRAM_CHAT_ID=123456789   (your name)`. Copy the number to `.env`.
4. Run the second command again. A test message should arrive.
5. `docker compose up -d`. This starts the paid daily runs too, if they are not running yet.

After that, write to the bot at any hour, in free language. It answers while the server is on. What you write while it is off is answered when it is back, for up to 24 hours. So for answers all day, keep the server on all day, and not only in the morning.

The same conversation works on the host without Telegram. It is paid too, within the same daily limit:

```sh
docker compose exec agent node src/cli/chat.ts --profile profiles/software.json
```

The alert is sent by this server. When it is off, the alert about the missed days comes only once it is back.

## Traces in LangSmith

Optional. [SECURITY.md](SECURITY.md) says what is sent.

1. Make a free account at [smith.langchain.com](https://smith.langchain.com), or at [eu.smith.langchain.com](https://eu.smith.langchain.com) to keep the traces in the EU. This cannot be changed later.
2. In its settings, create an API key for one workspace. A key of the whole organization can do more than this needs, and works only with `LANGSMITH_WORKSPACE_ID`.
3. On the host, open `.env` in an editor and put the key after `LANGSMITH_API_KEY=`. For an EU account, set `LANGSMITH_ENDPOINT` too. Never send the key to anyone, also not in a chat with an agent.
4. Run `docker compose up -d`, and try the key with the runs of the last week. This is free:

   ```sh
   docker compose exec agent node src/cli/send-traces.ts
   ```

The traces are then in the project `tenders-agent`. A key that does not work shows a warning in the log, and the runs go on.

## Triage of a tender

Optional. A second container reads the documents of a tender. Starting it costs nothing. Each card costs up to $0.15, each list of dates and papers up to $0.09, and each question up to $0.02. It uses OpenAI, so it needs `OPENAI_API_KEY` also when `MODEL_PROVIDER` is `anthropic`.

```sh
docker compose --profile triage up -d --build
docker compose exec agent node src/cli/fetch-documents.ts 4000627050          # free, from 04:00 to 08:45 UTC, not during the sync
docker compose exec agent node src/cli/make-card.ts 4000627050
docker compose exec agent node src/cli/list-dates.ts 4000627050
docker compose exec agent node src/cli/ask-tender.ts 4000627050 "מה סכום הערבות?"
```

The card compares the tender with the facts of your company. Tell them to the agent in the conversation, in free words: when the company was founded, its turnover, staff, certificates and projects. It saves them after your yes, on the server's data volume, which no one else sees. Until then the card uses a made-up company, and says so. When you use another profile than `software`, set `--profile` to its file, like in the daily run. With several businesses, always name the one you mean.

A file works too, and then the card uses only it. Copy `companies/example.json`, fill it in, and put it on the data volume:

```sh
docker compose cp my-company.json agent:/app/data/company.json
docker compose exec agent node src/cli/make-card.ts 4000627050 --company data/company.json
```

Documents are kept until you delete them, in the volume `tenders-agent_documents`. The volume `tenders-agent_library` saves money when a card is made again, and can be deleted.

## Update

On a server with systemd and an x86_64 processor, once:

```sh
git pull
sudo bash deploy/update.sh install
```

From then on, every merge to main reaches the server by itself, within about 5 minutes after its checks. **So a merge is also the approval to run that version with the keys of the server.** GitHub builds the image and publishes it, and the server asks for it. Nothing on the server or its network is opened, and GitHub gets no access to it. A merge that changes only `web/` publishes no image, so the server stays as it is.

1. A new container starts beside the old one. It checks its settings, and tries a change of the database on a copy.
2. When it is ready, the old one takes no new work. It finishes the sync, run or answer it is working on. The new one answers messages within seconds, and does the daily work once the old one is done.
3. The old container is deleted.

When the new version does not become ready, it is deleted and the old one goes on as if nothing happened. The bot says so in Telegram, and the next merge is tried again.

A version that starts well and turns out to be bad later is not taken back by itself. One command goes back to the version before it, and the next merge is taken again:

```sh
sudo bash deploy/update.sh back
```

It stops a sync or run that is working. The data stays as it is, unless the bad version changed the tables of the database. Then the copy from just before that update is put back, and what happened since is forgotten: the agent can report the same tenders again, and pay for one more run that day. The newer data is kept in `data/backups/`, in a folder that begins with `replaced`. Copies from before the last 3 updates are in `data/backups`, on the same disk, so they do not replace a backup of the server.

An agent that you stopped stays stopped. The old container also waits for commands that are open in it, such as a tender card or `chat.ts`, for up to 2 hours. A triage container that is running gets the same version. Do not change files of the project on the server, except `.env`: a change that conflicts stops the updates.

```sh
systemctl list-timers tenders-agent-update.timer       # when it looks next
journalctl -u tenders-agent-update -n 50               # what it did
sudo systemctl disable --now tenders-agent-update.timer   # stop the updates
```

By hand, also for another processor or a changed file: `git pull`, then `docker compose up -d --build`. With the triage container, add `--profile triage`. This stops a sync or run that is working.

The images are public, like the code, and hold no key. GitHub can make a new image private at first. Then the server gets `denied`, until the owner opens the package on GitHub and chooses Package settings, Change visibility, Public.

## Reports and failed runs

`docker compose logs` shows the reports, and a log line in JSON for each step, since the container was created. The database keeps all of them, also a report you chose not to send:

```sh
docker compose exec agent node src/cli/show-runs.ts            # the last runs, with their ids
docker compose exec agent node src/cli/show-runs.ts <run id>   # the report of one
docker compose exec agent node src/cli/show-runs.ts <run id> --trace   # what it did, and why
```

There is at most one automatic run a day for each business. One that failed does not hold up the others. A run that failed, or was stopped, is continued once by itself: 30 minutes after a failure, or when the container starts again on the same day. Both attempts share one budget. If that fails too, you can continue it by hand: use its id from the list above. This is a paid run. It keeps the budget it started with, and what it already spent counts, with the most that a failed request can have cost:

```sh
docker compose exec agent node src/cli/run-agent.ts --resume <run id>
```

To start another run at any hour, on the tenders that are saved. This is a paid run too:

```sh
docker compose exec agent node src/cli/run-agent.ts --profile profiles/software.json
```

When mr.gov.il refused or did not answer, the log says `sync failed`, and that day has no run. To try again by hand, between 04:00 and 08:45 UTC. This is free, but the schedule then starts the paid runs of the day:

```sh
docker compose exec agent node src/cli/sync-tenders.ts
```

## Connect another agent

Another agent can search the saved tenders, see the matches and send feedback, over the Model Context Protocol (MCP). It is free, works at any hour, and never contacts mr.gov.il. Nothing has to be started or opened on the host: the client starts one container for each conversation, and it ends with the conversation.

On the host itself, or from a computer that can already reach it with an SSH key, for example in Claude Code:

```sh
claude mcp add tenders -- docker compose -f ~/tenders-agent/compose.yaml run --rm -T mcp                         # on the host
claude mcp add tenders -- ssh <server> docker compose -f tenders-agent/compose.yaml run --rm -T mcp              # from another computer
```

Other clients take the same command in their own settings. It finds tenders after the first sync. After an update, start the `agent` container first, because it updates the database.

SSH access to the host is access to everything on it. For an agent you trust less, use a separate SSH key, and put `restrict,command="docker compose -f tenders-agent/compose.yaml run --rm -T mcp"` before it in `~/.ssh/authorized_keys`, so that the key can start only this. The two SSH ways were not tried yet.

## Move to another host

The volume `tenders-agent_data` holds what the agent remembers and the time of its last request to mr.gov.il. Without it, the new host reports old tenders again. Never run two hosts at once, because they would not keep the 10 seconds between requests.

On the old host:

```sh
docker compose stop
docker compose run --rm -T agent tar -C data -cz . > data-backup.tgz
```

On the new host, clone the repository and create `.env` as above, and copy `data-backup.tgz` there. Then:

```sh
docker compose build
docker compose run --rm -T agent tar -C data -xz < data-backup.tgz
docker compose up -d
```

When the new host works, run `docker compose down` on the old one. The first command is also how to make a backup: stop, copy, then `docker compose start`.

`docker compose down -v` deletes the volume, and with it everything the agent remembers.

## A cloud service without Compose

Some services start a container on their own schedule instead of keeping one running. Use the same image with two commands, one after the other: `node src/cli/sync-tenders.ts` and `node src/cli/run-agent.ts --profile profiles/software.json --max-cost 0.04`, scheduled in UTC between 04:00 and 08:14, with the key from the service's secret store as an environment variable, and a disk at `/app/data` that supports file locks. Turn off the service's automatic retries, because each one would be a new paid run. This way was not tried. A virtual machine with Docker needs no such changes.
