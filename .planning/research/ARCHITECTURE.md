# Architecture research

`Saved HTML / live Moodle / public URL → source adapter → normalized semester/course/section/item records → reconciler → subject files + <CODE>.meta → CLI progress view`.

The storage layer owns stable item IDs, local relative paths, user completion/rating/subtasks, and last imported fingerprints. Adapters own external fetch and extraction only. A reconciler matches remote source IDs to stored items, writes new material, detects changed content, and flags disappeared sources while preserving local edits. The progress calculator consumes the manifest only: rated leaves (items without subtasks or subtasks of a parent) are weighted by 1–10 points; unrated leaves are counted separately. When total rated weight is zero, report 'not rated' rather than 0% or 100%.

Suggested order: persistent manifest/progress → offline Moodle adapter/reconciliation → public-page adapter/download policy → live access and semester bulk import → CLI polish/end-to-end checks. Live access is a feasibility gate early enough to avoid committing to unsupported VUTIS capabilities.

Moodle site API docs are available to admins per https://moodledev.io/docs/5.0/apis/subsystems/external ; protected files may require pluginfile/tokenpluginfile authentication: https://moodledev.io/docs/5.0/apis/subsystems/files .
