# Feature research

| Category | Feature | Priority | Complexity | Dependency |
|---|---|---|---|---|
| Storage | Stable identifiers, paths and local manifest | Table stakes | Medium | None |
| Import | Parse saved course page and downloadable attachments | Table stakes for offline import | Medium | Storage |
| Import | Select semester and bulk import enrolled courses | User-requested differentiator | High | Site authentication/API validation, parser |
| Public sources | Extract course page plus same-site resources at selected depth | User-requested differentiator | High | URL scoping and download policy |
| Study | Rate 1–10, mark done, view weighted progress and unrated count | Table stakes for this product | Medium | Storage |
| Study | Optional subtasks replacing parent's progress contribution | User-requested differentiator | Medium | Progress semantics |
| Preservation | Refresh without overwriting edits; retain removed-source items | Table stakes for repeat use | High | Stable identity, imported content hashes |
| Interface | CLI create/import/list/rate/done/progress | Table stakes for first release | Medium | Storage and import |

Anti-features: credentials embedded in manifests, automatic task weighting, unrestricted cross-site crawling, TUI before CLI workflow works.
