// KITT voice module: mic in, Claude reply, speech out, with the three column red display.
(() => {
  "use strict";

  // ---------- Display ----------
  const ROWS = 22; // segments per column
  const CENTER = (ROWS - 1) / 2;
  const HALF = ROWS / 2;

  const columns = ["col-left", "col-center", "col-right"].map((id) => {
    const el = document.getElementById(id);
    const segs = [];
    for (let i = 0; i < ROWS; i++) {
      const seg = document.createElement("div");
      const dist = Math.abs(i - CENTER) - 0.5; // 0 for the two middle rows, up to 10
      seg.className = "seg";
      // Brighter toward the vertical center, darker at the ends of the lit bar.
      seg.style.setProperty("--b", (1 - 0.55 * (dist / (HALF - 1))).toFixed(2));
      el.appendChild(seg);
      segs.push({ el: seg, dist });
    }
    return { segs, lit: -1 };
  });

  function drawColumn(col, level) {
    const n = Math.round(Math.max(0, Math.min(1, level)) * HALF);
    if (n === col.lit) return;
    col.lit = n;
    for (const s of col.segs) s.el.classList.toggle("on", s.dist < n);
  }

  // ---------- State ----------
  const $ = (id) => document.getElementById(id);
  const statusEl = $("status");
  const logEl = $("log");
  const noteEl = $("note");
  const talkBtn = $("talk");
  const moduleBtn = $("module");
  const keepBox = $("keep");
  const voiceSel = $("voice");
  const textForm = $("text-form");
  const textInput = $("text-input");
  const pitchEl = $("pitch");
  const rateEl = $("rate");
  const testBtn = $("test");

  const STATUS = {
    standby: "STANDING BY",
    listening: "LISTENING",
    thinking: "THINKING",
    speaking: "SPEAKING",
  };
  const TALK_LABEL = {
    standby: "Talk (Space)",
    listening: "Stop (Space)",
    thinking: "Thinking...",
    speaking: "Interrupt (Space)",
  };

  let state = "standby";
  const history = []; // [{role, content}], sent to the server each turn

  function setState(next) {
    state = next;
    statusEl.textContent = STATUS[next];
    talkBtn.textContent = TALK_LABEL[next];
    talkBtn.disabled = next === "thinking";
  }

  // ---------- Level sources ----------
  let audioCtx = null;
  let micStream = null;
  let micSource = null;
  let analyser = null;
  let freqData = null;
  let speakBump = 0;

  async function startMic() {
    if (micStream) return;
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    audioCtx = audioCtx || new AudioContext();
    await audioCtx.resume();
    micSource = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.55;
    micSource.connect(analyser);
    freqData = new Uint8Array(analyser.frequencyBinCount);
  }

  function stopMic() {
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    if (micSource) micSource.disconnect();
    micStream = micSource = analyser = freqData = null;
  }

  // Average energy in the voice band (roughly 100 Hz to 3 kHz).
  function micLevel() {
    if (!analyser) return 0.06;
    analyser.getByteFrequencyData(freqData);
    const binHz = audioCtx.sampleRate / analyser.fftSize;
    const lo = Math.max(1, Math.floor(100 / binHz));
    const hi = Math.min(freqData.length - 1, Math.ceil(3000 / binHz));
    let sum = 0;
    for (let i = lo; i <= hi; i++) sum += freqData[i];
    const avg = sum / (hi - lo + 1);
    return Math.min(1, Math.pow(avg / 140, 0.8));
  }

  // The browser does not expose the speech synthesizer's audio, so while KITT talks the
  // bars follow a synthetic envelope that is nudged by word boundary events.
  function speechLevel(t) {
    const wobble = (Math.sin(t / 55) + Math.sin(t / 37 + 1.3) + Math.sin(t / 91 + 2.1)) / 3;
    speakBump *= 0.92;
    return Math.min(1, 0.3 + 0.3 * (wobble * 0.5 + 0.5) + speakBump);
  }

  let centerLevel = 0.06;
  let sideLevel = 0.06;

  function frame(t) {
    let target = 0.06; // standby: one lit row each side of center
    if (state === "listening") target = micLevel();
    else if (state === "speaking") target = speechLevel(t);
    else if (state === "thinking") target = 0.2 + 0.16 * (Math.sin(t / 200) * 0.5 + 0.5);

    centerLevel += (target - centerLevel) * (target > centerLevel ? 0.55 : 0.16);
    const sideTarget = target * (0.8 + 0.12 * Math.sin(t / 130));
    sideLevel += (sideTarget - sideLevel) * (sideTarget > sideLevel ? 0.4 : 0.12);

    drawColumn(columns[0], sideLevel);
    drawColumn(columns[1], centerLevel);
    drawColumn(columns[2], sideLevel);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------- Log ----------
  let interimEl = null;

  function addLine(kind, text) {
    clearInterim();
    const line = document.createElement("div");
    line.className = `line ${kind}`;
    if (kind !== "err") {
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = kind === "you" ? "YOU" : "KITT";
      line.appendChild(who);
    }
    line.appendChild(document.createTextNode(text));
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function showInterim(text) {
    if (!interimEl) {
      interimEl = document.createElement("div");
      interimEl.className = "line you";
      logEl.appendChild(interimEl);
    }
    interimEl.textContent = text;
    logEl.scrollTop = logEl.scrollHeight;
  }

  function clearInterim() {
    if (interimEl) interimEl.remove();
    interimEl = null;
  }

  // ---------- Speech output ----------
  const synth = "speechSynthesis" in window ? window.speechSynthesis : null;
  let speakToken = 0;

  function loadVoices() {
    if (!synth) return;
    const all = synth.getVoices();
    if (!all.length) return;
    let list = all.filter((v) => /^en/i.test(v.lang));
    if (!list.length) list = all;
    list.sort((a, b) => a.name.localeCompare(b.name));

    let saved = null;
    try {
      saved = localStorage.getItem("kitt-voice");
    } catch {
      /* storage unavailable, fine */
    }
    // Prefer natural or neural sounding male voices, which suit a calm, measured assistant.
    const score = (v) =>
      (/natural|neural|online/i.test(v.name) ? 3 : 0) +
      (/guy|davis|christopher|eric|roger|steffan|brian|ryan|andrew|david|daniel|mark|alex|aaron|male/i.test(v.name) ? 2 : 0) +
      (/^en[-_](US|GB)/i.test(v.lang) ? 1 : 0);
    const preferred =
      list.find((v) => v.voiceURI === saved) ||
      list.reduce((best, v) => (score(v) > score(best) ? v : best), list[0]);

    voiceSel.textContent = "";
    for (const v of list) {
      const opt = document.createElement("option");
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v === preferred) opt.selected = true;
      voiceSel.appendChild(opt);
    }
  }

  function currentVoice() {
    if (!synth) return null;
    return synth.getVoices().find((v) => v.voiceURI === voiceSel.value) || null;
  }

  function loadSetting(key, el) {
    try {
      const v = localStorage.getItem(key);
      if (v !== null && v !== "") el.value = v;
    } catch {
      /* ignore */
    }
  }
  function saveSetting(key, el) {
    try {
      localStorage.setItem(key, el.value);
    } catch {
      /* ignore */
    }
  }
  loadSetting("kitt-pitch", pitchEl);
  loadSetting("kitt-rate", rateEl);
  pitchEl.addEventListener("change", () => saveSetting("kitt-pitch", pitchEl));
  rateEl.addEventListener("change", () => saveSetting("kitt-rate", rateEl));

  voiceSel.addEventListener("change", () => {
    try {
      localStorage.setItem("kitt-voice", voiceSel.value);
    } catch {
      /* ignore */
    }
  });

  if (synth) {
    loadVoices();
    synth.addEventListener("voiceschanged", loadVoices);
  }

  function cancelSpeech() {
    speakToken++;
    if (synth) synth.cancel();
  }

  function speak(text) {
    if (!synth) {
      setState("standby");
      return;
    }
    synth.cancel();
    const token = ++speakToken;
    const u = new SpeechSynthesisUtterance(text);
    const voice = currentVoice();
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    u.pitch = Number(pitchEl.value);
    u.rate = Number(rateEl.value);
    u.onboundary = () => {
      speakBump = 0.5;
    };
    const finished = () => {
      if (token !== speakToken) return; // cancelled or replaced
      setState("standby");
      if (keepBox.checked) setTimeout(() => state === "standby" && startListening(), 300);
    };
    u.onend = finished;
    u.onerror = finished;
    setState("speaking");
    synth.speak(u);
  }

  // ---------- Speech input ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;

  function cancelListening() {
    if (rec) {
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      try {
        rec.abort();
      } catch {
        /* already stopped */
      }
      rec = null;
    }
    stopMic();
    clearInterim();
  }

  function startListening() {
    if (state === "thinking") return;
    cancelSpeech();
    if (!SR) {
      addLine("err", "Speech recognition is not available in this browser. Use Chrome or Edge, or type below.");
      return;
    }
    cancelListening();
    setState("listening");
    startMic().catch((err) => console.warn("Microphone visualizer unavailable:", err));

    const r = new SR();
    rec = r;
    r.lang = navigator.language || "en-US";
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;

    let finalText = "";
    let lastError = "";

    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript;
        else interim += res[0].transcript;
      }
      showInterim(finalText + interim);
    };
    r.onerror = (e) => {
      lastError = e.error || "";
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      stopMic();
      clearInterim();
      const text = finalText.trim();
      if (text) {
        submit(text);
        return;
      }
      setState("standby");
      if (lastError && lastError !== "no-speech" && lastError !== "aborted") {
        addLine("err", `Speech recognition stopped: ${lastError}. Check microphone permission, or type below.`);
      }
    };

    try {
      r.start();
    } catch (err) {
      console.warn(err);
      cancelListening();
      setState("standby");
    }
  }

  // ---------- Conversation ----------
  async function submit(text) {
    addLine("you", text);
    history.push({ role: "user", content: text });
    while (history.length > 20) history.shift();
    setState("thinking");
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
      history.push({ role: "assistant", content: data.reply });
      addLine("kitt", data.reply);
      speak(data.reply);
    } catch (err) {
      history.pop(); // keep user/assistant alternation valid for the next try
      addLine("err", err.message || "Something went wrong.");
      setState("standby");
    }
  }

  // ---------- Controls ----------
  function toggle() {
    if (state === "standby") startListening();
    else if (state === "listening" && rec) rec.stop(); // finalizes what was heard
    else if (state === "speaking") {
      cancelSpeech();
      setState("standby");
    }
  }

  talkBtn.addEventListener("click", toggle);
  moduleBtn.addEventListener("click", toggle);

  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat) return;
    if (e.target.closest("input, select, textarea, button")) return;
    e.preventDefault();
    toggle();
  });

  testBtn.addEventListener("click", () => {
    if (state === "standby" || state === "speaking") {
      cancelListening();
      speak("Good evening. All systems are online and standing by.");
    }
  });

  textForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = textInput.value.trim();
    if (!text || state === "thinking") return;
    textInput.value = "";
    cancelListening();
    cancelSpeech();
    submit(text);
  });

  // ---------- Startup notes ----------
  const notes = [];
  if (!SR) notes.push("Voice input needs Chrome or Edge. You can still type.");
  else notes.push("Chrome and Edge typically send speech audio to a cloud service for recognition, so avoid sensitive content.");
  if (!synth) notes.push("This browser has no speech synthesis, so replies will be text only.");
  noteEl.textContent = notes.join(" ");

  setState("standby");
})();
