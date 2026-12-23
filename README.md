# cadence-mcp

[![CI](https://github.com/eimaieros/cadence-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/eimaieros/cadence-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Practice interviews inside Claude, or any other
[MCP](https://modelcontextprotocol.io) client. The interviewer is
[cadence](https://github.com/eimaieros/cadence), and this server is how an
assistant talks to it.

```text
You      I have an interview for this job on Monday: (the ad)
Claude   start_interview → ask_next_question
         "Walk me through a system you've shipped that had real users on it…"
You      (your answer)
Claude   submit_answer → ask_next_question → …
You      That's enough, score me.
Claude   finish_interview
         ┌ Finish the "Backend Engineer" interview and have it scored? This closes
         │ it for good, and scoring is charged to its budget ($0.0019 of $0.5000 used).
         └ [x] Go ahead
```

And the scorecard comes up in the chat, in clients that show
[MCP Apps](https://modelcontextprotocol.io/extensions/client-matrix). The others
get the same thing as text.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/scorecard-dark.webp">
  <img src=".github/scorecard-light.webp" width="560" alt="The scorecard as a card: 68 out of 100, five dimensions with a bar and a sentence each, what worked, what to work on, and a button to practise the weakest one again.">
</picture>

## Set it up

You need [Node](https://nodejs.org) 22 or later and a cadence to talk to.
`docker compose up` in [its repository](https://github.com/eimaieros/cadence)
starts one on your computer, without an API key. Register an account there.

**Claude Code**

```bash
claude mcp add cadence \
  -e CADENCE_API_URL=http://localhost:8000 \
  -e CADENCE_EMAIL=you@example.com \
  -e CADENCE_PASSWORD='…' \
  -- npx -y github:eimaieros/cadence-mcp
```

**Claude Desktop**, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "cadence": {
      "command": "npx",
      "args": ["-y", "github:eimaieros/cadence-mcp"],
      "env": {
        "CADENCE_API_URL": "http://localhost:8000",
        "CADENCE_EMAIL": "you@example.com",
        "CADENCE_PASSWORD": "…"
      }
    }
  }
}
```

| Variable | |
|---|---|
| `CADENCE_API_URL` | Where cadence runs. `https`, except on your own computer |
| `CADENCE_EMAIL`, `CADENCE_PASSWORD` | The account the assistant uses. Make one for it |
| `CADENCE_MCP_AUDIT_LOG` | Where to keep the log, or `off`. `~/.cadence-mcp/audit.jsonl` if you don't say |

## Tools

| | |
|---|---|
| `start_interview` | For a role, with a level, up to six topics and the text of the job ad if there is one |
| `ask_next_question`, `submit_answer` | One question, one answer |
| `finish_interview` | Closes it and has it scored. **Asks you first** |
| `delete_interview` | For good. **Asks you first** |
| `list_interviews`, `get_interview` | The account's interviews, and one with its transcript |
| `get_budget` | What an interview has cost, and its limit |
| `get_tool_calls` | What the interviewer looked up before each question |

## How it works

**What can't be undone is asked to a person.** A model that was told "ask the user
first" can decide that the user has already agreed. So the server asks, in a
dialog that the client shows and the model can't answer (MCP *elicitation*).
Where a client has no dialogs, the tool refuses until it is called again with
`confirm: true`. That proves the model was told what would happen, not that you
agreed, and then what protects you is the client's own approval of tool calls.

**A yes is good for one thing.** In the 2026-07-28 version of the protocol a server
can't stop in the middle of a request to ask. It returns the question, and the
client calls again with the answer. What travels with it is signed and says which
interview it was about, so a yes to deleting one doesn't delete another. Older
clients work too, through the same code.

**The card needs nothing from the network.** It is [one HTML
file](src/scorecard.html), without a library, and speaks to the chat in messages.
What a model wrote goes in as text and never as HTML. The tests show it in a real
browser with the host code of the MCP Apps kit, under the strictest policy a host
can give it.

**The assistant passes the interview on. It doesn't sit it.** The instructions say
so: show the question as it came, submit what the person said, and don't improve
it first. A scorecard of the model's answers is worth nothing.

**Every call is written down**, with an id that cadence logs as well, so one can be
followed from the chat to the database. Answers and job ads are kept as their
length.

**One refresh at a time.** cadence's refresh tokens work once. When several calls
find out together that the token has expired, they wait for the same refresh: the
second one would use a token that is already spent.

**What the interviewer looked up is data.** `get_tool_calls` can bring back text
that a model wrote after reading somebody's answer. Each record is one line of
JSON, cut at 300 characters, so a topic with a line break in it can't look like an
instruction of its own.

## Working on it

```bash
npm ci
npm test             # through the protocol, old and new, against a fake cadence
npm run test:card    # the card in a browser (npx playwright install --only-shell chromium)
npm run e2e          # a whole interview against a real cadence on localhost:8000
npm run check        # types
```

CI also starts cadence itself and takes an interview through it, on every change
and once a week, so the fake one can't drift from the real one.

MIT © [Rodrigo Figueiredo](https://rodrigofigueiredo.dev)
