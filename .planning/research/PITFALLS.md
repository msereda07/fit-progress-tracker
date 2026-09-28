# Domain pitfalls

| Pitfall | Early signal | Prevention / phase |
|---|---|---|
| Assuming VUTIS API grants Moodle access | Course list or resource endpoints absent | Validate with real account and published endpoints in live-import phase; use interactive session fallback |
| Counting content twice (page + attachment + parent) | Progress jumps after import/subtask add | Define item identity and parent/leaf semantics in storage phase |
| '100%' with many unrated items | Progress hides unrated count | Display rated coverage and a distinct unrated state in progress phase |
| Refresh clobbers edited Markdown | Modified file is replaced after source update | Store imported fingerprint, compare local file before any update; flag conflicts in import phases |
| Imported filenames collide/escape subject root | Duplicate titles or `../` in URL | Normalize paths and resolve collisions using stable IDs; reject escapes in import phases |
| Public course directory balloons | ISS includes years of slides and media, including 41 MB slide deck | Limit depth to user setting, same-site scope, explicit download summary/failures in public-import phase |
| Saved HTML lacks authenticated file bytes | Link resolves only inside logged-in Moodle | Keep source link and mark download failure without losing imported item; live phase handles session |

ISS samples: https://www.fit.vut.cz/study/course/ISS/public/ and https://www.fit.vut.cz/study/course/ISS/public/NEW_PRED/00_intro/ .
