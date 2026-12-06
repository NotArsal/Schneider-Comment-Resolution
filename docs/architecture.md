# Architecture as built

The eight figures the proposal asks for, drawn from what exists after migration 017, 3 December 2026. Where a figure shows AWS it shows
the Terraform in [infra](../infra/README.md), which has never been applied to a real account. Reasons: [decisions.md](decisions.md).

Three things differ from the proposal in every figure: the web front end and the API are one Next.js application (ADR-004), jobs start
as rows in PostgreSQL and then travel by EventBridge and SQS (ADR-005), and the language model is optional (ADR-006).

## Figure 1: System context (5.3)

```mermaid
flowchart TB
  subgraph people["Users"]
    E["Engineer"]
    R["Reviewer"]
    PM["Project manager"]
    CU["Customer / consultant"]
    AU["Auditor"]
    AD["Administrator"]
    PA["Platform administrator"]
  end
  subgraph boundary["Platform boundary"]
    ECP["Engineering Comment Platform"]
  end
  EDMS["EDMS: owns documents and revisions"]
  IDP["Enterprise identity provider"]
  PS["Project systems: no interface confirmed, none built"]
  LLM["Language model: Bedrock, Groq or Claude. Optional"]
  people -->|"comments, responses, evidence, decisions over HTTPS"| ECP
  ECP -->|"pages, resolution sheets, exports"| people
  EDMS -->|"document and revision metadata, by register or on a schedule"| ECP
  IDP -->|"identity assertions (OpenID Connect)"| ECP
  IDP -->|"accounts: joiners, changes, leavers (SCIM)"| ECP
  PS -.->|"project information"| ECP
  ECP -->|"redacted text of unrestricted documents"| LLM
  LLM -->|"suggestions, never decisions"| ECP
```

The platform never writes to the EDMS, the identity provider or a project system.

## Figure 2: End-to-end workflow (6.2, Table 4)

Each box names the record it leaves. A thick border is an approval gate.

```mermaid
flowchart TB
  s1["1 Sign in: audit entry"] --> s2["2 Choose project"] --> s3["3 Choose document"] --> s4["4 Exact revision"]
  s4 --> s5["5 Create or import: comment record"] --> s6["6 Classify: classification, decided by a person"]
  s6 --> s7["7 Assign: assignment, owner is told"] --> s8["8 Earlier cases: AI record with sources"]
  s8 --> s9["9 Review: status history"] --> s10["10 Response: response version"]
  s10 --> q{"Something to clarify?"}
  q -->|"yes"| s11["11 Clarification: question and answer"]
  s11 -->|"answered"| s10
  q -->|"no"| d{"Decision needed?"}
  d -->|"yes"| s12["12 Decision: decision record"]:::gate
  d -->|"no, with a reason"| a{"Action needed?"}
  s12 --> a
  a -->|"yes"| s13["13 Action: action record"]
  a -->|"no, with a reason"| s14["14 Evidence: evidence versions"]
  s13 --> s14
  s14 --> s15["15 Technical approval: approval record"]:::gate
  s15 -->|"returned, with a remark"| s10
  s15 --> s16["16 CRS: reviewed, approved, published, locked"]:::gate
  s16 --> s17["17 Closure: eight conditions, closure record"]:::gate
  s17 -.->|"reopened"| s9
  classDef gate stroke-width:4px
```

Classification and assignment may come in either order, and search for earlier cases is offered at any time until closure.

## Figure 3: Engineering data model (7.3)

In [data-model.md](data-model.md), drawn from the tables that exist. A test fails when one is missing.

## Figure 4: Comment lifecycle (9.1, 9.2, Appendix B)

Enforced in `lib/workflow.ts` and again by the database. Every arrow writes `status_history` and an audit entry.

```mermaid
stateDiagram-v2
  [*] --> NEW
  NEW --> IN_REVIEW
  IN_REVIEW --> CLASSIFIED
  CLASSIFIED --> CLASSIFIED: classified again
  CLASSIFIED --> RESPONSE_DRAFTED
  RESPONSE_DRAFTED --> CLARIFICATION_PENDING
  RESPONSE_DRAFTED --> DECISION_PENDING
  RESPONSE_DRAFTED --> ACTION_PENDING
  RESPONSE_DRAFTED --> EVIDENCE_PENDING
  CLARIFICATION_PENDING --> DECISION_PENDING
  CLARIFICATION_PENDING --> ACTION_PENDING
  CLARIFICATION_PENDING --> EVIDENCE_PENDING
  CLARIFICATION_PENDING --> RESPONSE_DRAFTED: revise
  DECISION_PENDING --> ACTION_PENDING
  DECISION_PENDING --> EVIDENCE_PENDING
  DECISION_PENDING --> RESPONSE_DRAFTED: revise
  ACTION_PENDING --> EVIDENCE_PENDING
  ACTION_PENDING --> RESPONSE_DRAFTED: revise
  EVIDENCE_PENDING --> RESPONSE_DRAFTED: revise
  EVIDENCE_PENDING --> APPROVAL_PENDING
  APPROVAL_PENDING --> RESPONSE_DRAFTED: returned
  APPROVAL_PENDING --> CRS_PENDING: approved
  CRS_PENDING --> RESPONSE_DRAFTED: returned
  CRS_PENDING --> CLOSED: eight conditions
  CLOSED --> REOPENED
  REOPENED --> IN_REVIEW
  state "Any open state" as open
  open --> REJECTED: with a reason
  open --> DUPLICATE: with the first comment
  open --> WITHDRAWN: with a reason
  open --> SUPERSEDED: carried to the new revision
  REJECTED --> REOPENED
  DUPLICATE --> REOPENED
  WITHDRAWN --> REOPENED
  SUPERSEDED --> [*]
```

Skipping clarification, decision or action needs a recorded reason. **Overdue** is a flag on any open state, never a state. An open
comment also returns to its owner by itself when nothing is left to clarify, decide or do.

## Figure 5: RAG pipeline and retrieval authorization (11.1, 11.2)

```mermaid
flowchart TB
  subgraph ingestion["Ingestion: worker, only documents someone added for the assistant"]
    f1["File validation: type, size, active content, virus scan"] --> f2["Parser; OCR for scanned pages, with confidence"]
    f2 --> f3["Content screening: instructions to an AI are left out"] --> f4["Chunking"] --> f5["Metadata: project, revision, page"]
    f5 --> f6["Embedding, made on this server"] --> VS[("PostgreSQL with pgvector")]
  end
  subgraph retrieval["Retrieval: inside one database query, under row-level security"]
    r1["Request by a signed-in person"] --> r2["User authorization: project, customer, limited documents"]
    r2 --> r3["Project, discipline and package filter"] --> r4["Document status and revision: approved and current only"]
    r4 --> r5["Similarity search among what is left"] --> r6["Context validation: closeness, project documents before earlier cases"]
  end
  VS --> r5
  r6 --> g["AI gateway: redaction, injection check, restricted documents stopped, model and prompt version"]
  g -->|"only then"| m["Language model, or the offline template"]
  m --> c["Output checks: citations, values, conflicts between sources"]
  c --> h["Person: accept, change or reject, with a reason"]
  h --> dec["Approved decision in the workflow"]
  dec -->|"closed and approved for reuse"| VS
```

All filters run **before** the similarity search, so nothing a person may not read ever reaches the model.

## Figure 6: Logical and application architecture (15.2)

```mermaid
flowchart TB
  W["Web front end: React pages in app/"] -->|"HTTPS, session cookie"| API["Backend API: one route table, app/api"]
  IDP2["Identity provider"] -->|"SCIM, bearer token"| SC["Provisioning: app/api/scim"]
  API --> BM
  SC --> BM
  W --> BM
  subgraph BM["Business modules in lib/, no framework code"]
    wf["workflow, permissions, access"]
    svc["comments, crs, projects, register, edms, import, export, report"]
    gov["governance: retention, holds, audit archive"]
    ops["jobs, queue, notify, monitor, metrics"]
  end
  BM -->|"every query as a named person, row-level security"| PG[("PostgreSQL with pgvector")]
  BM -->|"random names, SHA-256"| S3[("S3, or a folder")]
  BM -->|"AI request, a row"| WK["Workers: the same modules without the web"]
  WK --> PG
  WK --> S3
  WK --> GW["AI gateway: lib/llm.ts and lib/ai.ts"]
  GW --> RAG["RAG: retrieval, embeddings, references"]
  RAG --> PG
  GW -->|"model, prompt, security and provenance controls"| BR["Amazon Bedrock, Groq or Claude; offline without them"]
```

## Figure 7: Deployment (15.3)

```mermaid
flowchart LR
  I["Internet"] --> CF["CloudFront"] --> WAF["WAF"]
  subgraph vpc["VPC, private subnets in two zones"]
    ALB["Load balancer"] --> API7["ECS: API, 2 to 6 copies, ClamAV beside it"]
    WI["ECS: ingestion worker, also files and EDMS"]
    WA["ECS: AI worker"]
    WE["ECS: embedding worker"]
    WU["ECS: audit worker"]
    WX["ECS: export worker"]
    RDS[("RDS PostgreSQL 17, two zones")]
  end
  WAF -->|"VPC origin"| ALB
  API7 --> RDS
  API7 -->|"jobs: which row to look at"| EB["EventBridge"]
  EB --> SQS["One SQS queue for each worker"]
  SQS --> WI & WA & WE & WX
  SQS -->|"failed for good"| DLQ["Dead-letter queue, alarm"]
  WI & WA & WE & WU & WX --> RDS
  EDMS7["EDMS"] -->|"read on a schedule, through NAT"| WI
  API7 & WI & WX --> S3F[("S3: files, versions")]
  WU --> S3A[("S3: audit archive, Object Lock")]
  WA -->|"private endpoint"| BRK["Bedrock"]
```

The audit worker has no queue: it works by the clock (archive, checks, removal of expired files), and so does the reading of the EDMS.
On one PC everything above is one Node process, one PostgreSQL container, one backup container, and ClamAV when wanted.

## Figure 8: Data flow and network boundaries (15.4)

```mermaid
flowchart LR
  subgraph outside["Outside"]
    U["Browser"]
    IDP8["Enterprise identity provider"]
    ED["EDMS"]
    OPS["Operators"]
  end
  subgraph edge["Public edge"]
    CF8["CloudFront and WAF"]
  end
  subgraph app8["VPC: private application subnets"]
    LB["Load balancer"]
    API8["API"]
    WK8["Workers, with the AI gateway in the AI worker"]
    EP["Private endpoints: S3, SQS, EventBridge, Bedrock"]
    NAT["NAT gateway: the only way out"]
  end
  subgraph data8["VPC: data subnets, no way out"]
    DB8[("RDS PostgreSQL")]
  end
  subgraph aws8["AWS services"]
    S38[("S3 files")]
    AR8[("S3 audit archive, locked")]
    EB8["EventBridge, SQS, DLQ"]
    BR8["Bedrock"]
    CW["CloudWatch logs and alarms"]
  end
  U <-->|"HTTPS: pages, comments, evidence"| CF8
  CF8 <-->|"HTTPS"| LB
  LB <--> API8
  API8 & WK8 -->|"HTTPS out"| NAT
  NAT -->|"code for tokens, keys"| IDP8
  IDP8 -->|"HTTPS in, through the edge: SCIM accounts"| CF8
  NAT -->|"reads metadata with its own token"| ED
  NAT -->|"logs, figures"| CW
  API8 <-->|"TLS: records, audit entries"| DB8
  WK8 <-->|"TLS: jobs, results, audit entries"| DB8
  API8 -->|"evidence, jobs"| EP
  WK8 <-->|"jobs, files, AI requests"| EP
  EP <--> S38
  EP -->|"audit worker only"| AR8
  EP <--> EB8
  EP <-->|"AI worker only, redacted text"| BR8
  CW -->|"alarms by email"| OPS
```

Every boundary is crossed with TLS; inside the private subnets the load balancer speaks HTTP to the API. Each service has its own role with no more than it needs; only the one-off setup task can read the
database owner's password.
