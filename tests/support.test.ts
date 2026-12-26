import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { answerSupport, chatCompletionsUrl, rulesAnswer, toolResultMessages } from '../src/modules/support/service.js';

const config = { DATABASE_URL: 'postgresql://dev:dev@localhost/dev', REDIS_URL: 'redis://localhost:6379', JWT_SECRET: 'a-very-long-test-secret-that-is-at-least-32-characters', WEBHOOK_SECRET: 'whsec_test', ENABLE_EVAL: 'true' as const, PORT: 3000, NODE_ENV: 'test' as const, DEMO_ADMIN_PASSWORD: 'demo-password', DEMO_CUSTOMER_PASSWORD: 'demo-password', DEMO_RESTAURANT_PASSWORD: 'demo-password', DEMO_RIDER_PASSWORD: 'demo-password', LLM_BASE_URL: 'https://api.groq.com/openai/v1', LLM_API_KEY: 'test-key', LLM_MODEL: 'openai/gpt-oss-120b' };

describe('support provider compatibility', () => {
  it('keeps the rules fallback and formats Groq-compatible tool calls', () => {
    expect(rulesAnswer({ status: 'READY', delay_reason: 'RIDER_SEARCH' })).toBe('We are finding an available rider.');
    expect(chatCompletionsUrl('https://api.groq.com/openai/v1')).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(toolResultMessages([{ id: 'call-1', function: { name: 'get_order_status' } }], { status: 'READY', delay_reason: 'RIDER_SEARCH' })[0]).toMatchObject({ role: 'tool', tool_call_id: 'call-1', name: 'get_order_status' });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('calls the configured provider and completes its named tool call', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'Your order is ready.' } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const db = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'order-1', customer_id: 'customer-1', restaurant_id: 'restaurant-1', rider_id: null, status: 'READY', delay_reason: 'RIDER_SEARCH' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) } as unknown as Pool;
    const result = await answerSupport(db, config, { sub: 'customer-1', role: 'customer' }, { question: 'Where is it?', orderId: 'order-1' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(result.source).toBe('llm');
  });

  it('uses the customer’s latest order when order_id is omitted', async () => {
    const db = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'latest-order', customer_id: 'customer-1', restaurant_id: 'restaurant-1', rider_id: null, status: 'READY', delay_reason: 'RIDER_SEARCH' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) } as unknown as Pool;
    const result = await answerSupport(db, { ...config, LLM_BASE_URL: '', LLM_API_KEY: undefined, LLM_MODEL: undefined }, { sub: 'customer-1', role: 'customer' }, { question: 'Where is it?' });
    expect((db.query as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toContain('WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1');
    expect(result.order_id).toBe('latest-order');
  });
});
