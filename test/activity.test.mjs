import test from 'node:test'
import assert from 'node:assert/strict'
import { createActivity } from '../public/activity.mjs'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

test('only shows activity after 400 ms and hides it when requests finish or fail', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const states = []
  const activity = createActivity((visible, scheduling) => states.push({ visible, scheduling }))
  const quick = deferred()
  const first = activity.run(() => quick.promise)
  t.mock.timers.tick(399)
  quick.resolve('done')
  assert.equal(await first, 'done')
  t.mock.timers.tick(1)
  assert.deepEqual(states, [])

  const slow = deferred()
  const second = activity.run(() => slow.promise)
  t.mock.timers.tick(400)
  assert.deepEqual(states.at(-1), { visible: true, scheduling: false })
  slow.reject(new Error('network failed'))
  await assert.rejects(second, /network failed/)
  assert.deepEqual(states.at(-1), { visible: false, scheduling: false })
})

test('keeps activity visible for overlapping requests and background scheduling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const states = []
  const activity = createActivity((visible, scheduling) => states.push({ visible, scheduling }))
  const first = deferred()
  const second = deferred()
  const a = activity.run(() => first.promise)
  const b = activity.run(() => second.promise)
  t.mock.timers.tick(400)
  first.resolve()
  await a
  assert.equal(states.at(-1).visible, true)
  activity.setScheduling(true)
  second.resolve()
  await b
  assert.deepEqual(states.at(-1), { visible: true, scheduling: true })
  activity.setScheduling(false)
  assert.deepEqual(states.at(-1), { visible: false, scheduling: false })
})
