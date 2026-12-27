// Decides whether a GitHub event may start an agent, and reads the request from it.
// Only people with a stake in the repo can start one; bots never can.
const TRUSTED_ASSOCIATIONS = ['COLLABORATOR', 'MEMBER', 'OWNER']
const MENTION = /(^|[^\w@/.-])@grok(?![\w-])/i

/**
 * @typedef {Object} Subject The Issue or PR a request was made on.
 * @property {string} title
 * @property {string} body
 * @property {string} url
 * @property {boolean} trusted Whether its author is trusted in this repo.
 */

/**
 * @typedef {Object} Trigger
 * @property {number|null} number Issue or PR number; null for workflow_dispatch.
 * @property {boolean} isPR
 * @property {string} request What the agent was asked to do.
 * @property {string} requestedBy
 * @property {Subject|null} subject
 * @property {{ path: string, line: number|null, diffHunk: string }|null} location Code a review comment points at.
 */

/**
 * @param {string|null|undefined} text
 * @returns {boolean}
 */
function mentionsGrok(text) {
  return MENTION.test(text || '')
}

/**
 * @param {string|undefined} association
 * @returns {boolean}
 */
function isTrusted(association) {
  return TRUSTED_ASSOCIATIONS.includes(association || '')
}

/**
 * @param {any} source Issue or pull_request payload object
 * @returns {Subject}
 */
function toSubject(source) {
  return {
    title: source.title,
    body: source.body || '',
    url: source.html_url,
    trusted: isTrusted(source.author_association),
  }
}

/**
 * @param {any} payload
 * @param {{ source: any, isPR: boolean, author: any, request: string }} found
 * @returns {Trigger|null}
 */
function fromMention(payload, { source, isPR, author, request }) {
  if (!isTrusted(author.author_association) || !mentionsGrok(request)) return null
  return {
    number: source.number,
    isPR,
    request,
    requestedBy: payload.sender.login,
    subject: toSubject(source),
    location: null,
  }
}

/**
 * @param {string} eventName
 * @param {any} payload GitHub webhook event payload
 * @returns {Trigger|null} null when the event must not start an agent
 */
function readTrigger(eventName, payload) {
  if (eventName === 'workflow_dispatch') {
    const request = payload.inputs?.trigger_text
    if (!request) return null
    return { number: null, isPR: false, request, requestedBy: payload.sender.login, subject: null, location: null }
  }

  if (payload.sender?.type === 'Bot') return null

  switch (eventName) {
    case 'issues': {
      const { issue } = payload
      return fromMention(payload, {
        source: issue,
        isPR: false,
        author: issue,
        request: `${issue.title}\n\n${issue.body || ''}`.trim(),
      })
    }

    case 'issue_comment':
      return fromMention(payload, {
        source: payload.issue,
        isPR: Boolean(payload.issue.pull_request),
        author: payload.comment,
        request: payload.comment.body,
      })

    case 'pull_request_review_comment': {
      const { comment } = payload
      const trigger = fromMention(payload, { source: payload.pull_request, isPR: true, author: comment, request: comment.body })
      if (!trigger) return null
      return { ...trigger, location: { path: comment.path, line: comment.line ?? null, diffHunk: comment.diff_hunk } }
    }

    case 'pull_request_review':
      return fromMention(payload, {
        source: payload.pull_request,
        isPR: true,
        author: payload.review,
        request: payload.review.body || '',
      })

    default:
      return null
  }
}

module.exports = { mentionsGrok, readTrigger }
