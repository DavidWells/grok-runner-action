// Runs the action's entry file as GitHub would, with inputs taken from action.yml,
// and checks its exit code, outputs and the caller template's wiring.
const { test } = require('uvu')
const assert = require('uvu/assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const YAML = require('yaml')

const ROOT = path.join(__dirname, '..')
const action = YAML.parse(fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8'))
const template = YAML.parse(fs.readFileSync(path.join(ROOT, 'workflow-templates/grok.yml'), 'utf8'))

/** @param {Record<string, string>} inputs */
function runEntry(inputs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-runner-test-'))
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
  const file = (/** @type {string} */ name, content = '') => {
    fs.writeFileSync(path.join(dir, name), content)
    return path.join(dir, name)
  }
  const defaults = Object.fromEntries(Object.entries(action.inputs).map(([name, { default: value = '' }]) => [name, value]))
  const env = Object.fromEntries(Object.entries({ ...defaults, ...inputs }).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]))
  const output = file('output')
  const result = spawnSync(process.execPath, [path.join(ROOT, action.runs.main)], {
    encoding: 'utf8',
    env: {
      ...env,
      PATH: process.env.PATH,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_EVENT_PATH: file('event.json', '{}'),
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: file('summary'),
      GITHUB_API_URL: 'http://127.0.0.1:9',
    },
  })
  return { ...result, output: fs.readFileSync(output, 'utf8') }
}

test('unrelated event succeeds as skipped', () => {
  const { status, output } = runEntry({ 'grok-api-key': 'key' })
  assert.is(status, 0)
  assert.match(output, 'status=SKIPPED')
})

test('missing key fails with the secret to add', () => {
  const { status, stdout } = runEntry({})
  assert.is(status, 1)
  assert.match(stdout, '::error::grok-api-key is empty. Add the GROK_API_KEY secret')
})

test('agents run on a Grok model by default, which plans include', () => {
  assert.is(action.inputs.model.default, 'grok-4.7')
})

test('template passes known inputs and outlasts the wait', () => {
  const { grok } = template.jobs
  const [step] = grok.steps
  Object.keys(step.with).forEach((name) => assert.ok(name in action.inputs, name))
  assert.ok(grok['timeout-minutes'] > Number(action.inputs['wait-minutes'].default))
})

test.run()
