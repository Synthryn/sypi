# Local models (optional)

`@sypi/local-models` is separately installed; core neither imports nor bundles it. It looks after the models
on a local model server: **Ollama**, or any server with an **OpenAI-compatible** HTTP API on this machine (LM Studio,
llama.cpp's server, vLLM, ...). See what is installed and what is loaded in memory, read the details of a model,
pull one and remove one, without leaving the conversation.

## What it adds

| Surface                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/models-local [model]`        | A panel: the installed models (size, family, parameters, quantization, context length, memory when loaded, server), the loaded models as chips, a picker that shows the details of one model, a name box with **Pull**, and **Remove** for the picked model. Both buttons put their command in the message (client setting _Plugins > Buttons that fill the message_); you send it and the command asks first. |
| `/models-local pull <m>`       | Hands the pull to `localmodels.pull` as a run of its own: the approval prompt, the Jobs tray entry and the result in the conversation.                                                                                                                                                                                                                                                                         |
| `/models-local remove <m>`     | The same for `localmodels.remove`.                                                                                                                                                                                                                                                                                                                                                                             |
| `localmodels.list` (read-only) | The installed models. `model` returns one model's details (capabilities, default parameters, prompt template; `llama3.2` finds `llama3.2:latest`). `running` returns the models in memory with memory, GPU share and the time they unload. `server`, `limit` narrow it.                                                                                                                                        |
| `localmodels.pull`             | Downloads a model to Ollama. **Asks every call.** Runs as a job in the Jobs tray (a line every few seconds while it works).                                                                                                                                                                                                                                                                                    |
| `localmodels.remove`           | Deletes an installed model. **Asks every call.**                                                                                                                                                                                                                                                                                                                                                               |
| Status line                    | The model loaded in memory (`qwen2.5-coder:7b · 6.1 GB`, `+1` when more are loaded), looked up when you send a message and whenever the panel or a tool runs. Nothing runs while the session is idle.                                                                                                                                                                                                          |

## Connect it

Run the palette action **Connect an HTTP API** with the server's address (Ollama: `http://localhost:11434`;
LM Studio: `http://localhost:1234`). That creates consented network destinations for the address (one per method:
the listing is a `GET`, details and pulls are a `POST`, removal is a `DELETE`) and writes them to the package
settings. Every request is also put to you by the host (destination, revision and method) as for any network
effect. Local servers need no token.

The package reads `ollamaUrl` (default `http://localhost:11434/`) and `openaiUrl` (default empty, off; for example
`http://localhost:1234/v1/`). Both must be on this machine (`localhost`, `127.x.x.x`, `[::1]`); an address no
destination covers is refused with the addresses that are covered. Set `ollamaUrl` when Ollama listens elsewhere.

## Settings

All are in the package settings of the profile.

| Setting                | Default                   | Meaning                                                                                     |
| ---------------------- | ------------------------- | ------------------------------------------------------------------------------------------- |
| `ollamaUrl`            | `http://localhost:11434/` | Ollama's address; empty turns it off.                                                       |
| `openaiUrl`            | empty                     | An OpenAI-compatible server's base address (`.../v1/`); empty turns it off.                 |
| `timeoutSeconds`       | 15                        | A quick request (list, running, details, remove) may take this long (1-110).                |
| `statusTimeoutSeconds` | 3                         | The status line waits this long for the server before it hides (1-10).                      |
| `pullTimeoutSeconds`   | 900                       | One pull call downloads for at most this long (10-1700).                                    |
| `progressSeconds`      | 10                        | Seconds between the lines a running pull adds to the Jobs tray (1-120).                     |
| `hostJobs`             | true                      | Show a pull in the Jobs tray.                                                               |
| `probeContext`         | true                      | Ask the server for the context length of models whose listing does not say it.              |
| `probeLimit`           | 8                         | Models asked about at most in one listing (0-16); answers are kept until the model changes. |
| `sortBy`               | `name`                    | `name`, `size` (largest first) or `modified` (newest first).                                |
| `sizeUnits`            | `decimal`                 | `decimal` (4.7 GB) or `binary` (4.4 GiB).                                                   |
| `tableRows`            | 20                        | Rows of the list the tool returns and the panel draws (1-64).                               |
| `statusSegment`        | true                      | Show the loaded model on the status line.                                                   |
| `statusMemory`         | true                      | Add the memory the loaded model uses.                                                       |
| `statusIdle`           | empty                     | What the status line says while nothing is loaded; empty hides it.                          |
| `userAgent`            | `sypi-local-models`       | The `User-Agent` header; empty sends none.                                                  |

## Limits

- **Pull progress.** The host hands a plugin a network answer only when the request ends, so a pull cannot
  stream its percentages. The job shows the start, a line every `progressSeconds` and the end. A model larger than one
  call's time (`pullTimeoutSeconds`, and the 15 minutes the host allows the tool) ends as "timed out" and says so:
  the server keeps the layers it has, so running the pull again continues it. The Jobs tray's stop is not offered, because
  the request cannot be called back.
- **Details of a model with a long license.** The host cuts an answer to a `POST` at 16 KiB, and the server puts the
  license before the details. A cut answer still gives what arrived whole and says it was cut; the context length in a
  listing is then left blank for that model (a listing is a `GET` and may carry 48 KiB: raise the destination's
  response cap in the destination editor for very long lists).
- **Only Ollama pulls and removes.** An OpenAI-compatible server has no such calls; it is listed (with the size and
  training context when the server says them).
- The status line is refreshed when something runs, not on a timer: a model that unloads after its idle period stays
  on the line until the next message.
