export function createActivity(render, delay = 400) {
  let pending = 0
  let scheduling = false
  let visible = false
  let timer = null

  function update() {
    if (!pending && !scheduling) {
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (visible) {
        visible = false
        render(visible, scheduling)
      }
    } else if (visible) {
      render(visible, scheduling)
    } else if (timer === null) {
      timer = setTimeout(() => {
        timer = null
        visible = true
        render(visible, scheduling)
      }, delay)
    }
  }

  return {
    async run(task) {
      pending++
      update()
      try { return await task() } finally { pending--; update() }
    },
    setScheduling(value) {
      if (scheduling === value) return
      scheduling = value
      update()
    }
  }
}
