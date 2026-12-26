// Builds the 100% consistent ElevenLabs George (eleven_v4) audio manifest for the flagship video
// by combining:
//   - 6 brand-new flagship George clips (`storage/demo-videos/flagship/_elevenlabs_cache/`)
//   - 13 cached George clips (`storage/demo-videos/full-workflow/_elevenlabs_cache/`)
//   - 1 compact 137-char new George clip (`18-restricted-sha`, fits inside remaining 159 credits)
//
// Decodes every reused clip to 48 kHz stereo PCM WAV once, measures LUFS, and writes
// `storage/demo-videos/flagship/audio-manifest.json`.
//
// Usage:
//   node --env-file=.env.local scripts/flagship/build-audio-manifest.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_FFMPEG = path.join(process.env.USERPROFILE || '', 'Downloads', 'DSA', 'ffmpeg.exe');
const FFMPEG = process.env.FFMPEG_PATH || (existsSync(DEFAULT_FFMPEG) ? DEFAULT_FFMPEG : 'ffmpeg');
const API_KEY = process.env.ELEVENLABS_API_KEY;
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
const MODEL_ID = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4';

const flagDir = path.resolve('storage/demo-videos/flagship');
const flagCache = path.join(flagDir, '_elevenlabs_cache');
const fullCache = path.resolve('storage/demo-videos/full-workflow/_elevenlabs_cache');
const wav48Dir = path.join(flagDir, '_wav48');
mkdirSync(flagCache, { recursive: true });
mkdirSync(wav48Dir, { recursive: true });

function parseWavDurationMs(filePath) {
  const buf = readFileSync(filePath);
  const fmtIdx = buf.indexOf('fmt ');
  const dataIdx = buf.indexOf('data');
  if (fmtIdx < 0 || dataIdx < 0) throw new Error(`Invalid WAV: ${filePath}`);
  const byteRate = buf.readUInt32LE(fmtIdx + 16);
  const dataSize = buf.readUInt32LE(dataIdx + 4);
  return Math.round((dataSize / byteRate) * 1000);
}

function measureLufs(filePath) {
  const res = spawnSync(FFMPEG, ['-hide_banner', '-i', filePath, '-af', 'ebur128=peak=true', '-f', 'null', '-'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
  });
  const m = [...(res.stderr || '').matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)];
  return m.length ? Number(m.at(-1)[1]) : null;
}

const SOURCES = [
  {
    id: '00-intro', chapter: 'intro', badge: 'OVERVIEW',
    callout: 'Zero-seed installation · 5 built pillars',
    file: path.join(flagCache, '00-intro-fa3ecbca1811.mp3'),
    captionText: 'This walkthrough proves every capability already built in the Engineering Comment Resolution Platform, running live on a blank database with zero preloaded data. We will cover revision tracking, duplicate detection, offline AI drafting, full workflow approvals, and security controls.',
  },
  // Ch 1: Clean Install & Role Setup
  {
    id: '01-clean-login', chapter: 'ch1', badge: '01 · CLEAN INSTALL',
    callout: 'Production sign-in · No demo buttons',
    file: path.join(flagCache, '01-clean-login-15149c56149c.mp3'),
    captionText: 'Here is a fresh production sign-in screen — no demo buttons and no sample projects. Only the initial administrator exists until accounts and projects are created live.',
  },
  {
    id: '02-admin-setup', chapter: 'ch1', badge: '01 · ROLE SETUP',
    callout: 'Two customers · Named role accounts · 3 projects',
    file: path.join(flagCache, '02-admin-setup-aded7241c5c1.mp3'),
    captionText: 'The administrator creates two separate customers — Northgrid Utilities and Helio Data Centers — plus named accounts for Project Manager, Engineer, Reviewer, Customer, Auditor, and a Helio engineer. The Project Manager then creates three projects: SUB-00, SUB-01, and Helio DC-01.',
  },
  // Ch 2: Document Revision Tracking & Lineage
  {
    id: '03-rev-lifecycle', chapter: 'ch2', badge: '02 · REVISIONS',
    callout: 'Rev A approved spec (40 kA) & comments',
    file: path.join(flagCache, '03-rev-lifecycle-1fa56f00b1e7.mp3'),
    captionText: 'On SUB-01, the Project Manager registers the Single Line Diagram at Revision A and uploads the approved switchgear specification PDF stating a 40 kA short-time rating. The Customer then raises two Revision A comments: EXT-BUS-01 and an anchor-bolt comment.',
  },
  {
    id: '04-superseded-carry', chapter: 'ch2', badge: '02 · LINEAGE',
    callout: 'Rev B supersedes Rev A · Carry forward',
    file: path.join(flagCache, '04-superseded-carry-16f28f9a1108.mp3'),
    captionText: 'When Revision B is registered, Revision A switches to Superseded automatically. The project overview flags open comments left on the superseded revision. Carrying the busbar comment forward to Revision B creates a linked copy while preserving full history on Revision A.',
  },
  {
    id: '05-rev-compare', chapter: 'ch2', badge: '02 · COMPARE VIEW',
    callout: 'Rev A vs Rev B · Lineage & status deltas',
    file: path.join(flagCache, '05-rev-compare-4509b80b8441.mp3'),
    captionText: 'Inside Compare Revisions, engineers inspect Revision A beside Revision B across every category: All, New, Repeated, Unresolved, Closed, and Superseded. Carried-forward links, matching criteria, and status changes stay visible in one place.',
  },
  // Ch 3: Duplicate Identification (+ visual showcase of External ID, MARK_DUPLICATE & RELATED AI)
  {
    id: '06-dup-exact', chapter: 'ch3', badge: '03 · EXACT & EXT ID',
    callout: 'External ID & cross-revision duplicate check',
    file: path.join(fullCache, '08-dup-exact-fbce1957f70b.mp3'),
    captionText: 'Trying to submit the same anchor-bolt comment again on Revision B triggers a cross-revision duplicate warning — identifying the original reference on Revision A, its status, and matching criteria, with no silent merging.',
  },
  {
    id: '07-dup-semantic', chapter: 'ch3', badge: '03 · PARAPHRASE & LINK',
    callout: 'Cross-rev semantic match · Mark Duplicate · Related AI',
    file: path.join(fullCache, '09-dup-semantic-abae249bb921.mp3'),
    captionText: 'Rewording that same anchor-bolt issue in different words is also caught semantically across revisions with its similarity score shown. We cancel instead of duplicating, and then submit a genuinely new SCADA comment on Revision B cleanly.',
  },
  // Ch 4: AI-Assisted Response Preparation (+ visual showcase of 25 kA vs 40 kA conflict & Reject!)
  {
    id: '08-ai-classify', chapter: 'ch4', badge: '04 · AI CLASSIFY',
    callout: 'Offline classifier · Accept logged',
    file: path.join(fullCache, '11-ai-classify-51c9af68fbea.mp3'),
    captionText: 'Assigned the Revision B busbar comment, the Engineer starts review and requests classification. Running offline, the classifier reports measured confidence and never changes the comment until the engineer clicks Accept.',
  },
  {
    id: '09-ai-draft', chapter: 'ch4', badge: '04 · DRAFT & CONFLICT',
    callout: 'Spec [D] beats case [K] · 25 kA vs 40 kA · Modify & Reject',
    file: path.join(fullCache, '12-ai-draft-1f8d5bb2f262.mp3'),
    captionText: 'Drafting a response runs in offline template mode, quoting the approved specification PDF first with document, revision, and page citation. The engineer edits out internal tags and saves the modified version, logged as AI-assisted and modified.',
  },
  // Ch 5: Engineering Workflow & Approval
  {
    id: '10-clarification', chapter: 'ch5', badge: '05 · CLARIFICATION',
    callout: 'Ask → Customer answers (drafts hidden) → Resolve',
    file: path.join(fullCache, '13-clarification-49e82aa76d40.mp3'),
    captionText: 'The Engineer sends a clarification question. Back as the Customer, unapproved drafts and AI cards remain hidden while the Customer answers. The Engineer then marks the clarification resolved.',
  },
  {
    id: '11-decision-action', chapter: 'ch5', badge: '05 · DECISION & ACTION',
    callout: 'Decision approval & mandatory action completed',
    file: path.join(fullCache, '14-decision-action-1846db45a11f.mp3'),
    captionText: 'Moving through the complete workflow without skipping stages, a technical decision is recorded and approved by an independent Reviewer, then a mandatory follow-up action is added and marked complete.',
  },
  {
    id: '12-evidence-foureyes', chapter: 'ch5', badge: '05 · EVIDENCE & 4-EYES',
    callout: 'v1 rejected → v2 replaces E1 → 4-eyes & rework',
    file: path.join(fullCache, '15-evidence-reject-bd05dab79f3d.mp3'),
    captionText: 'In Evidence, the Engineer uploads draft calculation v1. The Reviewer rejects it with a written reason, so the Engineer uploads verified v2 and submits for approval. Notice the four-eyes guard blocking the author from self-approving.',
  },
  {
    id: '13-crs-publish', chapter: 'ch5', badge: '05 · CRS PUBLISH',
    callout: 'CRS drafted, approved, locked in DB & Excel export',
    file: path.join(fullCache, '16-crs-publish-eb79e9d60810.mp3'),
    captionText: 'The Reviewer approves the response — showing closure is blocked until a CRS covers it — then generates a versioned Comment Resolution Sheet, sends it for review, approves and publishes it locked in PostgreSQL, and exports Excel.',
  },
  {
    id: '14-close-library', chapter: 'ch5', badge: '05 · 8 CHECKS & LIBRARY',
    callout: '8 closure checks green → Closed → Draft library',
    file: path.join(fullCache, '17-close-library-0352c4ac1ef3.mp3'),
    captionText: 'With the published sheet in place, all eight mandatory closure checks turn green and the comment closes with its governing reference. In the Library, the newly closed case starts as Draft and stays excluded from AI reuse until approved.',
  },
  {
    id: '15-customer-crs', chapter: 'ch5', badge: '05 · CUSTOMER CRS',
    callout: 'Customer reads locked published CRS only',
    file: path.join(fullCache, '18-customer-crs-eee4bacdbcfa.mp3'),
    captionText: 'Now that the sheet is published, the Customer sees the locked approved response and clarification record while internal decisions, actions, and evidence remain protected.',
  },
  {
    id: '16-audit-reopen', chapter: 'ch5', badge: '05 · REOPEN & AUDIT',
    callout: 'UTC audit trail & reopen retires Library entry',
    file: path.join(fullCache, '19-audit-reopen-07e2efe5aa1d.mp3'),
    captionText: 'The Auditor inspects the append-only UTC audit trail recording every step, download, and export. Reopening a closed comment returns it to active review and automatically retires its knowledge entry from future AI retrieval.',
  },
  // Ch 6: Security & Audit Controls
  {
    id: '17-pdf-guardrail', chapter: 'ch6', badge: '06 · FILE SCREENING',
    callout: 'Spoofed PDF & 17.8 MB file refused at 10 MB limit',
    file: path.join(fullCache, '04-pdf-guardrail-15cf8010b3ec.mp3'),
    captionText: 'For document ingestion, uploading the actual 17.8 MB commented review PDF is cleanly refused at the 10 MB import limit — protecting the server while explaining the constraint clearly.',
  },
  {
    id: '18-restricted-sha', chapter: 'ch6', badge: '06 · RESTRICTED & SHA-256',
    callout: 'Restricted-doc AI block · Spoofed file · Archive chain',
    synthesizeText: 'Restricted documents are never sent to external language models. Spoofed files are rejected, and archived audit logs chain SHA-256 hashes.',
    captionText: 'Restricted documents are never sent to external language models. Spoofed files are rejected, and archived audit logs chain SHA-256 hashes.',
  },
  {
    id: '19-platform-rls', chapter: 'ch6', badge: '06 · RLS & PLATFORM',
    callout: 'Platform Admin separation & PostgreSQL RLS isolation',
    file: path.join(fullCache, '20-platform-rls-9a3c4558d9c5.mp3'),
    captionText: 'Finally, the Platform Administrator sees System Status and Records without access to any engineering record, and the Helio engineer sees only Helio Data Centers — confirming strict PostgreSQL Row-Level Security isolation. Thank you for watching.',
  },
];

const cues = [];
for (const s of SOURCES) {
  let mp3Path = s.file;
  if (s.synthesizeText) {
    const hash = createHash('sha256')
      .update(JSON.stringify({ voice: VOICE_ID, model: MODEL_ID, text: s.synthesizeText }))
      .digest('hex')
      .slice(0, 12);
    mp3Path = path.join(flagCache, `${s.id}-${hash}.mp3`);
    if (!existsSync(mp3Path)) {
      if (!API_KEY) throw new Error('ELEVENLABS_API_KEY required to synthesize 18-restricted-sha');
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({
          text: s.synthesizeText,
          model_id: MODEL_ID,
          voice_settings: { stability: 0.55, similarity_boost: 0.80, style: 0.05, use_speaker_boost: true },
        }),
      });
      if (!r.ok) {
        console.warn(`ElevenLabs ${r.status} on ${s.id}: ${(await r.text()).slice(0, 200)}`);
        throw new Error(`Could not synthesize ${s.id}`);
      }
      writeFileSync(mp3Path, Buffer.from(await r.arrayBuffer()));
      console.log(`  [TTS] ${s.id} (${s.synthesizeText.length} chars)`);
    } else {
      console.log(`  [CACHE] ${s.id}`);
    }
  }
  if (!existsSync(mp3Path)) throw new Error(`Missing MP3 for ${s.id}: ${mp3Path}`);
  const wavPath = path.join(wav48Dir, `${s.id}.wav`);
  execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp3Path, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wavPath]);
  const audioMs = parseWavDurationMs(wavPath);
  const lufs = measureLufs(wavPath);
  cues.push({ id: s.id, chapter: s.chapter, badge: s.badge, callout: s.callout, captionText: s.captionText, mp3Path, wavPath, audioMs, lufs });
  console.log(`  Ready: ${s.id} (${(audioMs / 1000).toFixed(1)}s, ${lufs} LUFS)`);
}

const totalSec = cues.reduce((sum, c) => sum + c.audioMs, 0) / 1000;
writeFileSync(path.join(flagDir, 'audio-manifest.json'), JSON.stringify({
  voiceId: VOICE_ID,
  modelId: MODEL_ID,
  totalClips: cues.length,
  totalAudioSec: Number(totalSec.toFixed(1)),
  cues,
}, null, 2));
console.log(`\nAudio manifest ready: ${cues.length} clips, ${totalSec.toFixed(1)}s total narration (100% consistent George eleven_v4).`);
