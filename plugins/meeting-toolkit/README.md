# HybridMeet

HybridMeet lets Hy join Google Meet, speak on request, and post a recap in the chat that started it.

## Run in a HybridAI sandbox

Build the opt-in gateway image from `Dockerfile.meetings`. Use a gateway image from this HybridClaw revision and a reviewed checkout of the standalone Rust toolkit. The image compiles the native binaries offline and checks the model hashes against the toolkit's `inputs.lock`.

In the toolkit checkout, stage the inputs at the paths below. The source URLs and model hashes are in `inputs.lock`. Run `cargo vendor --locked vendor > .cargo/config.toml` after creating `.cargo`.

| Input | Path in the toolkit checkout |
| --- | --- |
| Whisper source | `inputs/whisper-1.9.6.tar.gz` |
| llama.cpp source | `inputs/llama-b12359.tar.gz` |
| Whisper weights | `inputs/ggml-tiny.bin` |
| Qwen weights | `inputs/Qwen3.5-4B-Q4_K_M.gguf` |

Build from the HybridClaw repo:

```sh
docker buildx build --load --file Dockerfile.meetings \
  --build-context hybridclaw_gateway=docker-image://"$GATEWAY_IMAGE" \
  --build-context meeting_toolkit="$TOOLKIT_CHECKOUT" \
  --tag hybridclaw-gateway:meetings .
```

Set `GATEWAY_IMAGE` to an image digest for the target sandbox architecture and `TOOLKIT_CHECKOUT` to the prepared checkout. Use the resulting image for an opt-in staging sandbox. Its default command starts the gateway, HybridMeet, and the recap model. HybridMeet starts Chromium as an unprivileged user in the same container. The API and model listen on loopback.

Install the included plugin from a shell in that sandbox:

```sh
hybridclaw plugin install /opt/meeting-toolkit/plugin --yes
hybridclaw gateway plugin reload
```

The sandbox needs enough memory for the roughly 3 GB of recap weights, model context, Chromium, and its normal workload. Its runtime must allow Chromium to start with its namespace sandbox enabled. Verify this with a live call on the target staging runtime. Keep the sandbox running until Hy leaves and posts the recap. For restricted meetings, set `MEETING_CHROMIUM_PROFILE` to a dedicated Chromium profile writable by UID 10001.

## Workstation development

Run HybridMeet and the recap model in the same network namespace as the gateway. Install the plugin from the HybridClaw checkout:

```sh
hybridclaw plugin install ./plugins/meeting-toolkit
```

The plugin uses `127.0.0.1:8787` by default. If your toolkit listens on a different port, set it on the gateway.

```sh
hybridclaw plugin config meeting-toolkit port 18787
```

## Use in chat

In a signed-in Hy web or mobile chat, paste a Google Meet link. Hy joins as a visible guest and posts its transcription notice. In the chat that started it, you can ask Hy to speak or stop speaking, read or send a Meet chat message, present a text slide or image, set a virtual camera avatar, or leave. Hy posts notes, decisions, and action items to the same chat after the meeting ends or you ask it to leave.

The plugin saves the meeting ID and originating chat on the gateway so polling can resume after a gateway restart. It uses the toolkit’s ID-scoped controls and keeps the raw transcript out of chat. Completed recaps are stored in the originating chat’s history and announced through the in-app update stream. If that chat is replaced or deleted, the gateway skips delivery. Both the gateway and toolkit need versions that support this plugin’s exact-chat and meeting-ID contracts.
