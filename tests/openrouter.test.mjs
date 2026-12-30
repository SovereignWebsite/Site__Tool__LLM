/* The module that talks to OpenRouter, against made-up answers: no network, no model, no key, no cost. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { chat, after, keyInfo, models, estimate, Fault, HOST } from '../site/v0.1.0/openrouter.mjs'

const KEY = 'sk-made-up-4821', bytes = new TextEncoder(), d = o => `data: ${JSON.stringify(o)}\n\n`, say = (content, finish_reason = null) => ({ id: 'gen-1', model: 'made/up', choices: [{ index: 0, delta: { content }, finish_reason }] }), call = (...tool_calls) => ({ choices: [{ delta: { tool_calls } }] })
const END = d({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0004 } }) + 'data: [DONE]\n\n'
/** A server. parts: strings or bytes, one after the other; an Error breaks the connection; 'wait' never comes. */
function server(parts, { status = 200, type = 'text/event-stream', headers = {} } = {}) {
    const asked = [], state = { cancelled: false }
    const fetch = async (url, how) => { asked.push({ url, ...how, body: how.body && JSON.parse(how.body) }); let i = 0
        return new Response(new ReadableStream({ async pull(c) { const p = parts[i++]; if (p === undefined) return c.close(); if (p === 'wait') return new Promise(() => {}); if (p instanceof Error) return c.error(p); c.enqueue(typeof p === 'string' ? bytes.encode(p) : p) }, cancel() { state.cancelled = true } }, { highWaterMark: 0 }), { status, headers: { 'content-type': type, ...headers } }) }
    return { fetch, asked, state }
}
const go = (s, more) => chat({ key: KEY, model: 'made/up', messages: [{ role: 'user', content: 'hi' }], fetch: s.fetch, ...more }), fails = (p, code) => assert.rejects(p, e => { assert.ok(e instanceof Fault, String(e)); assert.equal(e.code, code, e.message); return true })

test('an answer comes piece by piece, with its cost as OpenRouter reports it', async () => {
    const s = server([': OPENROUTER PROCESSING\n\n', d(say('Hel')), d(say('lo')) + END]), heard = [], a = await go(s, { onText: (p, all) => heard.push([p, all]) })
    assert.deepEqual(heard, [['Hel', 'Hel'], ['lo', 'Hello']]); assert.deepEqual({ ...a, usage: 0 }, { text: 'Hello', calls: [], finish: 'stop', usage: 0, cost: { usd: 0.0004, estimated: false }, id: 'gen-1', model: 'made/up', stopped: false, fault: null }); assert.equal(a.usage.prompt_tokens, 10)
})
test('the request: one address, the key in one header, nothing about the page, and what the caller chose', async () => {
    const s = server([END]), parts = [{ type: 'text', text: 'what is it?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }, { type: 'input_audio', input_audio: { data: 'AA', format: 'wav' } }]
    await go(s, { messages: [{ role: 'user', content: parts }], maxTokens: 50, temperature: 0, tools: [{ type: 'function', function: { name: 't' } }], more: { provider: { data_collection: 'deny' }, stream: false, model: 'other' } }); const [r] = s.asked
    assert.equal(r.url, 'https://openrouter.ai/api/v1/chat/completions'); assert.deepEqual(r.headers, { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }); assert.deepEqual([r.credentials, r.redirect, r.referrerPolicy, r.cache], ['omit', 'error', 'no-referrer', 'no-store'])
    assert.deepEqual(r.body, { provider: { data_collection: 'deny' }, model: 'made/up', messages: [{ role: 'user', content: parts }], stream: true, tools: [{ type: 'function', function: { name: 't' } }], max_tokens: 50, temperature: 0 })
})
test('cut anywhere, also inside a letter, the text is the same', async () => {
    const all = bytes.encode(d(say('Olá, ')) + d(say('São 5 € 🐦')).replaceAll('\n', '\r\n') + END); for (let i = 1; i < all.length; i++) assert.equal((await go(server([all.slice(0, i), all.slice(i)]))).text, 'Olá, São 5 € 🐦', `cut at ${i}`)
    assert.equal((await go(server([...all].map(b => Uint8Array.of(b))))).text, 'Olá, São 5 € 🐦', 'byte by byte')
})
test('the last line without its end still counts', async () => { const a = await go(server([d(say('x')), d({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.1 } }).trim()])); assert.equal(a.cost.usd, 0.1); assert.equal(a.fault, null) })
test('a stream that breaks or stops in the middle: the text that came is there, and so is the fault', async () => {
    for (const [name, end, code] of [['broken', new Error('reset'), 'cut'], ['stopped', undefined, 'cut'], ['half a line', 'data: {"choi', 'cut'], ['no JSON', 'data: {no}\n', 'answer'], ['a fault of the server', d({ error: { code: 429, message: 'slow down' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] }), 'rate'], ['finish says error', d(say('', 'error')), 'down']]) {
        const a = await go(server([d(say('Hel')), ...end === undefined ? [] : [end]])); assert.equal(a.text, 'Hel', name); assert.equal(a.fault?.code, code, name); assert.equal(a.stopped, false, name); await fails(go(server(end === undefined ? [] : [end])), code)
    }
})
test('a fault in the middle keeps the cost that came with it', async () => { const a = await go(server([d(say('x')), d({ error: { code: 502, message: 'x' }, usage: { cost: 0.2 } })])); assert.equal(a.fault.code, 'down'); assert.equal(a.cost.usd, 0.2); assert.equal(a.fault.cost.usd, 0.2)
    await assert.rejects(go(server([d({ id: 'gen-7', error: { code: 502, message: 'x' }, usage: { cost: 0.2 } })])), { code: 'down', cost: { usd: 0.2, estimated: false }, id: 'gen-7' }); await assert.rejects(go(server([JSON.stringify({ error: { code: 429, message: 'x' } })], { status: 429 })), { code: 'rate', cost: null, id: null })
})
test('tools: the pieces of each call are put together, in order, and what is no JSON is null', async () => {
    const a = await go(server([d(call({ index: 1, id: 'b', function: { name: 'two', arguments: '' } })), d(call({ index: 0, id: 'a', function: { name: 'one', arguments: '{"x":' } })), d(call({ index: 0, function: { arguments: '"é"}' } }, { index: 1, function: { arguments: '[1' } })), d(say('', 'tool_calls')), 'data: [DONE]\n']))
    assert.deepEqual(a.calls, [{ id: 'a', name: 'one', input: { x: 'é' }, raw: '{"x":"é"}' }, { id: 'b', name: 'two', input: null, raw: '[1' }])
    assert.deepEqual(after(a, ['found', { no: 'input' }]), [{ role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'one', arguments: '{"x":"é"}' } }, { id: 'b', type: 'function', function: { name: 'two', arguments: '[1' } }] }, { role: 'tool', tool_call_id: 'a', content: 'found' }, { role: 'tool', tool_call_id: 'b', content: '{"no":"input"}' }])
})
test('no call comes out of an answer that did not end well', async () => {
    const half = d(say('I look')) + d(call({ index: 0, id: 'a', function: { name: 'one', arguments: '{}' } })); for (const end of [[], [d(say('', 'length')), 'data: [DONE]\n'], [d({ error: { code: 502, message: 'x' } })], [new Error('reset')]]) assert.deepEqual((await go(server([half, ...end]))).calls, [])
    const stop = new AbortController(), p = go(server([half, 'wait']), { signal: stop.signal }); setTimeout(() => stop.abort(), 20); assert.deepEqual((await p).calls, [])
})
test('stop: before, while one waits, and in the middle; the connection is let go, and nothing comes after it', async () => {
    const gone = AbortSignal.abort(), s = server([END]); assert.equal((await go(s, { signal: gone })).stopped, true); assert.equal(s.asked.length, 0)
    const c = new AbortController(), never = { fetch: () => new Promise(() => {}) }, p = go(never, { signal: c.signal }); c.abort(); assert.equal((await p).stopped, true)
    const m = new AbortController(), t = server([d(say('Hel')) + d(say('lo')), END]), heard = [], a = await go(t, { signal: m.signal, onText: x => { heard.push(x); m.abort() } }); assert.equal(a.stopped, true); assert.equal(a.text, 'Hel'); assert.deepEqual(heard, ['Hel']); assert.equal(a.cost, null); assert.equal(t.state.cancelled, true)
})
test('a server that says nothing any more is late; one that says it is still there is not', async () => {
    await fails(go({ fetch: () => new Promise(() => {}) }, { quiet: 30 }), 'late'); const a = await go(server([d(say('Hel')), 'wait']), { quiet: 30 }); assert.equal(a.fault.code, 'late'); assert.equal(a.text, 'Hel'); assert.equal(a.stopped, false)
    const slow = async () => { let i = 0; return new Response(new ReadableStream({ async pull(c) { await new Promise(r => setTimeout(r, 25)); i++ < 5 ? c.enqueue(bytes.encode(': still here\n')) : (c.enqueue(bytes.encode(d(say('x')) + END)), c.close()) } }), { headers: { 'content-type': 'text/event-stream' } }) }; assert.equal((await go({ fetch: slow }, { quiet: 80 })).text, 'x')
})
test('each number of the server has its fault, with the seconds to wait', async () => {
    for (const [status, code] of [[400, 'request'], [401, 'key'], [402, 'credit'], [403, 'refused'], [404, 'request'], [408, 'late'], [429, 'rate'], [500, 'down'], [502, 'down'], [503, 'down'], [504, 'late']]) await fails(go(server([JSON.stringify({ error: { code: status, message: 'why' } })], { status, type: 'application/json' })), code)
    await assert.rejects(go(server(['<html>'], { status: 429, headers: { 'retry-after': '7' } })), { code: 'rate', wait: 7, status: 429 }); await fails(go({ fetch: async () => { throw new TypeError('x') } }), 'network')
})
test('an answer in one piece, though a stream was asked for', async () => { const j = o => server([JSON.stringify(o)], { type: 'application/json' }); assert.equal((await go(j({ choices: [{ message: { content: 'all' }, finish_reason: 'stop' }] }))).text, 'all'); await fails(go(j({ error: { code: 402, message: 'x' } })), 'credit'); await fails(go(server(['nonsense'], { type: 'text/html' })), 'answer') })
test('the key is in no fault and no result, also when somebody repeats it', async () => {
    const faults = [go(server([JSON.stringify({ error: { code: 401, message: `bad ${KEY}` } })], { status: 401 })), go(server([d({ error: { message: `bad ${KEY}` } })])), go({ fetch: async () => { throw new TypeError(`Bearer ${KEY}`) } }), chat({ key: `${KEY}\n`, model: 'm', messages: [{}], fetch: globalThis.fetch }), keyInfo({ key: `${KEY} é`, fetch: globalThis.fetch })]
    for (const p of faults) await assert.rejects(p, e => { assert.ok(e instanceof Fault); assert.ok(!`${e.stack}${JSON.stringify(e)}${e.cause ?? ''}`.includes(KEY), e.message); return true }); assert.ok(!JSON.stringify(await go(server([d(say('x')) + END]))).includes(KEY))
})
test('without a key, a model or messages nothing is asked', async () => { const s = server([END]); for (const [m, code] of [[{ key: undefined }, 'key'], [{ key: '' }, 'key'], [{ model: '' }, 'request'], [{ messages: [] }, 'request']]) await fails(go(s, m), code); await fails(keyInfo({ fetch: s.fetch }), 'key'); assert.equal(s.asked.length, 0) })
test('a fault of the caller is not hidden, and the connection is let go', async () => { const s = server([d(say('x')), 'wait']); await assert.rejects(go(s, { onText: () => { throw new RangeError('mine') } }), RangeError); assert.equal(s.state.cancelled, true) })
test('an answer without an end is stopped', async () => { const big = 'x'.repeat(1 << 20); await fails(go(server(Array(20).fill(big))), 'answer') })
test('what the key may do, and when it ends', async () => {
    const s = server([JSON.stringify({ data: { label: 'sk-...821', limit: 1, limit_remaining: 0.4, limit_reset: 'daily', expires_at: '2026-12-31T00:00:00Z', usage: 0.6, creator_user_id: 'x' } })], { type: 'application/json' }); assert.deepEqual(await keyInfo({ key: KEY, fetch: s.fetch }), { limit: 1, left: 0.4, resets: 'daily', ends: '2026-12-31T00:00:00Z', used: 0.6 }); assert.equal(s.asked[0].url, `${HOST}/key`)
    assert.deepEqual(await keyInfo({ key: KEY, fetch: server(['{"data":{"limit":null}}'], { type: 'application/json' }).fetch }), { limit: null, left: null, resets: null, ends: null, used: null }); await fails(keyInfo({ key: KEY, fetch: server(['{}']).fetch }), 'answer')
})
test('the models and their prices without a key, and an estimate that says it is one', async () => {
    const s = server([JSON.stringify({ data: [{ id: 'a/b', name: 'B', pricing: { prompt: '0.000002', completion: '0.00001' } }, { id: 'auto', pricing: { prompt: '-1', completion: '-1' } }, { id: 'half', pricing: { prompt: '-1', completion: '0' } }, {}] })]), m = await models({ fetch: s.fetch }); assert.deepEqual(m, [{ id: 'a/b', name: 'B', price: { prompt: 0.000002, completion: 0.00001 } }, { id: 'auto', name: 'auto', price: null }, { id: 'half', name: 'half', price: null }]); assert.deepEqual(s.asked[0].headers, {})
    const e = estimate({ prompt_tokens: 1000, completion_tokens: 100 }, m[0].price); assert.ok(Math.abs(e.usd - 0.003) < 1e-12); assert.equal(e.estimated, true); assert.equal(estimate({}, m[0].price), null); assert.equal(estimate({ prompt_tokens: 1, completion_tokens: 1 }, null), null)
})
test('the module touches no page, no storage, no log and no other address; and files.json is true', () => {
    const text = readFileSync(new URL('../site/v0.1.0/openrouter.mjs', import.meta.url), 'utf8'), code = text.replace(/\/\*[^]*?\*\//g, '').replace(/\s\/\/ .*$/gm, ''); assert.doesNotMatch(code, /\b(document|window|localStorage|sessionStorage|indexedDB|console|postMessage|dispatchEvent|eval|import)\b/); assert.deepEqual(code.match(/https?:\/\/[^'"`\s]+/g), [HOST])
    const at = new URL('../site/v0.1.0/', import.meta.url), { sha256 } = JSON.parse(readFileSync(new URL('files.json', at))); assert.deepEqual(Object.keys(sha256).sort(), readdirSync(at).filter(f => f !== 'files.json').sort()); for (const [f, h] of Object.entries(sha256)) assert.equal(createHash('sha256').update(readFileSync(new URL(f, at))).digest('hex'), h, f)
})
