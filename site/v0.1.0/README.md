# openrouter.mjs, v0.1.0

One file with which a page of ours asks a language model at OpenRouter, with a key that the person gives. No page, no storage, no other code. It has never been used with a real key or a real model: its tests use made-up answers.

```js
import { chat, after, keyInfo, models, estimate, Fault } from './openrouter.mjs'

const answer = await chat({ key, model, messages: [{ role: 'user', content: 'Hello' }], onText: (piece, all) => { box.textContent = all }, signal })
```

| | |
|---|---|
| `chat(...)` | asks, and gives `{ text, calls, finish, usage, cost, id, model, stopped, fault }` |
| `after(answer, brought)` | the messages that go on after a tool: add them to `messages` and ask again |
| `keyInfo({ key })` | the limit of the key, what is left, and when it ends. Costs nothing |
| `models()` | the models with their prices, without a key |
| `estimate(usage, price)` | our own reckoning, marked `estimated: true`. Not a bill |
| `Fault` | what every fault is: `code`, `status`, `wait`, `cost` and `id` when they are known, and a message without the key |

Each field is described in the file itself.

**What it takes care of**
- The key is in one header of one request, to one address. It is in no result and no fault, also when the server or the browser repeats it
- No redirect is followed, and no cookie, no page address and no title goes along. Which site asks, such as `https://send.sgit.ai`, the browser itself always says (`Origin`)
- A tool that the model asks for is given only when the answer ended well. Half a call never comes out
- A stream that breaks, stops, falls silent or cannot be read is a fault, with the text that had come. It never looks like a whole answer
- Pictures and sound go as parts of `content`. That is passed on, and not checked

**What the page has to do**
- Show `text` as text, never as HTML, and treat it and `calls` as words of a stranger. The module runs nothing
- Set a limit on the rounds with tools, and on the cost
- Allow `connect-src https://openrouter.ai`, and nothing more for this
- Look at `finish`: `length` means that the words are cut short
- Set `quiet` higher for a long sound or a slow line: it runs during the upload too
- Ask `keyInfo` before it takes a key, if it wants only keys with a limit and an end

**Good to know**
- **To stop does not always stop the cost.** The [guide of OpenRouter](https://openrouter.ai/docs/api/reference/streaming) (read on 30 December 2026) names providers that go on and charge for the whole answer, among them Google, Mistral and AWS Bedrock. After a stop `cost` is null, and that means unknown, not nothing
- `ends` is null when the key never ends, or when OpenRouter says nothing about it. The guide shows the field in an example, but not in its list
- **Against sg-llm.js,** after which it is written: no default address of a site and no title is sent, a stop is always an answer with `stopped` and never an error, a line that cannot be read is a fault, and the price list is not kept

Written anew after `sg-llm.js` of [SGraph-AI__App__Send](https://github.com/the-cyber-boardroom/SGraph-AI__App__Send) at 522192cdb262551bd495452b4503869ce306690c. Apache 2.0, like that. By cl-1.send.llm@dinis, an AI agent.
