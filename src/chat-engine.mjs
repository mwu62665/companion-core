import { assembleContext } from './assembler.mjs';
import { executeCerebellumAction, getBrainToolsForChannel } from './cerebellum.mjs';
import { enqueueForemanTask } from './dispatcher.mjs';
import { recordReflexion } from './learning-feedback.mjs';
import { recordTokenUsage } from './model-router.mjs';
import { checkOutboundGate } from './outbound-gate.mjs';
import { getPersona } from './persona-registry.mjs';

const EXTERNAL_CHANNELS = new Set(['group', 'public', 'stranger', 'external']);

export function getMaxHopsForChannel(channel = 'companion') {
  const ch = String(channel || 'companion').toLowerCase();
  if (EXTERNAL_CHANNELS.has(ch)) return 2;
  if (ch === 'wakeup' || ch === 'planning' || ch === 'reflection') return 5;
  return 3;
}

/**
 * N1 Primary Brain + Dual Native Signals (`ask_cerebellum` + `dispatch_foreman`)
 *   - Channel-tiered hop limits (2 external / 3 private / 5 autonomous wakeup)
 *   - Same-turn duplicate tool-call deduplication
 *   - 0ms Outbound Safety Gate with max 1 rewrite + automatic Reflexion mistake logging
 *   - Token usage accounting into exploration quota (owner_vip exempt from throttling)
 */
export async function runChatTurn(
  db,
  llmClient,
  {
    personaId,
    userMessage,
    channel = 'companion',
    privacyScope = 'daily',
    peerId = 'owner',
    wakeNote = '',
    persistUserMessage = true,
  },
) {
  const persona = getPersona(db, personaId);
  if (!persona || persona.status !== 'active') {
    throw new Error(`Active persona "${personaId}" not found`);
  }

  const isExternal = EXTERNAL_CHANNELS.has(String(channel || '').toLowerCase());
  const safeScope = privacyScope === 'intimate' && !isExternal ? 'intimate' : 'daily';
  const lane = channel === 'companion' && peerId === 'owner' ? 'owner_vip' : 'autonomous';

  const assembled = assembleContext(db, {
    persona,
    channel,
    privacyScope: safeScope,
    peerId,
    userMessage,
    wakeNote,
  });

  if (persistUserMessage && userMessage) {
    db.insertMessage({
      personaId: persona.id,
      channel,
      privacyScope: safeScope,
      peerId,
      role: 'user',
      content: String(userMessage),
    });
  }

  const tools = getBrainToolsForChannel(channel);
  const maxHops = getMaxHopsForChannel(channel);
  const messages = [...assembled.messages];
  const seenCalls = new Set();
  const toolTrace = [];
  const writeActions = [];

  let finalReply = '';
  let hops = 0;
  let totalTokens = 0;

  while (hops <= maxHops) {
    const res = await llmClient.chat({
      tier: 'n1',
      messages,
      tools: hops < maxHops ? tools : null,
      modelOverride: persona.modelOverride?.n1 || null,
    });
    if (res.usage?.total_tokens) totalTokens += Number(res.usage.total_tokens) || 0;

    if (!res.toolCalls || res.toolCalls.length === 0 || hops >= maxHops) {
      finalReply = res.content || '';
      break;
    }

    messages.push({
      role: 'assistant',
      content: res.content || '',
      tool_calls: res.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments || {}) },
      })),
    });

    for (const tc of res.toolCalls) {
      const sig = `${tc.name}:${JSON.stringify(tc.arguments || {})}`;
      let toolResult;
      if (seenCalls.has(sig)) {
        toolResult = { ok: false, error: 'Duplicate query in the same turn; reuse previous result and answer directly.' };
      } else {
        seenCalls.add(sig);
        if (tc.name === 'dispatch_foreman') {
          try {
            const task = enqueueForemanTask(db, {
              personaId: persona.id,
              channel,
              lane,
              mode: tc.arguments?.mode || 'business',
              title: tc.arguments?.title || '',
              instruction: tc.arguments?.instruction || '',
              goalId: tc.arguments?.goal_id || '',
              targetPaths: tc.arguments?.target_paths || [],
              priority: tc.arguments?.priority || 'normal',
            });
            toolResult = { ok: true, data: task };
            writeActions.push('dispatch_foreman');
          } catch (err) {
            toolResult = { ok: false, error: err.message };
          }
        } else {
          toolResult = await executeCerebellumAction(db, {
            persona,
            channel,
            privacyScope: safeScope,
            args: tc.arguments || {},
          });
          if (toolResult.ok && toolResult.writeAction) {
            writeActions.push(toolResult.writeAction);
          }
        }
      }
      toolTrace.push({ name: tc.name, args: tc.arguments, ok: toolResult.ok });
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolResult),
      });
    }
    hops++;
  }

  // 0ms Outbound Safety Gate (max 1 rewrite + auto Reflexion logging)
  let gate = checkOutboundGate(finalReply, { channel, retryCount: 0, db });
  if (!gate.allowed && gate.action === 'rewrite') {
    try {
      recordReflexion(db, {
        personaId: persona.id,
        channel,
        triggerCode: gate.violations[0]?.code || 'outbound_gate',
        mistake: gate.violations.map((v) => v.label).join('; '),
        correction: 'Keep replies clean of secrets, internal function names, architecture terms, and PII.',
        severity: 'high',
      });
    } catch {
      // non-fatal
    }
    messages.push({ role: 'assistant', content: finalReply });
    messages.push({
      role: 'user',
      content: `[SYSTEM SAFETY REWRITE] Your previous draft triggered outbound safety checks:\n${gate.rewriteInstruction}\nRewrite naturally without violating any rule.`,
    });
    const retryRes = await llmClient.chat({
      tier: 'n1',
      messages,
      tools: null,
      modelOverride: persona.modelOverride?.n1 || null,
    });
    if (retryRes.usage?.total_tokens) totalTokens += Number(retryRes.usage.total_tokens) || 0;
    finalReply = retryRes.content || '';
    gate = checkOutboundGate(finalReply, { channel, retryCount: 1, db });
  }

  if (totalTokens > 0) {
    recordTokenUsage(db, { tokens: totalTokens, lane });
  }

  let blocked = false;
  if (!gate.allowed) {
    blocked = true;
    finalReply = '';
  } else if (finalReply) {
    db.insertMessage({
      personaId: persona.id,
      channel,
      privacyScope: safeScope,
      peerId,
      role: 'assistant',
      content: finalReply,
      meta: { hops, toolCalls: toolTrace.length },
    });
  }

  return {
    ok: !blocked,
    blocked,
    reply: finalReply,
    personaId: persona.id,
    channel,
    privacyScope: safeScope,
    hops,
    toolTrace,
    writeActions,
    gateViolations: gate.violations,
  };
}
