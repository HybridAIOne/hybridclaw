# Meeting Toolkit for Hy

Install the plugin on a local HybridClaw gateway with a configured `hy` agent. Run Meeting Toolkit and both local models on the same host as that gateway. The toolkit stays in its own repository.

```sh
hybridclaw plugin install ./plugins/meeting-toolkit
```

The plugin uses `127.0.0.1:8787` by default. If your toolkit listens on a different port, set it on the gateway.

```sh
hybridclaw plugin config meeting-toolkit port 18787
```

In a signed-in Hy web or mobile chat, paste a Google Meet link. Hy joins as a visible guest and posts its transcription notice. Say “Hy, leave the meeting” in that chat to end capture. Hy posts notes, decisions, and action items to the same chat after the meeting ends or you ask it to leave.

The plugin saves the meeting ID and originating chat on the gateway so polling can resume after a gateway restart. It uses the toolkit’s ID-scoped controls and keeps the raw transcript out of chat. Completed recaps are stored in the originating chat’s history and announced through the in-app update stream. If that chat is replaced or deleted, the gateway skips delivery. Both the gateway and toolkit need versions that support this plugin’s exact-chat and meeting-ID contracts.
