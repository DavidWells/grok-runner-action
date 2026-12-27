// Runs the action end to end against local HTTP servers standing in for the GitHub
// and Cloud Agents APIs, and asserts the requests sent and comments left behind.
const { test } = require('uvu')
const assert = require('uvu/assert')
const http = require('http')
const { run } = require('../src/run')

const AGENT = 'bc-00000000-0000-0000-0000-000000000001'
const NEXT_AGENT = 'bc-00000000-0000-0000-0000-000000000002'
const sender = { login: 'dev', type: 'User' }
const repository = { full_name: 'o/r', default_branch: 'main', html_url: 'https://github.com/o/r' }
const issue = {
  number: 7, title: 'Add a changelog', body: '@grok please', html_url: 'https://github.com/o/r/issues/7',
  author_association: 'OWNER', user: { login: 'dev' },
}
const issueEvent = { issue, sender, repository }
const commentEvent = { ...issueEvent, comment: { body: '@grok also add tests', author_association: 'OWNER' } }
const prEvent = { ...commentEvent, issue: { ...issue, number: 9, html_url: 'https://github.com/o/r/pull/9', pull_request: {} } }

/** @type {http.Server[]} */
const servers = []
test.after(() => servers.forEach((server) => server.close()))

/**
 * Serve queued responses by "METHOD /path"; the last one repeats.
 * @param {Record<string, Array<[number, unknown]>>} routes
 */
async function startApi(routes) {
  /** @type {Array<{ route: string, body: any, auth: string|undefined }>} */
  const requests = []
  const server = http.createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const route = `${req.method} ${(req.url || '').split('?')[0]}`
    requests.push({ route, body: text ? JSON.parse(text) : null, auth: req.headers.authorization })
    const queue = routes[route] || [[404, { error: { code: 'no_route' } }]]
    const [status, body] = queue.length > 1 ? /** @type {[number, unknown]} */ (queue.shift()) : queue[0]
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  servers.push(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)))
  const { port } = /** @type {import('net').AddressInfo} */ (server.address())
  return { url: `http://127.0.0.1:${port}`, requests, sent: (/** @type {string} */ route) => requests.filter((r) => r.route === route) }
}

const created = (id = AGENT) => ({ agent: { id, url: `https://cursor.com/agents/${id}` }, run: { id: 'run-1', agentId: id, status: 'CREATING' } })
const finished = {
  id: 'run-1', status: 'FINISHED', result: 'Added CHANGELOG.md.',
  git: { branches: [{ repoUrl: 'github.com/o/r', branch: 'cursor/changelog', prUrl: 'https://github.com/o/r/pull/8' }] },
}
const status = (id = AGENT, login = 'github-actions[bot]') => ({ body: `<!-- grok-agent: ${id} -->\nDone`, user: { login } })

/**
 * @param {string} eventName
 * @param {any} payload
 * @param {{ github?: Record<string, Array<[number, unknown]>>, agents?: Record<string, Array<[number, unknown]>>, options?: object }} [setup]
 */
async function runAction(eventName, payload, { github = {}, agents = {}, options = {} } = {}) {
  const number = payload.issue?.number
  const githubApi = await startApi({
    [`GET /repos/o/r/issues/${number}/comments`]: [[200, []]],
    [`POST /repos/o/r/issues/${number}/comments`]: [[201, { id: 55 }]],
    'PATCH /repos/o/r/issues/comments/55': [[200, {}]],
    ...github,
  })
  const agentsApi = await startApi({
    'POST /v1/agents': [[201, created()]],
    [`GET /v1/agents/${AGENT}/runs/run-1`]: [[200, finished]],
    ...agents,
  })
  const outcome = await run({
    eventName, payload, githubToken: 'gh-token', apiKey: 'grok-key', runUrl: 'https://github.com/o/r/actions/runs/1',
    githubUrl: githubApi.url, agentsUrl: agentsApi.url, pollMs: 1, waitMs: 2000, log: () => {}, ...options,
  })
  const edits = githubApi.sent('PATCH /repos/o/r/issues/comments/55')
  return { outcome, githubApi, agentsApi, finalComment: edits.length ? edits[edits.length - 1].body.body : '' }
}

test('issue starts an agent on the default branch and reports its PR', async () => {
  const { outcome, githubApi, agentsApi, finalComment } = await runAction('issues', issueEvent)
  const [create] = agentsApi.sent('POST /v1/agents')
  assert.is(create.auth, 'Bearer grok-key')
  assert.equal(create.body.repos, [{ url: 'https://github.com/o/r', startingRef: 'main' }])
  assert.is(create.body.autoCreatePR, true)
  assert.not.ok('model' in create.body)
  assert.match(create.body.prompt.text, 'Add a changelog')
  assert.match(githubApi.sent('POST /repos/o/r/issues/7/comments')[0].body.body, `https://cursor.com/agents/${AGENT}`)
  assert.match(finalComment, `<!-- grok-agent: ${AGENT} -->`)
  assert.match(finalComment, 'Added CHANGELOG.md.')
  assert.match(finalComment, 'https://github.com/o/r/pull/8')
  assert.is(outcome.status, 'FINISHED')
  assert.is(outcome.prUrl, 'https://github.com/o/r/pull/8')
})

test('model input is passed through', async () => {
  const { agentsApi } = await runAction('issues', issueEvent, { options: { model: 'some-model' } })
  assert.equal(agentsApi.sent('POST /v1/agents')[0].body.model, { id: 'some-model' })
})

test('PR comment works on the PR branch', async () => {
  const { agentsApi } = await runAction('issue_comment', prEvent, {
    github: { 'GET /repos/o/r/pulls/9': [[200, { head: { repo: { full_name: 'o/r' } } }]] },
  })
  const { body } = agentsApi.sent('POST /v1/agents')[0]
  assert.equal(body.repos, [{ url: 'https://github.com/o/r', prUrl: 'https://github.com/o/r/pull/9' }])
  assert.is(body.workOnCurrentBranch, true)
  assert.is(body.autoCreatePR, false)
})

test('fork PRs never start an agent', async () => {
  for (const repo of [{ full_name: 'stranger/r' }, null]) {
    const { outcome, agentsApi } = await runAction('issue_comment', prEvent, {
      github: { 'GET /repos/o/r/pulls/9': [[200, { head: { repo } }]] },
    })
    assert.is(outcome.status, 'SKIPPED')
    assert.is(agentsApi.requests.length, 0)
  }
})

test('later comment continues the latest agent and leaves its own comment', async () => {
  const { githubApi, agentsApi } = await runAction('issue_comment', commentEvent, {
    github: { 'GET /repos/o/r/issues/7/comments': [[200, [status(NEXT_AGENT), status()]]] },
    agents: { [`POST /v1/agents/${AGENT}/runs`]: [[200, { run: created().run }]] },
  })
  assert.is(agentsApi.sent('POST /v1/agents').length, 0)
  assert.match(agentsApi.sent(`POST /v1/agents/${AGENT}/runs`)[0].body.prompt.text, 'also add tests')
  assert.is(githubApi.sent('POST /repos/o/r/issues/7/comments').length, 1)
})

test('agent markers in comments by anyone but the workflow bot are ignored', async () => {
  const { agentsApi } = await runAction('issue_comment', commentEvent, {
    github: { 'GET /repos/o/r/issues/7/comments': [[200, [status(NEXT_AGENT, 'stranger')]]] },
  })
  assert.is(agentsApi.sent('POST /v1/agents').length, 1)
})

test('busy agent gets the follow-up once its run ends', async () => {
  const route = `POST /v1/agents/${AGENT}/runs`
  const { outcome, agentsApi } = await runAction('issue_comment', commentEvent, {
    github: { 'GET /repos/o/r/issues/7/comments': [[200, [status()]]] },
    agents: { [route]: [[409, { error: { code: 'agent_busy' } }], [200, { run: created().run }]] },
  })
  assert.is(agentsApi.sent(route).length, 2)
  assert.is(outcome.status, 'FINISHED')
})

test('archived or deleted agent is replaced', async () => {
  for (const reply of /** @type {Array<[number, unknown]>} */ ([[409, { error: { code: 'agent_archived' } }], [404, { error: { code: 'agent_not_found' } }]])) {
    const { agentsApi } = await runAction('issue_comment', commentEvent, {
      github: { 'GET /repos/o/r/issues/7/comments': [[200, [status()]]] },
      agents: { [`POST /v1/agents/${AGENT}/runs`]: [reply] },
    })
    assert.is(agentsApi.sent('POST /v1/agents').length, 1)
  }
})

test('polling survives temporary API errors', async () => {
  const { outcome } = await runAction('issues', issueEvent, {
    agents: { [`GET /v1/agents/${AGENT}/runs/run-1`]: [[503, {}], [429, {}], [200, { status: 'RUNNING' }], [200, finished]] },
  })
  assert.is(outcome.status, 'FINISHED')
})

test('failed run is reported as failed', async () => {
  const { outcome, finalComment } = await runAction('issues', issueEvent, {
    agents: { [`GET /v1/agents/${AGENT}/runs/run-1`]: [[200, { status: 'ERROR' }]] },
  })
  assert.is(outcome.status, 'ERROR')
  assert.match(finalComment, 'failed')
})

test('agent that outlives the wait is reported as still running', async () => {
  const { outcome, finalComment } = await runAction('issues', issueEvent, {
    agents: { [`GET /v1/agents/${AGENT}/runs/run-1`]: [[200, { status: 'RUNNING' }]] },
    options: { waitMs: 20 },
  })
  assert.is(outcome.status, 'RUNNING')
  assert.match(finalComment, 'still working')
})

test('rejected start leaves a comment with the API reason and throws', async () => {
  const setup = { agents: /** @type {any} */ ({ 'POST /v1/agents': [[403, { error: { code: 'plan_required', message: 'Upgrade' } }]] }) }
  const githubApi = await startApi({
    'GET /repos/o/r/issues/7/comments': [[200, []]],
    'POST /repos/o/r/issues/7/comments': [[201, { id: 55 }]],
  })
  try {
    await runAction('issues', issueEvent, { ...setup, options: { githubUrl: githubApi.url } })
    assert.unreachable('should throw')
  } catch (error) {
    assert.match(/** @type {Error} */ (error).message, 'plan_required')
  }
  assert.match(githubApi.sent('POST /repos/o/r/issues/7/comments')[0].body.body, 'plan_required')
})

test('unauthorized events touch neither API', async () => {
  const payload = { ...commentEvent, comment: { ...commentEvent.comment, author_association: 'NONE' } }
  const { outcome, githubApi, agentsApi } = await runAction('issue_comment', payload)
  assert.is(outcome.status, 'SKIPPED')
  assert.is(githubApi.requests.length + agentsApi.requests.length, 0)
})

test('dispatch runs without commenting', async () => {
  const { outcome, githubApi } = await runAction('workflow_dispatch', { inputs: { trigger_text: 'add a changelog' }, sender, repository })
  assert.is(outcome.status, 'FINISHED')
  assert.is(githubApi.requests.length, 0)
})

const pushedOnly = { ...finished, git: { branches: [{ repoUrl: 'github.com/o/r', branch: 'cursor/changelog' }] } }
const pushedWithoutPR = { [`GET /v1/agents/${AGENT}/runs/run-1`]: /** @type {Array<[number, unknown]>} */ ([[200, pushedOnly]]) }

test('opens the PR when the agent pushed a branch without one', async () => {
  const { outcome, githubApi, finalComment } = await runAction('issues', issueEvent, {
    github: {
      'GET /repos/o/r/pulls': [[200, []]],
      'POST /repos/o/r/pulls': [[201, { html_url: 'https://github.com/o/r/pull/8' }]],
    },
    agents: pushedWithoutPR,
  })
  const { body } = githubApi.sent('POST /repos/o/r/pulls')[0]
  assert.is(body.title, 'Add a changelog')
  assert.is(body.head, 'cursor/changelog')
  assert.is(body.base, 'main')
  assert.match(body.body, 'Added CHANGELOG.md.')
  assert.match(body.body, 'Closes #7')
  assert.is(outcome.prUrl, 'https://github.com/o/r/pull/8')
  assert.match(finalComment, 'https://github.com/o/r/pull/8')
})

test('follow-up reuses the PR its branch already has', async () => {
  const { outcome, githubApi } = await runAction('issues', issueEvent, {
    github: { 'GET /repos/o/r/pulls': [[200, [{ html_url: 'https://github.com/o/r/pull/8' }]]] },
    agents: pushedWithoutPR,
  })
  assert.is(githubApi.sent('POST /repos/o/r/pulls').length, 0)
  assert.is(outcome.prUrl, 'https://github.com/o/r/pull/8')
})

test('dispatch opens the PR titled by the first line of the request', async () => {
  const { githubApi } = await runAction('workflow_dispatch', { inputs: { trigger_text: 'add a changelog\nwith dates' }, sender, repository }, {
    github: {
      'GET /repos/o/r/pulls': [[200, []]],
      'POST /repos/o/r/pulls': [[201, { html_url: 'https://github.com/o/r/pull/8' }]],
    },
    agents: pushedWithoutPR,
  })
  const { body } = githubApi.sent('POST /repos/o/r/pulls')[0]
  assert.is(body.title, 'add a changelog')
  assert.not.match(body.body, 'Closes')
})

test('PR that cannot be opened is reported with the finished work', async () => {
  const { outcome, finalComment } = await runAction('issues', issueEvent, {
    github: {
      'GET /repos/o/r/pulls': [[200, []]],
      'POST /repos/o/r/pulls': [[422, { message: 'Validation Failed', errors: [{ code: 'custom', message: 'not all refs are readable' }] }]],
    },
    agents: pushedWithoutPR,
  })
  assert.is(outcome.status, 'FINISHED')
  assert.match(finalComment, 'Added CHANGELOG.md.')
  assert.match(finalComment, 'cursor/changelog')
  assert.match(finalComment, 'Validation Failed (not all refs are readable)')
})

test.run()
