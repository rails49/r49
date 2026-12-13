# r49

gate: ./scripts/check.sh

A pull request merges once its `ci` check is green, with
`gh pr merge --rebase --admin`.

## Agent skills

The rules every rails49 repository shares are the organisation's
[`docs/agents/`](https://github.com/rails49/rails49/tree/main/docs/agents):
`issue-tracker.md`, `triage-labels.md` and `domain.md`.

- Issue tracker: GitHub Issues on rails49/r49, via the `gh` CLI.
- Triage labels: `needs-triage`, `needs-info`, `ready-for-agent`,
  `ready-for-human`, `wontfix`. A parent issue, one whose slices name it under
  `## Parent`, never carries `ready-for-agent`. Only its slices do, and the
  parent closes when they are closed.
- Domain docs: `GLOSSARY.md` and `docs/adr/` at the repo root. What each kind
  of doc holds: org
  [ADR-0025](https://github.com/rails49/rails49/blob/main/docs/adr/0025-each-fact-has-one-owner-and-an-adr-is-written-after-its-decision-has-run.md).
