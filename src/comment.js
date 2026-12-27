// Renders the comment each run leaves on its Issue/PR, and reads the agent back
// out of earlier ones so a later mention continues the same conversation.
const COMMENT_AUTHOR = 'github-actions[bot]'
const AGENT_MARKER = /^<!-- grok-agent: (bc-[0-9a-f-]{36}) -->/
// GitHub rejects comments over 65536 characters
const MAX_RESULT_LENGTH = 60_000

const HEADLINES = {
  FINISHED: '✅ **Grok finished**',
  ERROR: '❌ **Grok failed**',
  CANCELLED: '🛑 **Grok was cancelled**',
  EXPIRED: '❌ **Grok failed**: the run expired',
}

/**
 * @typedef {Object} Agent
 * @property {string} id
 * @property {string} url
 */

/**
 * @param {Agent} agent
 * @param {string} runUrl
 * @returns {string}
 */
function links(agent, runUrl) {
  return `[Open agent](${agent.url}) · [Action run](${runUrl})`
}

/**
 * @param {Agent} agent
 * @param {string} runUrl
 * @returns {string}
 */
function startedComment(agent, runUrl) {
  return `<!-- grok-agent: ${agent.id} -->\n⏳ **Grok is working on it**\n\n${links(agent, runUrl)}`
}

/**
 * @param {Agent} agent
 * @param {{ status: string, result?: string, prUrl: string }} outcome
 * @param {string} runUrl
 * @returns {string}
 */
function finishedComment(agent, { status, result = '', prUrl }, runUrl) {
  const headline = HEADLINES[/** @type {keyof typeof HEADLINES} */ (status)] ||
    '⏳ **Grok is still working**, past the time this action waits. Follow it from the agent link.'
  const text = result.length > MAX_RESULT_LENGTH ? `${result.slice(0, MAX_RESULT_LENGTH)}\n\n…cut short, see the agent for the rest` : result
  return [
    `<!-- grok-agent: ${agent.id} -->\n${headline}`,
    prUrl && `**Pull request:** ${prUrl}`,
    text,
    links(agent, runUrl),
  ].filter(Boolean).join('\n\n')
}

/**
 * @param {string} reason
 * @param {string} runUrl
 * @returns {string}
 */
function notStartedComment(reason, runUrl) {
  return `❌ **Grok couldn't start**\n\n\`\`\`text\n${reason}\n\`\`\`\n\n[Action run](${runUrl})`
}

/**
 * @param {Array<{ body?: string, user?: { login: string } }>} comments Oldest first
 * @returns {string|null} Id of the agent that last worked on this Issue/PR
 */
function latestAgentId(comments) {
  for (const { body, user } of [...comments].reverse()) {
    const match = user?.login === COMMENT_AUTHOR && AGENT_MARKER.exec(body || '')
    if (match) return match[1]
  }
  return null
}

module.exports = { startedComment, finishedComment, notStartedComment, latestAgentId }
