// Runs one request: starts or continues a cloud agent, waits for it to finish,
// and reports the result on the Issue/PR that asked.
const { ApiError, createApi } = require('./api')
const { startedComment, finishedComment, notStartedComment, latestAgentId } = require('./comment')
const { buildPrompt } = require('./prompt')
const { readTrigger } = require('./trigger')

const FINAL_STATUSES = ['FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED']
const COMMENTS_PER_PAGE = 100

/**
 * @typedef {Object} RunOptions
 * @property {string} eventName
 * @property {any} payload GitHub webhook event payload
 * @property {string} githubToken
 * @property {string} apiKey Grok Build API key
 * @property {string} [model] Model id; empty uses the account default
 * @property {string} runUrl
 * @property {string} githubUrl
 * @property {string} agentsUrl
 * @property {number} pollMs
 * @property {number} waitMs How long to wait for the agent
 * @property {(message: string) => void} log
 */

/**
 * @typedef {Object} RunOutcome
 * @property {string} status Cloud agent run status, or SKIPPED
 * @property {string} agentUrl
 * @property {string} prUrl
 * @property {string} result
 */

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {ReturnType<typeof createApi>} github
 * @param {string} repoPath
 * @param {number} number
 */
async function listComments(github, repoPath, number) {
  const comments = []
  for (let page = 1; ; page++) {
    const batch = await github('GET', `${repoPath}/issues/${number}/comments?per_page=${COMMENTS_PER_PAGE}&page=${page}`)
    comments.push(...batch)
    if (batch.length < COMMENTS_PER_PAGE) return comments
  }
}

/**
 * @param {ReturnType<typeof createApi>} agents
 * @param {import('./trigger').Trigger} trigger
 * @param {any} repository
 * @param {string} [model]
 */
function createAgent(agents, trigger, repository, model) {
  const url = repository.html_url
  return agents('POST', '/v1/agents', {
    prompt: { text: buildPrompt(trigger) },
    ...(model && { model: { id: model } }),
    repos: [trigger.isPR ? { url, prUrl: trigger.subject?.url } : { url, startingRef: repository.default_branch }],
    workOnCurrentBranch: trigger.isPR,
    autoCreatePR: !trigger.isPR,
  })
}

/**
 * Send a follow-up, waiting for the agent's current run to end first.
 * @param {ReturnType<typeof createApi>} agents
 * @param {string} agentId
 * @param {string} text
 * @param {{ deadline: number, pollMs: number }} timing
 * @returns {Promise<any>} null when the agent no longer takes follow-ups
 */
async function continueAgent(agents, agentId, text, { deadline, pollMs }) {
  for (;;) {
    try {
      const { run } = await agents('POST', `/v1/agents/${agentId}/runs`, { prompt: { text } })
      return { agent: { id: agentId, url: `https://cursor.com/agents/${agentId}` }, run }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.status === 404 || error.code === 'agent_archived') return null
      if (error.code !== 'agent_busy' || Date.now() >= deadline) throw error
    }
    await sleep(pollMs)
  }
}

/**
 * @param {ReturnType<typeof createApi>} agents
 * @param {{ agent: { id: string }, run: any }} started
 * @param {{ deadline: number, pollMs: number }} timing
 * @returns {Promise<any>} The run as last seen
 */
async function waitForRun(agents, { agent, run }, { deadline, pollMs }) {
  let latest = run
  while (!FINAL_STATUSES.includes(latest.status) && Date.now() < deadline) {
    await sleep(pollMs)
    try {
      latest = await agents('GET', `/v1/agents/${agent.id}/runs/${run.id}`)
    } catch (error) {
      if (!(error instanceof ApiError) || !error.isTemporary) throw error
    }
  }
  return latest
}

/**
 * @param {any} run
 * @param {string} repoFullName
 * @returns {string}
 */
function pullRequestUrl(run, repoFullName) {
  const branches = run.git?.branches || []
  const ours = branches.filter((/** @type {any} */ branch) => branch.prUrl && branch.repoUrl?.endsWith(`/${repoFullName}`))
  return ours.length ? ours[ours.length - 1].prUrl : ''
}

/**
 * @param {RunOptions} options
 * @returns {Promise<RunOutcome>}
 */
async function run({ eventName, payload, githubToken, apiKey, model, runUrl, githubUrl, agentsUrl, pollMs, waitMs, log }) {
  const skipped = { status: 'SKIPPED', agentUrl: '', prUrl: '', result: '' }
  const trigger = readTrigger(eventName, payload)
  if (!trigger) {
    log('Not a request from someone who can start an agent; skipping')
    return skipped
  }

  const github = createApi(githubUrl, githubToken)
  const agents = createApi(agentsUrl, apiKey)
  const { repository } = payload
  const repoPath = `/repos/${repository.full_name}`
  const timing = { deadline: Date.now() + waitMs, pollMs }

  if (trigger.isPR) {
    const pullRequest = payload.pull_request || await github('GET', `${repoPath}/pulls/${trigger.number}`)
    // A deleted fork has no head repo
    if (pullRequest.head.repo?.full_name !== repository.full_name) {
      log('Pull request comes from a fork; skipping')
      return skipped
    }
  }

  /** @param {string} body */
  const postComment = (body) => trigger.number && github('POST', `${repoPath}/issues/${trigger.number}/comments`, { body })

  let started
  try {
    const agentId = trigger.number && latestAgentId(await listComments(github, repoPath, trigger.number))
    started = agentId && await continueAgent(agents, agentId, buildPrompt(trigger), timing)
    started = started || await createAgent(agents, trigger, repository, model)
  } catch (error) {
    await postComment(notStartedComment(/** @type {Error} */ (error).message, runUrl))
    throw error
  }

  const { agent } = started
  log(`Agent: ${agent.url}`)
  const comment = await postComment(startedComment(agent, runUrl))
  const finalRun = await waitForRun(agents, started, timing)
  const outcome = {
    status: finalRun.status,
    agentUrl: agent.url,
    prUrl: pullRequestUrl(finalRun, repository.full_name),
    result: finalRun.result || '',
  }
  if (comment) {
    await github('PATCH', `${repoPath}/issues/comments/${comment.id}`, { body: finishedComment(agent, outcome, runUrl) })
  }
  return outcome
}

module.exports = { run }
