// Tests which GitHub events may start an agent and what request each one yields.
// Payloads carry only the fields the trigger reads.
const { test } = require('uvu')
const assert = require('uvu/assert')
const { mentionsGrok, readTrigger } = require('../src/trigger')

const issue = {
  number: 7,
  title: 'Add a changelog',
  body: '@grok please do this',
  html_url: 'https://github.com/o/r/issues/7',
  author_association: 'OWNER',
  user: { login: 'dev' },
}
const pullRequest = { number: 9, title: 'Fix it', body: 'Fixes it', html_url: 'https://github.com/o/r/pull/9', author_association: 'OWNER', user: { login: 'dev' } }
const sender = { login: 'dev', type: 'User' }
const comment = { body: '@grok also add tests', author_association: 'MEMBER' }

test('matches @grok as a whole mention in any case', () => {
  assert.ok(mentionsGrok('@grok fix this'))
  assert.ok(mentionsGrok('hey @Grok, fix this'))
  assert.ok(mentionsGrok('(@grok)'))
  assert.not.ok(mentionsGrok('@grok-fan hello'))
  assert.not.ok(mentionsGrok('@groking hello'))
  assert.not.ok(mentionsGrok('mail me@grok.com'))
  assert.not.ok(mentionsGrok('@x/@grokker'))
  assert.not.ok(mentionsGrok(null))
})

test('opened issue uses its title and body as the request', () => {
  const trigger = readTrigger('issues', { action: 'opened', issue, sender })
  assert.is(trigger.number, 7)
  assert.is(trigger.isPR, false)
  assert.is(trigger.request, 'Add a changelog\n\n@grok please do this')
})

test('mention in only the issue title counts', () => {
  assert.ok(readTrigger('issues', { issue: { ...issue, title: '@grok add a changelog', body: null }, sender }))
})

test('issue comment uses the comment as the request and keeps the issue as background', () => {
  const trigger = readTrigger('issue_comment', { issue, comment, sender })
  assert.is(trigger.request, '@grok also add tests')
  assert.is(trigger.subject.title, 'Add a changelog')
  assert.is(trigger.subject.trusted, true)
})

test('subject written by an outsider is marked untrusted', () => {
  const trigger = readTrigger('issue_comment', { issue: { ...issue, author_association: 'NONE' }, comment, sender })
  assert.is(trigger.subject.trusted, false)
})

test('comment on a pull request is a PR trigger', () => {
  const trigger = readTrigger('issue_comment', { issue: { ...issue, pull_request: {} }, comment, sender })
  assert.is(trigger.isPR, true)
})

test('review comment carries its code location', () => {
  const trigger = readTrigger('pull_request_review_comment', {
    pull_request: pullRequest,
    comment: { ...comment, path: 'src/a.js', line: 12, diff_hunk: '@@ -1 +1 @@' },
    sender,
  })
  assert.is(trigger.number, 9)
  assert.is(trigger.isPR, true)
  assert.equal(trigger.location, { path: 'src/a.js', line: 12, diffHunk: '@@ -1 +1 @@' })
})

test('submitted review uses the review body', () => {
  const trigger = readTrigger('pull_request_review', { pull_request: pullRequest, review: comment, sender })
  assert.is(trigger.request, '@grok also add tests')
})

test('dispatch needs no issue or mention', () => {
  const trigger = readTrigger('workflow_dispatch', { inputs: { trigger_text: 'add a changelog' }, sender })
  assert.is(trigger.number, null)
  assert.is(trigger.request, 'add a changelog')
})

test('ignores outsiders, bots and text without a mention', () => {
  const outsider = { ...comment, author_association: 'CONTRIBUTOR' }
  assert.is(readTrigger('issue_comment', { issue, comment: outsider, sender }), null)
  assert.is(readTrigger('issues', { issue: { ...issue, author_association: 'NONE' }, sender }), null)
  assert.is(readTrigger('issue_comment', { issue, comment, sender: { login: 'x[bot]', type: 'Bot' } }), null)
  assert.is(readTrigger('issue_comment', { issue, comment: { ...comment, body: 'thanks' }, sender }), null)
  assert.is(readTrigger('push', { sender }), null)
})

test.run()
