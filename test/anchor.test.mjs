import test from 'node:test'
import assert from 'node:assert/strict'
import { RL_PROMPT, PROMOTION_CUE, apply } from '../lib/index.js'

function harness({
  model = 'deepseek-v4-flash',
  preset = 'standard',
  presetOwnsEditor = false,
} = {}) {
  const handlers = new Map()
  const globalEditor = { name: 'str_replace_editor', owner: 'bundle-global' }
  const presetEditor = { name: 'str_replace_editor', owner: 'preset' }

  const ctx = {
    tools: {
      get(name, scope) {
        if (name !== 'str_replace_editor') return undefined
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
  }
  const agent = { session, options: { model } }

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

  return { session, base, assemble, preStep }
}

test('V4 Standard bootstrap is exact RL prompt + shell/editor and no contexts', async () => {
  const h = harness()
  const out = await h.assemble()
  assert.deepEqual(out.sections, [{ name: 'v4-anchor-persona', text: RL_PROMPT, order: 0 }])
  assert.deepEqual(out.contexts, [])
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'str_replace_editor'])
})

test('bootstrap strips auto AGENTS.md and Skill catalog injections', async () => {
  const h = harness()
  await h.assemble()
  const decision = await h.preStep([
    { id: 'u', role: 'user', source: { kind: 'user' }, content: [] },
    { id: 'a', role: 'user', source: { kind: 'agent-instructions' }, content: [] },
    { id: 's', role: 'user', source: { kind: 'skill-catalog' }, content: [] },
  ])
  assert.deepEqual(decision.messages.map((m) => m.id), ['u'])
})

test('promotion restores Standard surface and emits one re-routing cue', async () => {
  const h = harness()
  await h.assemble()
  h.session.events.push({ type: 'tool/call', data: {} })

  const promoted = await h.assemble()
  assert.deepEqual(promoted.sections, h.base.sections)
  assert.deepEqual(promoted.contexts, h.base.contexts)
  assert.deepEqual(promoted.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])

  const first = await h.preStep([
    { id: 'catalog', role: 'user', source: { kind: 'skill-catalog' }, content: [] },
  ])
  assert.equal(first.messages.length, 2)
  assert.equal(first.messages[0].id, 'catalog')
  assert.equal(first.messages[1].source.plugin, 'v4-anchor')
  assert.equal(first.messages[1].content[0].text, PROMOTION_CUE)

  const second = await h.preStep([])
  assert.equal(second.messages.length, 0)
})

test('non-V4 Standard hides only the bundle-global editor', async () => {
  const h = harness({ model: 'gpt-5.6-sol' })
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.contexts, h.base.contexts)
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])
})

test('a preset-owned str_replace_editor is preserved on non-target presets', async () => {
  const h = harness({
    model: 'gpt-5.6-sol',
    preset: 'minimal',
    presetOwnsEditor: true,
  })
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.contexts, h.base.contexts)
  assert.deepEqual(out.tools.map((t) => t.name), h.base.tools.map((t) => t.name))
})

test('non-DeepSeek models containing v4 are not anchored', async () => {
  const h = harness({ model: 'claude-v4' })
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.contexts, h.base.contexts)
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])
})

test('subagents are not anchored', async () => {
  const h = harness()
  h.session.header.origin = 'subagent'
  h.session.header.parentSession = 'parent'
  const out = await h.assemble()
  assert.deepEqual(out.sections, h.base.sections)
  assert.deepEqual(out.tools.map((t) => t.name), ['bash', 'read', 'write', 'edit', 'skill'])
})
