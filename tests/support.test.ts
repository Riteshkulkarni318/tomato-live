import { describe, expect, it } from 'vitest';
import { chatCompletionsUrl, rulesAnswer, toolResultMessages } from '../src/modules/support/service.js';

describe('support provider compatibility', () => {
  it('keeps the rules fallback and formats Groq-compatible tool calls', () => {
    expect(rulesAnswer({ status: 'READY', delay_reason: 'RIDER_SEARCH' })).toBe('We are finding an available rider.');
    expect(chatCompletionsUrl('https://api.groq.com/openai/v1')).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(toolResultMessages([{ id: 'call-1', function: { name: 'get_order_status' } }], { status: 'READY', delay_reason: 'RIDER_SEARCH' })[0]).toMatchObject({ role: 'tool', tool_call_id: 'call-1', name: 'get_order_status' });
  });
});
