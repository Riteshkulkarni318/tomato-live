import type { Pool } from 'pg';
import type { Config } from '../../lib/config.js';
import { AppError } from '../../lib/errors.js';
import type { Role } from '../auth/service.js';

type OrderFacts = { id: string; customer_id: string; restaurant_id: string; rider_id: string | null; status: string; delay_reason: string };
type Actor = { sub: string; role: Role };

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

async function llmAnswer(config: Config, facts: OrderFacts, question: string): Promise<string | undefined> {
  if (!config.LLM_BASE_URL || !config.LLM_API_KEY || !config.LLM_MODEL) return undefined;
  const baseUrl = config.LLM_BASE_URL;
  const tool = { type: 'function', function: { name: 'get_order_status', description: 'Read the current authorised order status and delay reason.', parameters: { type: 'object', properties: {}, additionalProperties: false } } };
  const request = async (messages: unknown[]) => fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${config.LLM_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: config.LLM_MODEL, messages, tools: [tool], tool_choice: 'auto', temperature: 0 }) });
  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: 'Answer briefly and only from tool data. Do not invent delivery times.' }, { role: 'user', content: question }];
  const first = await request(messages);
  if (!first.ok) throw new Error('LLM request failed');
  const choice = (await first.json() as { choices?: Array<{ message?: { content?: string; tool_calls?: Array<{ id: string; function: { name: string } }> } }> }).choices?.[0]?.message;
  if (!choice) throw new Error('LLM response missing choice');
  if (!choice.tool_calls?.length) return choice.content?.trim() || undefined;
  messages.push({ role: 'assistant', content: choice.content ?? '', tool_calls: choice.tool_calls });
  for (const call of choice.tool_calls) if (call.function.name === 'get_order_status') messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ status: facts.status, delay_reason: facts.delay_reason }) });
  const final = await request(messages);
  if (!final.ok) throw new Error('LLM follow-up failed');
  return ((await final.json() as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content?.trim()) || undefined;
}

export async function answerSupport(db: Pool, config: Config, actor: Actor, input: { question: string; orderId?: string }) {
  const facts = input.orderId ? await orderFacts(db, input.orderId, actor) : undefined;
  let answer = facts ? rulesAnswer(facts) : 'Please include an order ID so I can check its status.';
  let source = 'rules'; let toolsUsed: string[] = [];
  if (facts) try { const generated = await llmAnswer(config, facts, input.question); if (generated) { answer = generated; source = 'llm'; toolsUsed = ['get_order_status']; } } catch { /* deterministic rules response remains available */ }
  await db.query('INSERT INTO support_requests(actor_id, order_id, question, answer, source, tools_used) VALUES($1,$2,$3,$4,$5,$6)', [actor.sub, facts?.id ?? null, input.question, answer, source, JSON.stringify(toolsUsed)]);
  return { answer, source, tools_used: toolsUsed, ...(facts ? { order_id: facts.id, delay_reason: facts.delay_reason } : {}) };
}
