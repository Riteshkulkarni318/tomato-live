import type { Pool } from 'pg';
import type { Config } from '../../lib/config.js';
import { AppError } from '../../lib/errors.js';
import type { Role } from '../auth/service.js';

type OrderFacts = { id: string; customer_id: string; restaurant_id: string; rider_id: string | null; status: string; delay_reason: string };
type Actor = { sub: string; role: Role };
type Logger = { warn: (obj: Record<string, unknown>, message: string) => void };
type ToolCall = { id: string; type?: string; function: { name: string; arguments?: string } };

class ProviderError extends Error {
  constructor(readonly status: number | null, message: string) { super(message); }
}

export function chatCompletionsUrl(baseUrl: string) { return `${baseUrl.replace(/\/$/, '')}/chat/completions`; }
export function toolResultMessages(calls: ToolCall[], facts: Pick<OrderFacts, 'status' | 'delay_reason'>) {
  return calls.map((call) => ({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: JSON.stringify(call.function.name === 'get_order_status' ? { status: facts.status, delay_reason: facts.delay_reason } : { error: 'Tool unavailable' }) }));
}

export function rulesAnswer(facts: Pick<OrderFacts, 'status' | 'delay_reason'>): string {
  if (facts.status === 'DELIVERED') return 'This order has been delivered.';
  if (facts.status === 'CANCELLED') return 'This order has been cancelled.';
  const reasons: Record<string, string> = { PAYMENT_PENDING: 'We are waiting for payment confirmation.', RESTAURANT_PREPARING: 'The restaurant is preparing your order.', RIDER_SEARCH: 'We are finding an available rider.', ON_ROUTE: 'Your rider is on the way.' };
  return reasons[facts.delay_reason] ?? `Your order is currently ${facts.status.toLowerCase()}.`;
}

async function orderFacts(db: Pool, orderId: string, actor: Actor): Promise<OrderFacts> {
  const result = await db.query<OrderFacts>('SELECT id, customer_id, restaurant_id, rider_id, status, delay_reason FROM orders WHERE id=$1', [orderId]);
  const order = result.rows[0];
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (actor.role !== 'admin' && ![order.customer_id, order.restaurant_id, order.rider_id].includes(actor.sub)) throw new AppError(403, 'FORBIDDEN', 'You do not have access to this order');
  return order;
}

async function latestCustomerOrder(db: Pool, customerId: string): Promise<OrderFacts | undefined> {
  const result = await db.query<OrderFacts>('SELECT id, customer_id, restaurant_id, rider_id, status, delay_reason FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1', [customerId]);
  return result.rows[0];
}

async function llmAnswer(config: { baseUrl: string; apiKey: string; model: string }, facts: OrderFacts, question: string): Promise<string | undefined> {
  const baseUrl = config.baseUrl;
  const tool = { type: 'function', function: { name: 'get_order_status', description: 'Read the current authorised order status and delay reason.', parameters: { type: 'object', properties: {}, additionalProperties: false } } };
  const request = async (messages: unknown[], withTools: boolean) => {
    const response = await fetch(chatCompletionsUrl(baseUrl), { method: 'POST', headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(8_000), body: JSON.stringify({ model: config.model, messages, ...(withTools ? { tools: [tool], tool_choice: 'auto' } : {}), temperature: 0 }) });
    if (!response.ok) {
      const body = await response.text();
      let message = body;
      try { message = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? body; } catch { /* retain text body */ }
      throw new ProviderError(response.status, message.slice(0, 200));
    }
    return response;
  };
  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: 'Answer briefly and only from tool data. Do not invent delivery times.' }, { role: 'user', content: question }];
  const first = await request(messages, true);
  const choice = (await first.json() as { choices?: Array<{ message?: { content?: string; tool_calls?: ToolCall[] } }> }).choices?.[0]?.message;
  if (!choice) throw new Error('LLM response missing choice');
  if (!choice.tool_calls?.length) return choice.content?.trim() || undefined;
  messages.push({ role: 'assistant', content: choice.content ?? '', tool_calls: choice.tool_calls });
  messages.push(...toolResultMessages(choice.tool_calls, facts));
  const final = await request(messages, false);
  return ((await final.json() as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content?.trim()) || undefined;
}

export async function answerSupport(db: Pool, config: Config, actor: Actor, input: { question: string; orderId?: string }, logger?: Logger) {
  const facts = input.orderId ? await orderFacts(db, input.orderId, actor) : actor.role === 'customer' ? await latestCustomerOrder(db, actor.sub) : undefined;
  let answer = facts ? rulesAnswer(facts) : actor.role === 'customer' && !input.orderId ? 'You have no orders yet.' : 'Please include an order ID so I can check its status.';
  let source = 'rules'; let toolsUsed: string[] = [];
  if (!facts) logger?.warn({ fallback_reason: actor.role === 'customer' && !input.orderId ? 'no_customer_orders' : 'missing_order_id' }, 'Support used rules fallback');
  else if (!config.LLM_BASE_URL || !config.LLM_API_KEY || !config.LLM_MODEL) logger?.warn({ fallback_reason: 'llm_config_missing', llm_base_url_set: Boolean(config.LLM_BASE_URL), llm_api_key_set: Boolean(config.LLM_API_KEY), llm_model_set: Boolean(config.LLM_MODEL) }, 'Support used rules fallback');
  else try {
    const generated = await llmAnswer({ baseUrl: config.LLM_BASE_URL, apiKey: config.LLM_API_KEY, model: config.LLM_MODEL }, facts, input.question);
    if (generated) { answer = generated; source = 'llm'; toolsUsed = ['get_order_status']; }
    else logger?.warn({ fallback_reason: 'llm_empty_response' }, 'Support used rules fallback');
  } catch (error) { logger?.warn({ fallback_reason: 'llm_provider_error', provider_status: error instanceof ProviderError ? error.status : null, provider_error: error instanceof Error ? error.message.slice(0, 200) : 'Unknown provider error' }, 'Support used rules fallback'); }
  await db.query('INSERT INTO support_requests(actor_id, order_id, question, answer, source, tools_used) VALUES($1,$2,$3,$4,$5,$6)', [actor.sub, facts?.id ?? null, input.question, answer, source, JSON.stringify(toolsUsed)]);
  return { answer, source, tools_used: toolsUsed, ...(facts ? { order_id: facts.id, delay_reason: facts.delay_reason } : {}) };
}
