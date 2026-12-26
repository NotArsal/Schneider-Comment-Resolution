# Step-by-Step Guide: Adding ElevenLabs `eleven_v4` Voiceover to Your Demo Video

Your continuous master video (`storage/demo-videos/schneider-comment-platform-master.webm`) and its exact timing map (`storage/demo-videos/timings.json`) are already set up so you can attach **ElevenLabs `eleven_v4`** narration **with zero manual video editing** and **exact timestamp sync**.

---

## 1. Script Budget & Voice Settings

- **Total Cues**: `23` cues (covering all 9 users, live import of `Schneider Electric Feedback Project_Commented (1).pdf`, AI grounding, guards, CRS closure, audit, and PostgreSQL RLS).
- **Total Length**: **5,632 characters** — fits inside the ElevenLabs Free tier (`10,000` chars/month) for 1 full pass, or Starter (`30,000` chars/month, ~$5–$6) for multiple revisions plus commercial/business usage rights.
- **Recommended Model**: `eleven_v4`
- **Recommended Premade Voices** (calm, authoritative engineering delivery):
  - **George** (`JBFqnCBsd6RMkjVDRZzb`) — crisp, measured British/neutral technical narrator *(default in script)*
  - **Adam** (`pNInz6obpgDQGcFmaJgB`) — deep, confident executive voice
  - **Rachel** (`21m00Tcm4TlvDq8ikWAM`) — clear, articulate neutral narrator
- **Recommended Voice Settings**:
  - `Stability`: **0.50**
  - `Similarity`: **0.78**
  - `Style`: **0.15** (keep low for technical credibility)

---

## 2. Choose Your Workflow

### Option A — Automated via ElevenLabs API (Fastest, Hash-Cached)

Both scripts hash `(voiceId + model_id + narration text)` into `storage/demo-videos/_elevenlabs_cache/`, so **unchanged cues never spend ElevenLabs credits twice**.

1. In ElevenLabs (`elevenlabs.io` → **Developers / API Keys**), create an API key.
2. Add these two lines to `.env.local` (do not commit `.env.local`):
   ```env
   ELEVENLABS_API_KEY=sk_your_key_here
   ELEVENLABS_VOICE_ID=JBFqnCBsd6RMkjVDRZzb
   ```
3. **Sync onto your already-recorded master video** (no need to re-run Playwright, spends 5,632 chars once):
   ```powershell
   node --env-file=.env.local scripts/mux-voiceover.mjs --elevenlabs
   ```
   *(Or, if you want Playwright itself to re-record with live ElevenLabs pacing: `node --env-file=.env.local scripts/demo-video.mjs`)*

**Output**: `storage/demo-videos/schneider-comment-platform-final.mp4` (H.264 video + AAC ElevenLabs audio + embedded `.srt` subtitles), plus refreshed `.srt`, `.vtt`, and `docs/demo-voiceover-sync.md`.

---

### Option B — Manual via ElevenLabs Website (No API Key Needed)

1. Go to `elevenlabs.io` → **Text to Speech**.
2. Select model **Eleven v4** and choose your voice (e.g. **George**, **Adam**, or **Rachel**).
3. Open [demo-voiceover-sync.md](demo-voiceover-sync.md). For each of the 23 rows (`01-opening` through `23-outsider-rls`):
   - Paste the **ElevenLabs Voiceover Text** into ElevenLabs and click **Generate**.
   - Download the `.mp3` and save it into:
     `storage/demo-videos/elevenlabs-audio/<Cue ID>.mp3`
     For example:
     - `storage/demo-videos/elevenlabs-audio/01-opening.mp3`
     - `storage/demo-videos/elevenlabs-audio/02-pm-work.mp3`
     - ...
     - `storage/demo-videos/elevenlabs-audio/23-outsider-rls.mp3`
4. Run the sync muxer:
   ```powershell
   node scripts/mux-voiceover.mjs
   ```

What `mux-voiceover.mjs` does automatically:
- Measures the exact millisecond duration of every MP3 you downloaded.
- Checks each cue's recorded video window in `timings.json`. If an ElevenLabs voice reads a line slightly slower than the original slot, it cleanly extends that scene's frame with `ffmpeg` freeze-frame padding so **no two sentences ever overlap** and visuals stay locked to the narration.
- Outputs the final shareable video at:
  `storage/demo-videos/schneider-comment-platform-final.mp4`
- Regenerates `schneider-comment-platform-demo.srt`, `.vtt`, and `docs/demo-voiceover-sync.md` with the final timestamps.

---

## 3. Sharing Checklist Before Sending to the Approving Engineer

- Watch `storage/demo-videos/schneider-comment-platform-final.mp4` once from start to finish (check Audio + Subtitles toggle in VLC / Windows Media Player / browser).
- Keep `storage/demo-videos/schneider-comment-platform-demo.srt` alongside if sharing on Teams/SharePoint/YouTube so viewers can toggle closed captions.
- If you want zero on-screen sidebar badge before sending, re-record once with `$env:DEMO_OVERLAY = "0"` and then run `node scripts/mux-voiceover.mjs` (cached audio won't re-spend ElevenLabs credits).
