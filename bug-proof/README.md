# bug-proof

Check whether a reported bug really happens before work starts, and show it is fixed afterwards.

```
node bug-proof.mjs reproduce plan.json     follow the reported steps and record what happens
node bug-proof.mjs prove plan.json         after the fix, replay the same steps
```

The plan is a [flow-recorder](../flow-recorder/) plan whose `expect` conditions state the correct behaviour, plus an `issue` block with the report as filed. While the bug exists a run stops at the unmet expectation. After the fix the same plan passes. Both runs are recorded and shown side by side on one page, with the questions worth asking before starting and what stood out.

| Verdict | Means |
|---|---|
| Reproduced | The page did not do what the report says it should |
| Not reproduced | Every step worked. Ask the reporter before starting |
| Could not tell | A step could not be followed. The plan is wrong, not necessarily the page |
| Fixed / Still broken | After the change, the same expectation holds or does not |

A step that cannot be carried out is never counted as seeing the bug.

See [SKILL.md](SKILL.md) for the workflow and the plan format. Keep the plan once the fix is in: it is the regression check for that bug, and `flow-recorder`'s `flows.mjs` can run it with the rest.

## Limits

- Web pages only. A bug in a query, an API or a server log is out of reach.
- Desktop viewport only.
- A failed expectation is reported in technical terms (the selector that was not found).
- It never posts to an issue tracker. Drafting a comment is left to the person or agent using it.
