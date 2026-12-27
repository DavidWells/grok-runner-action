# grok-runner-action

Starts a [Grok Build](https://docs.grok.com/build/agents-window/cloud-agent) (formerly Cursor) cloud agent when someone mentions `@grok` on an Issue or PR, then posts its reply and pull request on the thread.

The agent runs on Grok Build's machines. The action starts it, waits, and reports, so it needs no checkout and never writes code itself. If the agent pushes a branch without opening a PR, the action opens it, which needs "Allow GitHub Actions to create and approve pull requests" in the repo's Actions settings.

## Setup

1. Install the [Cursor GitHub App](https://github.com/apps/cursor) on the repo and connect it to your Grok Build account.
2. Create a key at [grok.com/dashboard/api-keys](https://grok.com/dashboard/api-keys) and save it as the `GROK_API_KEY` repo secret.
3. Copy [`workflow-templates/grok.yml`](workflow-templates/grok.yml) to `.github/workflows/grok.yml`.

```yaml
steps:
  - uses: DavidWells/grok-runner-action@v1
    with:
      grok-api-key: ${{ secrets.GROK_API_KEY }}
```

## What happens

| Mention in | Agent does |
| --- | --- |
| A new Issue's title or body | Works from the default branch and opens a PR |
| An Issue comment | Same. Continues the Issue's earlier agent if there is one |
| A PR comment, review or review comment | Pushes to the PR's branch |
| `workflow_dispatch` | Does `trigger_text` and opens a PR. Reports in the run summary |

Questions get an answer and no code changes.

## Who can start one

Owners, members and collaborators of the repo. Bots can't, and PRs from forks are skipped. When a trusted person comments on an outsider's Issue, the agent gets the Issue as background it is told not to take instructions from.

`@cursor` is left alone: the Cursor GitHub App already answers it, so handling it here would start two agents.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `grok-api-key` | required | Grok Build API key. The agent runs on and bills to its account |
| `github-token` | `github.token` | Reads PRs, writes comments, opens the PR if the agent didn't |
| `model` | `grok-4.7` | Model id from `GET https://api.cursor.com/v1/models`. Grok models use the plan's weekly allowance; third-party ones spend prepaid credit. Empty uses the account default |
| `wait-minutes` | `50` | How long to wait. The agent keeps going after that, but its result isn't posted. Keep the job's `timeout-minutes` higher |

Outputs: `status`, `agent-url`, `pr-url`.

The runner is billed while it waits. Lower `wait-minutes` to spend less.

## Development

```bash
npm install
npm test
```
