# Murmur

A Windows desktop voice app that runs entirely on your own PC. It started as a hold-to-talk dictation tool and has grown into a local voice assistant ("Jarvis") with vision, a 3D workspace, live world data and a VR globe. Speech recognition and AI both run locally (Whisper and Ollama), so nothing is uploaded.

Built with **Tauri 2** (Rust backend, TypeScript + Three.js front end, no UI framework).

## Features

### Dictation
- **Hold to talk** (default `Shift + F4`): speak, release, and the text is typed into whatever app has focus. Tap quickly to latch on, tap again to finish.
- **Cleanup**: removes ums and repeats and fixes capitals. Optional polish through a local Ollama model.
- **Spoken layout**: say "new line" or "new paragraph".
- Custom dictionary, searchable history, tray icon and a floating status pill.

### Voice assistant ("Jarvis")
- **Always-on wake phrase** (default "hey jarvis"): a light voice-activity detector plus the small `tiny.en` Whisper model checks the start of each utterance. Only wake-phrase utterances are transcribed in full, and nothing else is recorded or kept.
- **Fast paths without an AI model**: open apps and sites, web searches, timers and reminders, volume and media keys, time and date.
- **Conversation** with a local Ollama model, streamed sentence by sentence so speech starts before the reply is finished.
- **Voice identity**: a voiceprint (MFCC statistics) tells your voice from a guest's or a video's, to block risky commands. It is not a password and a recording can fool it.
- **PC control**: windows and monitors, mouse and keyboard, terminal commands, processes, health checks with fixes, a "digital twin" snapshot and a file browser.

### Views in the main window
| View | What it does |
|---|---|
| **Command** | Projects, memories, missions, protocols, schedule, smart-home devices and learned habits, stored in one local JSON file. |
| **Minds** | Thinking modes that stream structured answers from the local model: genius, research (pulls Wikipedia and news sources), debate, decision engine, code architect, prototype planner, AI engineer, materials, design analyzer, simulation and troubleshoot. |
| **Workshop** | A 3D holographic model space (open STL, OBJ or GLB, or have the CAD assistant build a model from parts), blueprints and diagrams, a materials database, simple engineering simulations and a parts inventory. |
| **Vision** | Ask a local vision model about your screen, webcam or a picture. Includes **Hardware Scan**: identify a device or part, look up its iFixit teardown guides and list what is inside. Anything not backed by a guide is marked "likely", never "confirmed". |
| **World** | A holographic globe with live earthquakes (USGS), natural events (NASA EONET), planes (adsb.lol and OpenSky), country news and satellite close-ups. All free and keyless, with cached answers. |
| **Desk / Face / Radar** | Holo Desk panels with hand tracking, face tracking, and a Network Radar that finds devices on your local network. |

### VR
A small HTTPS server on the home network lets a headset browser (Meta Quest, Pico or any WebXR browser) open the globe in VR with hand tracking. It generates its own certificate once, and a short code in the link keeps other devices on the network out.

## Privacy

- Speech recognition and the AI models run on your PC.
- Data lives in `%APPDATA%\app.murmur.desktop`.
- Outbound requests happen only for the live data features: research lookups (Wikipedia, Google News), the World view feeds, iFixit guides, and one connect to 1.1.1.1 to measure internet latency in Network Radar.

## Tech stack

- **Shell**: Tauri 2 with global-shortcut, single-instance and tray plugins
- **Backend (Rust)**: `whisper-rs` (whisper.cpp, with a vendored bindings patch), `cpal` audio capture, `enigo` input, `arboard` clipboard, `sysinfo`, `reqwest` + `tokio`, `tiny_http` + `rcgen` for the VR server
- **Front end**: TypeScript, Vite, Three.js, `@vladmandic/human` for face and hand tracking
- **AI**: Whisper for speech, Ollama for chat and vision

## Run it

1. `powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1` (installs Rust, MSVC build tools, CMake, LLVM and Node; run it again in a new terminal if it asks).
2. In a new terminal in this folder: `npm run tauri dev`
3. The first Rust build takes several minutes because it compiles whisper.cpp. Later runs are fast.
4. Follow the in-app setup: microphone check, one-time model download (142 MB), then try it.

`npm run tauri build` produces an installer. For the assistant features, install [Ollama](https://ollama.com) and pull a chat model and a vision model.

## Project layout

```
src/                  UI (TypeScript): main window, pill, HUD, holo views
  holo.ts             Holo shell: Jarvis, Desk, Face, Radar, World
  command.ts  minds.ts  workshop.ts  sight.ts   the Command, Minds, Workshop and Vision tabs
  world.ts  worldglobe.ts  vr.ts                World view and VR globe
src-tauri/src/
  lib.rs              hold-to-talk state machine, pipeline, tray, commands
  audio.rs  stt.rs    microphone capture and whisper.cpp
  cleanup.rs          transcript cleanup, dictionary, optional Ollama polish
  intent.rs           voice command parsing
  insert.rs           paste into the focused app, launch apps and URLs
  assistant.rs        fast paths and local-model conversation
  brain.rs            memories, projects, missions, thinking modes
  wake.rs  voiceid.rs wake phrase and voiceprint
  pc.rs  system.rs    PC control and system info
  hwscan.rs  netscan.rs  world.rs  vr.rs   hardware scan, network radar, live data, VR server
vendor/               patched whisper-rs-sys
```

Tests: `cargo test --lib` inside `src-tauri`.

## Notes

- Text is inserted by pasting (Ctrl+V) and then restoring your clipboard, so terminals that use Ctrl+Shift+V won't accept it.
- Voice commands only fire after the wake word, so normal dictation can't trigger them.
- Windows only for now.

## Status

Version 0.1.0, in active development.


## Contributing and license

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

Murmur is open source under the [MIT license](LICENSE).

Credits: [whisper.cpp](https://github.com/ggerganov/whisper.cpp) and [whisper-rs](https://github.com/tazz4843/whisper-rs) (speech), [Human](https://github.com/vladmandic/human) (hand and face models), [three.js](https://threejs.org), [Tauri](https://tauri.app), NASA EOSDIS GIBS (satellite imagery) and iFixit (teardown guides, fetched live).
