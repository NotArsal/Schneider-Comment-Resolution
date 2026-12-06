# AI evaluation, 3 December 2026

**The test set is synthetic**: a language model wrote it. It shows that the pipeline works. Only an approved set from real projects can
show that the targets of 17.6 are met. Full results: `data/evaluation.json` and `data/evaluation-drafts.json`. The last measurement is
also on the System status page.

## Search

| Measure | Result | Target |
|---|---|---|
| Right case among the first five, 84 rewritten comments against 42 cases | **100%** | 85% |
| Right case first | **97.6%** | |

Two local models were compared; `all-MiniLM-L6-v2` won over `bge-small-en-v1.5` (97.6% against 96.4% first) and separates right from
wrong more cleanly. The right source nearly always ranks first, but can score as low as 0.28 while a wrong one can reach 0.39. So the
language model, which rejects wrong sources, gets a wide net (0.25), and offline drafts a strict floor (0.38).

## Classification

Two voters: a local classifier (meaning and word counts) and a language model. The confidence shown is how often they were right when
they agreed or disagreed, measured on the 238 training examples with a classifier that had not seen the example. No model is asked how
sure it is (10.2).

| | Agree | Disagree |
|---|---|---|
| How often, in training | 185 | 53 |
| Right, in training (the confidence shown) | 96% | 68%, below the 70% line, so nothing is suggested |
| Right, on the test set | 92.5% of 93 | 54.5% of 33 |

| Test set | Word counts (first version) | Local only | With the vote | Target |
|---|---|---|---|---|
| All 126 comments | 71.4% | 76.2% | **82.5%** | 90% |
| The 103 where two annotators agree | 80.6% | 86.4% | **91.3%** | 90% |

- **On all comments the target is missed, and cannot be met with these labels**: the two annotators themselves agree on only 81.7%.
  Mechanical and Structural overlap, Interface overlaps with several, and "safety" wording pulls comments into Safety & Compliance.
  The definitions in `lib/training.ts` need the organization's review before a real set is labelled.
- The confidence shown when both agree (96%) was 92.5% on the test set: slightly optimistic. A real set will give a better figure.
- The voting model is a smaller model of the family that wrote the test set, so the figures with the vote are probably a little flattering.
- Without a language model the app uses the local classifier alone.

## Drafting

The same test twice, with the prompt the app uses. Answers vary between runs, so both are shown.

| Measure | Run 1 | Run 2 |
|---|---|---|
| Answered when the right source was there | 28 of 28 | 27 of 28 |
| Cited the right source, of those answered | 28 of 28 | 27 of 27 |
| Values found in no source | 0 | 0 |
| Refused when only wrong sources were there | 13 of 14 | 13 of 14 |
| Conflicts between an earlier case and a project document | 6 of 6 | 6 of 6 |
| False conflict alarms | 0 of 4 | 0 of 4 |

The one wrong answer in both runs used a case about a related but different protection issue. The one refusal in run 2 was a right
source declined. The sources were handed to the model directly here; in the app they come from search, measured above.

The test author and the drafting model are the same model (`gpt-oss-120b`), so these are probably a little flattering too. Refusal and
invention matter more than fluency here: an engineer reads every draft, and every draft shows its sources.

## Measure again

After any change to a prompt, model, threshold or definition (18.8):

```powershell
npm run ai:label
npm run ai:train
npm run ai:evaluate
npm run ai:evaluate-drafts
```

`ai:label` only asks for answers it does not have yet. Delete `data/votes.json` first when the model or the definitions change.
To use your own set, replace `data/golden.json` and remove `data/golden-labels.json`.
