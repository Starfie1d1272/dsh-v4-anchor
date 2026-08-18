/**
 * dsh-v4-anchor
 *
 * Narrow scope on purpose:
 *   1) Standard + DeepSeek V4 + top-level sessions only.
 *   2) Before the first durable tool/call, expose the RL-shaped bootstrap:
 *        system = "You are a helpful software engineer assistant."
 *        tools  = shell + str_replace_editor
 *      and suppress auto-injected AGENTS.md / Skill catalog messages.
 *   3) After the first durable tool/call, restore the original Standard
 *      prompt/tool/context surface and inject ONE capability re-routing cue.
 *
 * No task classifier, no persistent guidance, no router modes.
 */

export const name = 'v4-anchor'
export const inject = ['systemPrompt', 'tools']

export const RL_PROMPT = 'You are a helpful software engineer assistant.'

export const PROMOTION_CUE =
  'Capability promotion has occurred. New tools and Skills may now be available that were not visible on the previous request. ' +
  "Before continuing the current task, re-evaluate the user's active request against the newly available Skill catalog. " +
  'If a matching specialist Skill exists, load it before further task actions. Do not rely on capability assumptions formed during bootstrap.'

const SUPPRESSED_BOOTSTRAP_SOURCES = new Set(['agent-instructions', 'skill-catalog'])
const EXTRA_EDITOR = 'str_replace_editor'

function hasToolCall(session) {
  return session?.events?.some((event) => event.type === 'tool/call') === true
}

function selectedModel(assembled, agent) {
  return String(assembled?.variables?.model ?? agent?.options?.model ?? '')
}

function isTargetSession(agent, model) {
  const header = agent?.session?.header
  if (header?.agentPreset !== 'standard') return false
  if (header?.origin === 'subagent' || header?.parentSession !== undefined) return false
  return /deepseek.*v4/i.test(model)
}

/**
 * Hide only the global editor added by this bundle.
 *
 * A preset such as official `minimal` may already own a nearer
 * `str_replace_editor` registration. In that case the agent-scoped lookup
 * differs from the global lookup and must be preserved.
 */
function withoutExtraEditor(ctx, agent, assembled) {
  if (!Array.isArray(assembled?.tools)) return assembled

  const globalEditor = ctx.tools.get(EXTRA_EDITOR)
  const effectiveEditor = agent === undefined
    ? globalEditor
    : ctx.tools.get(EXTRA_EDITOR, agent)

  // No bundle/global editor is visible, or this agent resolves a nearer
  // preset-scoped editor: do not touch its tool catalog.
  if (globalEditor === undefined || effectiveEditor !== globalEditor) return assembled

  const tools = assembled.tools.filter((tool) => tool?.name !== EXTRA_EDITOR)
  return tools.length === assembled.tools.length ? assembled : { ...assembled, tools }
}

function bootstrapSurface(assembled) {
  const tools = Array.isArray(assembled?.tools) ? assembled.tools : []
  const byName = new Map(tools.map((tool) => [tool?.name, tool]))
  const shell = byName.get('bash') ?? byName.get('pwsh')
  const editor = byName.get(EXTRA_EDITOR)
  if (shell === undefined || editor === undefined) return null

  return {
    ...assembled,
    sections: [{ name: 'v4-anchor-persona', text: RL_PROMPT, order: 0 }],
    contexts: [],
    tools: [shell, editor],
  }
}

function promotionMessage() {
  return {
    id: `v4-anchor-promotion-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role: 'user',
    source: { kind: 'plugin', plugin: name },
    content: [{ type: 'text', text: PROMOTION_CUE }],
  }
}

export function apply(ctx) {
  // Sessions for which we actually managed to install the exact two-tool
  // bootstrap. If the required shell/editor is unavailable we fail open.
  const anchored = new Set()
  const promotionCuePending = new Set()
  const promoted = new Set()

  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembled = await next()
    const agent = context?.agent
    if (agent === undefined) return withoutExtraEditor(ctx, agent, assembled)

    const session = agent.session
    const sessionId = session?.id
    if (sessionId === undefined) return withoutExtraEditor(ctx, agent, assembled)

    const model = selectedModel(assembled, agent)
    if (!isTargetSession(agent, model)) {
      anchored.delete(sessionId)
      promotionCuePending.delete(sessionId)
      promoted.delete(sessionId)
      return withoutExtraEditor(ctx, agent, assembled)
    }

    if (hasToolCall(session)) {
      if (anchored.has(sessionId) && !promoted.has(sessionId)) {
        promoted.add(sessionId)
        promotionCuePending.add(sessionId)
      }
      // Restore the original Standard surface. Hide only the global editor
      // contributed by this bundle; preserve any nearer preset-owned editor.
      return withoutExtraEditor(ctx, agent, assembled)
    }

    const bootstrap = bootstrapSurface(assembled)
    if (bootstrap === null) {
      anchored.delete(sessionId)
      return withoutExtraEditor(ctx, agent, assembled)
    }

    anchored.add(sessionId)
    return bootstrap
  })

  // Outer pre-step transform: let DSH's AGENTS.md/Skill listeners run first,
  // then strip their auto-injected messages only while bootstrap is active.
  // After promotion they flow normally, and the first promoted request gets
  // one explicit re-routing cue to counter stale bootstrap capability beliefs.
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision?.kind === 'reject') return decision

    const session = agent?.session
    const sessionId = session?.id
    if (sessionId === undefined || !anchored.has(sessionId) || !Array.isArray(decision?.messages)) {
      return decision
    }

    if (!hasToolCall(session)) {
      const messages = decision.messages.filter(
        (message) => !SUPPRESSED_BOOTSTRAP_SOURCES.has(message?.source?.kind),
      )
      return messages.length === decision.messages.length
        ? decision
        : { ...decision, messages }
    }

    if (promotionCuePending.delete(sessionId)) {
      return { ...decision, messages: [...decision.messages, promotionMessage()] }
    }

    return decision
  }, { prepend: true })
}

// Small pure helpers exported only for zero-token unit tests.
export const __test = {
  hasToolCall,
  selectedModel,
  isTargetSession,
  withoutExtraEditor,
  bootstrapSurface,
}
