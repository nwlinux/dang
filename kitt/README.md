# KITT voice module

A red three column voice display that reacts to your microphone, sends what you say to Claude, and speaks the reply.

## Run it

You need Node 20 or newer and Chrome or Edge (Firefox has no speech recognition).

```
cd kitt
npm install
npm start
```

Open http://127.0.0.1:3000, click the module (or press Space), and talk.

### Credentials

Preferred: run `ant auth login` once (Claude Console account, no key to copy around).
Alternative: set an API key before `npm start`.

PowerShell: `$env:ANTHROPIC_API_KEY = "your key"`
macOS or Linux: `export ANTHROPIC_API_KEY="your key"`

The key stays on the server process. The browser only talks to `/api/chat`.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `KITT_MODEL` | `claude-opus-5-5` | Model used for replies |
| `KITT_EFFORT` | `low` | Thinking effort, `low` is quickest for voice |
| `KITT_NO_FALLBACK` | unset | Set to `1` to turn off server side refusal fallbacks |
| `PORT` | `3000` | Port |
| `HOST` | `127.0.0.1` | Leave as is so only this computer can use your credits |

## How it works

- `public/app.js` draws the display and runs the listen, think, speak loop.
- Listening: the Web Speech API transcribes, and a Web Audio AnalyserNode drives the bars from your voice.
- Speaking: the browser's speech synthesis reads the reply. The browser does not expose that audio, so the bars follow a synthetic envelope nudged by word boundaries.
- `server.js` holds the conversation call to Claude and the KITT style system prompt.

## Privacy

Chrome and Edge typically send speech audio to a cloud service for recognition. Do not use voice input for sensitive or work content. Typing in the text box avoids this.
