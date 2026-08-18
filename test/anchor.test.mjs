import test from 'node:test'
import assert from 'node:assert/strict'
import { RL_PROMPT, PROMOTION_CUE, apply } from '../lib/index.js'

function harness({
  model = 'deepseek-v4-flash',
  agentOptionModel = model,
  defaultModel = model,
  loggedModel,
  preset = 'standard',
  presetOwnsEditor = false,
  hasShell = true,
  hasEditor = true,
} = {}) {
  const handlers = new Map()
  const globalEditor = { name: 'str_replace_editor', owner: 'bundle-global' }
  const presetEditor = { name: 'str_replace_editor', owner: 'preset' }
  const bash = { name: 'bash' }
  const pwsh = { name: 'pwsh' }

  const ctx = {
    agentDefaultModel: {
      currentSelection() {
        return { provider: 'test', model: defaultModel }
      },
    },
    tools: {
      get(name, scope) {
        if (name === 'bash') return hasShell ? bash : undefined
        if (name === 'pwsh') return hasShell ? pwsh : undefined
        if (name !== 'str_replace_editor' || !hasEditor) return undefined
        if (scope !== undefined && presetOwnsEditor) return presetEditor
        return globalEditor
      },
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
  }
  apply(ctx)

  const session = {
    id: 's1',
    header: { agentPreset: preset },
    events: [],
    requestHeader() {
      return loggedModel === undefined
        ? undefined
        : { config: { provider: 'test', model: loggedModel } }
    },
  }
  const agent = { session, options: { model: agentOptionModel } }

  const base = {
    variables: { model },
    sections: [{ name: 'persona', text: 'standard persona', order: 0 }],
    contexts: [{ text: 'runtime context' }],
    tools: [
      { name: 'bash' },
      { name: 'read' },
      { name: 'write' },
      { name: 'edit' },
      { name: 'skill' },
      { name: 'str_replace_editor' },
    ],
  }

  async function assemble() {
    return handlers.get('system-prompt/assemble')({}, { agent }, async () => structuredClone(base))
  }

  async function preStep(messages) {
    return handlers.get('agent/pre-step')(
      { agent },
      async () => ({ kind: 'enter', messages: structuredClone(messages) }),
    )
  }

  const injected = [
    { id: 'u', role: 'user', source: { kind: 'user' }, content: [] },
    { id: 'a', role: 'user', source: { kind: 'agent-instructions' }, content: [] },
    { id: 's', role: 'user', source: { kind: 'skill-catalog' }, content: [] },
  ]

  return { session, agent, base, injected, assemble, preStep }
}

test('real rc.7 order: pre-step strips bootstrap injections before first assemble', async () => {
  const h = harness()

  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u'])

  const out = await h.assemble()
  assert.deepEqual(out.sections, [{ name: 'v4-anchor-persona', text: RL_PROMPT, order: 0 }])
  assert.deepEqual(out.contexts, [])
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'str_replace_editor'])
})

test('promotion cue is present on the first promoted pre-step, before promoted assemble', async () => {
  const h = harness()

  await h.preStep(h.injected)
  await h.assemble()
  h.session.events.push({ type: 'tool/call', data: {} })

  const promotedStep = await h.preStep([
    { id: 'catalog', role: 'user', source: { kind: 'skill-catalog' }, content: [] },
  ])
  assert.equal(promotedStep.messages.length, 2)
  assert.equal(promotedStep.messages[0].id, 'catalog')
  assert.equal(promotedStep.messages[1].source.plugin, 'v4-anchor')
  assert.equal(promotedStep.messages[1].content[0].text, PROMOTION_CUE)

  const promoted = await h.assemble()
  assert.deepEqual(promoted.sections, h.base.sections)
  assert.deepEqual(promoted.contexts, h.base.contexts)
  assert.deepEqual(promoted.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])

  const second = await h.preStep([])
  assert.equal(second.messages.length, 0)
})

test('blank-session picker/default selection wins over stale agent.options in pre-step', async () => {
  const h = harness({
    model: 'deepseek-v4-flash',
    agentOptionModel: 'gpt-5.6-sol',
    defaultModel: 'deepseek-v4-flash',
  })
  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u'])
})

test('non-V4 current selection is a true pre-step no-op even if agent.options says V4', async () => {
  const h = harness({
    model: 'gpt-5.6-sol',
    agentOptionModel: 'deepseek-v4-flash',
    defaultModel: 'gpt-5.6-sol',
  })
  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u', 'a', 's'])
})

test('logged request/header model wins for resumed/nonblank sessions', async () => {
  const h = harness({
    model: 'deepseek-v4-pro',
    agentOptionModel: 'gpt-5.6-sol',
    defaultModel: 'gpt-5.6-sol',
    loggedModel: 'deepseek-v4-pro',
  })
  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u'])
})

test('bootstrap suppression fails open when exact two-tool surface is unavailable', async () => {
  const h = harness({ hasEditor: false })
  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u', 'a', 's'])
})

test('a preset-owned str_replace_editor is preserved on non-target presets', async () => {
  const h = harness({
    model: 'gpt-5.6-sol',
    defaultModel: 'gpt-5.6-sol',
    preset: 'minimal',
    presetOwnsEditor: true,
  })
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.contexts, h.base.contexts)
  assert.deepEqual(out.tools.map((t) => t.name), h.base.tools.map((t) => t.name))
})

test('non-DeepSeek models containing v4 are not anchored or filtered', async () => {
  const h = harness({ model: 'claude-v4', defaultModel: 'claude-v4' })
  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u', 'a', 's'])
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.contexts, h.base.contexts)
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])
})

test('subagents are not anchored or filtered', async () => {
  const h = harness()
  h.session.header.origin = 'subagent'
  h.session.header.parentSession = 'parent'
  const decision = await h.preStep(h.injected)
  assert.deepEqual(decision.messages.map((m) => m.id), ['u', 'a', 's'])
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])
})
