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
export const inject = ['systemPrompt', 'tools', 'agentDefaultModel']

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

/**
 * Resolve the model expected for the next pre-step using the same public tiers
 * that rc.7 Web uses outside its private per-session picker ref:
 *   logged request/header -> live default model -> agent creation option.
 *
 * Web session.selectModel also saves the accepted selection as the live
 * default, so blank sessions observe picker changes before their first request
 * under normal rc.7 operation.
 */
function preStepModel(ctx, agent) {
  const logged = agent?.session?.requestHeader?.()?.config?.model
  if (logged !== undefined) return String(logged)
  const current = ctx.agentDefaultModel?.currentSelection?.()
  return String(current?.model ?? agent?.options?.model ?? '')
}

function isTargetSession(agent, model) {
  const header = agent?.session?.header
  if (header?.agentPreset !== 'standard') return false
  if (header?.origin === 'subagent' || header?.parentSession !== undefined) return false
  return /deepseek.*v4/i.test(model)
}

function canBootstrap(ctx, agent) {
  const shell = ctx.tools.get('bash', agent) ?? ctx.tools.get('pwsh', agent)
  const editor = ctx.tools.get(EXTRA_EDITOR, agent)
  return shell !== undefined && editor !== undefined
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
  const anchored = new Set()
  const promoted = new Set()

  // agent/pre-step runs BEFORE system-prompt/assemble in rc.7. Therefore the
  // clean-bootstrap message filter must decide eligibility here rather than
  // waiting for assembly to mark the session as anchored.
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision?.kind === 'reject' || !Array.isArray(decision?.messages)) return decision

    const session = agent?.session
    const sessionId = session?.id
    if (sessionId === undefined) return decision

    const model = preStepModel(ctx, agent)
    if (!isTargetSession(agent, model)) {
      anchored.delete(sessionId)
      promoted.delete(sessionId)
      return decision
    }

    if (!hasToolCall(session)) {
      // If the measured two-tool surface cannot exist, fail open: do not hide
      // AGENTS.md/Skills only to discover later that bootstrap is impossible.
      if (!canBootstrap(ctx, agent)) return decision
      const messages = decision.messages.filter(
        (message) => !SUPPRESSED_BOOTSTRAP_SOURCES.has(message?.source?.kind),
      )
      return messages.length === decision.messages.length
        ? decision
        : { ...decision, messages }
    }

    // This pre-step is the first request boundary after capability promotion.
    // anchored proves this session actually ran our bootstrap; emit the cue
    // immediately here, before the promoted request is assembled.
    if (anchored.has(sessionId) && !promoted.has(sessionId)) {
      promoted.add(sessionId)
      return { ...decision, messages: [...decision.messages, promotionMessage()] }
    }

    return decision
  }, { prepend: true })

  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembled = await next()
    const agent = context?.agent
    if (agent === undefined) return withoutExtraEditor(ctx, agent, assembled)

    const session = agent.session
    const sessionId = session?.id
    if (sessionId === undefined) return withoutExtraEditor(ctx, agent, assembled)

    // Assembly is the authoritative model-selection boundary in rc.7.
    const model = selectedModel(assembled, agent)
    if (!isTargetSession(agent, model)) {
      anchored.delete(sessionId)
      promoted.delete(sessionId)
      return withoutExtraEditor(ctx, agent, assembled)
    }

    if (hasToolCall(session)) {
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
}

export const __test = {
  hasToolCall,
  selectedModel,
  preStepModel,
  isTargetSession,
  canBootstrap,
  withoutExtraEditor,
  bootstrapSurface,
}
