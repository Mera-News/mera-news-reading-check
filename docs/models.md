# A decision model (optional)

[Back to the README](../README.md)

Some judgements need reading an overlay or a wall: what kind of box it is, which button closes it, what stopped the reader. Built-in rules make them first. A decision model is asked only when the rules are not certain, and it can only pick from the options it is given. With no model, the report still works and marks those judgements low confidence. When a model is set and does not answer, the visit is an error and gets no score.

A hosted decisions API:

```
export DECISIONS_URL=https://openrouter.ai/api/alpha/decisions
export DECISIONS_MODEL=<model id>
export DECISIONS_API_KEY=<key>
```

A local model:

```
llama-server -hf ggml-org/Kev-4B-GGUF -c 4096 -np 1 --port 8090
export DECISIONS_URL=http://127.0.0.1:8090/v1/systemone
```

Set `DECISIONS_IMAGES=1` if the model reads images. A page that reserves text and data mining rights is never sent to any model.

## Models

The tool asks six questions, each under a key. Four are asked about a box that covers the article:

| Key | Question |
|---|---|
| `kind` | What kind of box is it: consent, newsletter, paywall, app prompt, notification, ad, ad gate, age gate or other. |
| `has_reject` | Does the box offer, on this screen, a way to refuse or to go on without accepting. |
| `button` | Which control gets the reader back to the article without accepting, paying, signing up or watching an ad. |
| `proceed` | Which control makes the box go away when it offers no refusal. |

Two are asked at the end of the article:

| Key | Question |
|---|---|
| `level` | Does the block after the text stop the reader, and how: none, metered, sign-up, lead-in or hard wall. |
| `end_unclear` | How clear it is where the article ends, from 0 to 4. |

Two endpoints can answer them. The decisions endpoint (`DECISIONS_URL`, above) returns a probability with each answer. The chat endpoint is any OpenAI-compatible chat completions API; it is asked for a confidence from 0 to 1 with each answer, and an answer that comes without one is taken at 0.6.

| Variable | What it does |
|---|---|
| `DECISIONS_URL`, `DECISIONS_MODEL`, `DECISIONS_API_KEY` | The decisions endpoint, its model and its key. A refused key (401, or a 403 that a plain question gets too) or an account with no credit left (402), here or at the chat endpoint, stops the run with exit code 3. |
| `DECISIONS_IMAGES` | `1` sends the screenshot of a box to the decisions endpoint. The chat endpoint always gets it. |
| `FALLBACK_LLM_URL`, `FALLBACK_LLM_MODEL`, `FALLBACK_LLM_API_KEY` | The chat endpoint, its default model and its key. |
| `DECISIONS_CHAT_KEYS` | Question keys, separated by commas, that go to the chat endpoint first. The others go to the decisions endpoint first. |
| `DECISIONS_CHAT_MODELS` | JSON such as `{"kind":"<model id>"}`: the chat model for a key. A key not named uses `FALLBACK_LLM_MODEL`. |

A request that holds keys for both endpoints is split, sent to both at once and merged. A chat key that gets no usable answer from its model is put to the decisions endpoint, whatever the chat endpoint answered for the other keys. The other keys are put to the chat endpoint when the decisions endpoint answers none of them. With `DECISIONS_CHAT_KEYS` unset, every question goes to the decisions endpoint and the chat endpoint is asked only when that fails. A decisions request is given 15 seconds and a chat request 45.

The result says who answered: `judged_with.by_key` names the model that last answered each question key that was asked, or `null` where no model answered. A model that was given no name is written as the endpoint it answered on, `decision` or `llm`.

### Keeping what the model was asked

Set `DECISIONS_RECORD=<folder>` to keep every request the tool puts to a model. Each request is one JSON file in that folder, named `<site>-<visit>-<n>-<step>.json`, holding the site id, the visit number, the step, the questions in full, the state, the answers that came back, which endpoint and model answered each key (`decision` for the decisions endpoint, `llm` for the chat endpoint) and the names of the screenshots, which are copied beside it. The same requests can then be put to another model. It is off unless set. Nothing is kept of a site that reserves its rights, and checking a site again replaces what was kept of it.
