# Performance

Target (17.6): p95 of 2 seconds or less for standard operations. Size (Table 14): 50 people at once, 1,000 projects, 100,000 documents,
100,000 comments, 10,000 AI requests a day, files of 250 MB.

## Result, 3 December 2026

One developer PC running everything (Node server, PostgreSQL in Docker, and the load itself). Production build, row-level security on:
1,003 projects, 100,010 documents, 100,012 revisions, 100,009 comments with vectors, 400,018 audit entries, 348 MB. Each person in 20
projects, clicking every 0.3 to 1 second.

| Operation | Calls | p50 ms | p95 ms | max ms |
|---|---:|---:|---:|---:|
| Home page | 268 | 32 | 88 | 729 |
| Comment list | 564 | 43 | 127 | 502 |
| My comments | 265 | 32 | 84 | 370 |
| Word search | 298 | 51 | 111 | 1440 |
| Search by meaning | 333 | 42 | 97 | 884 |
| Comment page | 884 | 42 | 109 | 558 |
| Project page | 265 | 53 | 110 | 487 |
| Create comment | 327 | 39 | 82 | 424 |
| **All, 45 seconds** | **3204** | **42** | **106** | **1440** |
| All, while one AI request a second is answered beside it | 2981 | 40 | 109 | 1360 |
| All, 15 minutes without a break | 63295 | 44 | 119 | 1671 |

No errors or refused calls.

| Other | Result |
|---|---|
| AI requests beside the 50 people | 45 of 45 answered, p95 0.09 s. One a second is 86,400 a day |
| AI requests alone, 4 at a time | 36 a second. 10,000 a day are one every 9 seconds |
| Same with a language model | 1.5 to 2 seconds each, most of it the provider. Not part of these figures |
| Evidence of 240 MB | Upload 1.1 s, download 0.5 s on the same PC; the server used 14 MB more memory. Same SHA-256 |
| The same through ClamAV | 4 to 10 s; a test virus hidden in a 200 MB file was found |
| A person in all 1,000 projects, alone | Home 0.6 s, comment list 1.3 s, word search 1.1 s, project list 0.2 s |
| Audit trail for an administrator, 405,069 entries | 0.5 s |
| System status / accounts for an administrator | 0.1 / 0.2 s |
| Memory of the server | 310 MB idle afterwards, 465 to 500 MB during each of four long runs: it does not grow |
| Recovery at this size | Backup 25 s, 192 MB. Restored and answering in 7.2 s: [handover.md](handover.md) |

Two things were found this way and corrected: an access check that read the whole table of documents on every query (migration 017,
p95 598 to 227 ms), and the vector model waiting on all processors (ADR-024, p95 227 to 106 ms).

## What this does not show

- A real network, the AWS deployment, or load over days.
- Uploads of 250 MB on a slow line: the server gives one request five minutes, which needs about 7 Mbit/s.
- A slow EDMS, identity provider or language model: they are never waited for by a page.

## Run it again

```powershell
npm test                                                # creates the throwaway database ecp_test
npm run load-test -- prepare 100000                     # fills it
npm run build
$env:DATABASE_URL = "<the DATABASE_URL from .env.local, ending in /ecp_test>"; $env:WORKER = "off"; npx next start -H 127.0.0.1 -p 3001
npm run load-test -- run http://localhost:3001 50 45    # in a second terminal: people, seconds
npm run load-test -- ai 45 1                            # AI requests, how many a second
```
