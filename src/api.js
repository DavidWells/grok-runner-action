// JSON-over-HTTP client shared by the GitHub and Cloud Agents APIs.
// Turns error responses into ApiErrors carrying the status and API error code.

class ApiError extends Error {
  /**
   * @param {string} message
   * @param {number} status HTTP status; 0 when no response arrived
   * @param {string} code
   */
  constructor(message, status, code) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }

  /** Whether the same request may succeed later. */
  get isTemporary() {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @returns {(method: string, path: string, body?: object) => Promise<any>}
 */
function createApi(baseUrl, token) {
  return async function request(method, path, body) {
    let response
    let text
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': 'grok-runner-action',
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      })
      text = await response.text()
    } catch (error) {
      throw new ApiError(`${method} ${path} got no response: ${/** @type {Error} */ (error).message}`, 0, 'no_response')
    }

    /** @type {any} */
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      // Proxies answer errors with HTML; the status still says what happened
    }
    if (response.ok) return data

    const code = data?.error?.code || data?.code || `http_${response.status}`
    // GitHub puts the reason for a "Validation Failed" in errors
    const reasons = (data?.errors || []).map((/** @type {any} */ { message }) => message).filter(Boolean).join(', ')
    const detail = (data?.error?.message || data?.message || response.statusText) + (reasons && ` (${reasons})`)
    throw new ApiError(`${method} ${path} failed with ${response.status} ${code}: ${detail}`, response.status, code)
  }
}

module.exports = { ApiError, createApi }
