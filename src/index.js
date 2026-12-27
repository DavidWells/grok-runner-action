// GitHub Actions entry point: reads inputs and the event, runs the request,
// then writes outputs and fails the step when the agent failed.
const fs = require('fs')
const { run } = require('./run')

const env = /** @type {Record<string, string>} */ (process.env)

/**
 * @param {string} name
 * @returns {string}
 */
function input(name) {
  return (env[`INPUT_${name.toUpperCase()}`] || '').trim()
}

async function main() {
  const apiKey = input('grok-api-key')
  if (!apiKey) throw new Error('grok-api-key is empty. Add the GROK_API_KEY secret to this repo')
  const waitMinutes = Number(input('wait-minutes'))
  if (!(waitMinutes > 0)) throw new Error('wait-minutes must be a number above 0')

  const outcome = await run({
    eventName: env.GITHUB_EVENT_NAME,
    payload: JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    githubToken: input('github-token'),
    apiKey,
    model: input('model'),
    runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    githubUrl: env.GITHUB_API_URL,
    agentsUrl: 'https://api.cursor.com',
    pollMs: 15_000,
    waitMs: waitMinutes * 60_000,
    log: (message) => console.log(message),
  })

  console.log(`Status: ${outcome.status}`)
  fs.appendFileSync(env.GITHUB_OUTPUT, `status=${outcome.status}\nagent-url=${outcome.agentUrl}\npr-url=${outcome.prUrl}\n`)
  if (outcome.agentUrl) {
    const summary = [`**${outcome.status}** · [Open agent](${outcome.agentUrl})`, outcome.prUrl, outcome.result]
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.filter(Boolean).join('\n\n')}\n`)
  }
  if (['ERROR', 'EXPIRED'].includes(outcome.status)) throw new Error(`Agent run ended with ${outcome.status}`)
}

main().catch((error) => {
  // %0A keeps a multi-line message inside one workflow command
  console.log(`::error::${String(error.message).replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`)
  process.exitCode = 1
})
