const DEFAULT_KEYTERMS = [
  "Upar Sahi", "Tala Sahi", "Khordha", "Mamata", "MUAC", "HBNC", "IFA",
  "POSHAN", "Td-2", "Hb", "Ramesh Balia", "Anita Das", "Mamata Behera",
  "Kanhei Sahu", "Riya", "Mili", "ପୋଲିଓ ବୁନ୍ଦା", "ମମତା", "ଉପର ସାହି", "ତଳ ସାହି"
];

function isConfiguredKey(raw) {
  const val = String(raw || "").trim();
  if (!val) return false;
  if (/^(?:PLACEHOLDER_|REPLACE_|YOUR_|MY_.*_KEY$|DUMMY_|TEST_KEY)/i.test(val)) {
    return false;
  }
  return true;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x4000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function normalizeAudioMime(rawHeader) {
  const base = String(rawHeader || "audio/webm").split(";")[0].trim().toLowerCase();
  if (!base || base === "application/octet-stream" || base === "video/webm") return "audio/webm";
  if (base === "video/mp4" || base === "audio/x-m4a" || base === "audio/m4a") return "audio/mp4";
  if (base === "audio/x-wav" || base === "audio/wave") return "audio/wav";
  if (base === "video/ogg") return "audio/ogg";
  return base;
}

function extForMime(mime) {
  if (mime.includes("mp4") || mime.includes("aac")) return "mp4";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  return "webm";
}

function wrapPcmAsWav(pcm, sampleRate = 24000, channels = 1, bits = 16) {
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  const byteRate = sampleRate * channels * (bits / 8);
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, byteRate, true);
  v.setUint16(32, channels * (bits / 8), true);
  v.setUint16(34, bits, true);
  writeStr(36, "data");
  v.setUint32(40, pcm.length, true);
  const wav = new Uint8Array(44 + pcm.length);
  wav.set(new Uint8Array(header), 0);
  wav.set(pcm, 44);
  return wav;
}

function parseKeyterms(headerVal) {
  try {
    const parsed = headerVal ? JSON.parse(decodeURIComponent(headerVal)) : [];
    const merged = [...new Set([...DEFAULT_KEYTERMS, ...(Array.isArray(parsed) ? parsed : [])])];
    return merged
      .map(s => String(s).trim())
      .filter(s => s.length > 0 && s.length <= 64)
      .slice(0, 50);
  } catch {
    return DEFAULT_KEYTERMS;
  }
}

async function handleSTT(request, env, url) {
  const lang = (url.searchParams.get("lang") || request.headers.get("x-lang") || "od").toLowerCase();
  const mime = normalizeAudioMime(request.headers.get("content-type"));
  const audioBuf = await request.arrayBuffer();

  if (!audioBuf || audioBuf.byteLength < 200) {
    return json({ error: "Audio clip is empty or too short." }, 400);
  }
  if (audioBuf.byteLength > 10 * 1024 * 1024) {
    return json({ error: "Audio clip exceeds 10 MB limit." }, 413);
  }

  // 1. Odia STT -> Sarvam Saaras v4 (od-IN + codemix + keyterms)
  if (lang !== "en") {
    const sarvamKey = String(env.SARVAM_API_KEY || "").trim();
    if (!isConfiguredKey(sarvamKey)) {
      return json({ error: "SARVAM_API_KEY not configured", fallback: true }, 503);
    }

    const form = new FormData();
    form.append("file", new Blob([audioBuf], { type: mime }), `visit.${extForMime(mime)}`);
    form.append("model", "saaras:v4");
    form.append("language_code", "od-IN");
    form.append("mode", "codemix");
    form.append("keyterms", JSON.stringify(parseKeyterms(request.headers.get("x-keyterms"))));

    const res = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": sarvamKey },
      body: form
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return json({ error: "Sarvam STT failed", status: res.status, detail: data }, res.status);
    }

    return json({
      transcript: String(data.transcript || "").trim(),
      language_code: data.language_code || "od-IN",
      request_id: data.request_id || null,
      provider: "sarvam:saaras:v4"
    });
  }

  // 2. English STT -> Gemini 3.8 Flash (with 429/503 failover to Gemini 3.5 Flash-Lite)
  const geminiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!isConfiguredKey(geminiKey)) {
    return json({ error: "GEMINI_API_KEY not configured", fallback: true }, 503);
  }

  const b64 = bytesToBase64(new Uint8Array(audioBuf));
  const sttTargets = [
    {
      model: "gemini-3.8-flash",
      generationConfig: {
        maxOutputTokens: 1024,
        thinkingConfig: { thinkingLevel: "LOW" }
      }
    },
    {
      model: "gemini-3.5-flash-lite",
      generationConfig: {
        maxOutputTokens: 1024
      }
    }
  ];

  let lastStatus = 502;
  let lastDetail = null;

  for (const target of sttTargets) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${target.model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": geminiKey
        },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              { inlineData: { mimeType: mime, data: b64 } },
              {
                text: "Transcribe this short rural maternal/child health doorstep visit verbatim in English. Preserve Indian personal names, hamlet names (Upar Sahi, Tala Sahi), decimals, weights (kg), MUAC (cm), and Hb values accurately. Output only the raw transcript with no markdown, quotes, or commentary."
              }
            ]
          }],
          generationConfig: target.generationConfig
        })
      }
    );

    const data = await res.json().catch(() => ({}));
    if (res.status === 429 || res.status === 503) {
      lastStatus = res.status;
      lastDetail = data;
      continue;
    }
    if (!res.ok) {
      return json({ error: "Gemini STT failed", model: target.model, status: res.status, detail: data }, res.status);
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const transcript = parts
      .filter(p => !p.thought && typeof p.text === "string")
      .map(p => p.text)
      .join(" ")
      .trim();

    return json({
      transcript,
      language_code: "en-IN",
      provider: target.model
    });
  }

  return json({ error: "Gemini STT temporarily overloaded/rate-limited", status: lastStatus, detail: lastDetail, fallback: true }, lastStatus);
}

async function handleTTS(request, env) {
  const geminiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!isConfiguredKey(geminiKey)) {
    return json({ error: "GEMINI_API_KEY not configured", fallback: true }, 503);
  }

  const body = await request.json().catch(() => ({}));
  const cleanText = String(body.text || "").trim().slice(0, 600);
  const voice = String(body.voice || "Kore").trim() || "Kore";
  if (!cleanText) return json({ error: "Missing text" }, 400);

  // Odia + English TTS -> Gemini 3.8 Flash-Lite TTS (with 429/503 failover to Gemini 3.8 Flash TTS)
  const models = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"];
  let lastStatus = 429;
  let lastDetail = null;

  for (const model of models) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": geminiKey
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: cleanText }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { voice } }
          }
        })
      }
    );

    const data = await res.json().catch(() => ({}));
    if (res.status === 429 || res.status === 503) {
      lastStatus = res.status;
      lastDetail = data;
      continue;
    }
    if (!res.ok) {
      return json({ error: "Gemini TTS failed", model, status: res.status, detail: data }, res.status);
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const part = parts.find(p => p.inlineData?.data);
    if (!part) {
      return json({ error: "No audio returned by Gemini TTS", model, detail: data }, 502);
    }

    const rawMime = String(part.inlineData.mimeType || "audio/wav").toLowerCase();
    let audioBytes = base64ToBytes(part.inlineData.data);
    let outMime = rawMime.split(";")[0].trim() || "audio/wav";

    if (rawMime.includes("l16") || rawMime.includes("pcm")) {
      const rateMatch = rawMime.match(/rate=(\d+)/);
      audioBytes = wrapPcmAsWav(audioBytes, rateMatch ? Number(rateMatch[1]) : 24000, 1, 16);
      outMime = "audio/wav";
    }

    return new Response(audioBytes, {
      status: 200,
      headers: {
        "Content-Type": outMime,
        "Cache-Control": "no-store",
        "X-TTS-Model": model
      }
    });
  }

  return json({ error: "Gemini TTS rate-limited/overloaded", status: lastStatus, detail: lastDetail, fallback: true }, lastStatus);
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);

      if (url.pathname === "/api/health") {
        const sarvam = isConfiguredKey(env.SARVAM_API_KEY);
        const gemini = isConfiguredKey(env.GEMINI_API_KEY);
        return json({ ok: sarvam && gemini, sarvam, gemini });
      }

      if (url.pathname === "/api/stt") {
        if (request.method !== "POST") return json({ error: "Use POST /api/stt" }, 405);
        return await handleSTT(request, env, url);
      }

      if (url.pathname === "/api/tts") {
        if (request.method !== "POST") return json({ error: "Use POST /api/tts" }, 405);
        return await handleTTS(request, env);
      }

      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: "Worker internal error", detail: String(err?.message || err) }, 500);
    }
  }
};
