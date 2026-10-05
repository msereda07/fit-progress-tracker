# Phase 3 live access probe

Date: 2026-10-04 (local session date)
Verdict: **VUT API access verified; direct OAuth-to-Moodle access blocked.**
Workflow: GSD quick task `261004-0mh-verify-vut-oauth-course-apis-and-ial-moo`.
The user approved the read-only access check after the live-import proposal.

## Method

Used a throwaway Python stdlib probe at `/tmp/opencode/fpt_live_access_probe.py`.
It reads the existing ignored `.env` locally, performs the official form-encoded
client-credentials grant, and keeps the credentials/token in memory. No account
response, cookie, token or secret was persisted or printed. Redirect queries are
omitted from diagnostics and login redirects are not followed. Requests use a
30-second timeout and a 2 MiB response bound.

This probe does not modify the unfinished user-owned Rust auth sketch, any subject
file, Cargo dependencies or production code. No interactive/browser fallback was
attempted. No Moodle REST token interchange, guessed token exchange or invented
VUT subject-instance ID was used.

## Observations

| Stage | Endpoint | Result |
|---|---|---|
| Discovery | `https://id.vut.cz/auth/.well-known/openid-configuration` | HTTP 200 JSON; published token endpoint verified |
| VUT token | `https://id.vut.cz/auth/common/oauth2/token` | HTTP 200; access token received via `client_credentials` form grant |
| Official new API sample | `https://www.vut.cz/api/studium/harmonogram/v2/casovy-plan/20042/2025` | HTTP 200 JSON list |
| Official old personal API sample | `https://api.vut.cz/api/moje/info/zakladni/v2` | HTTP 200 JSON wrapper with `data` and `format`; no values logged |
| Supplied obligations lead | `https://api.vut.cz/api/predmety/povinnosti/v1` | HTTP 200; schema described below |
| Same lead on new host | `https://www.vut.cz/api/predmety/povinnosti/v1` | HTTP 404 problem JSON |
| Moodle course list | `https://moodle.vut.cz/local/customfrontpage/index.php` | Both anonymous and VUT-Bearer requests return HTTP 303 to VUT authorize endpoint |
| IAL course | `https://moodle.vut.cz/course/view.php?id=302503` | Both anonymous and VUT-Bearer requests return HTTP 303 to VUT authorize endpoint |
| IAL protected PDF | `https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/content/0/01_2026_Uvod_a_slozitost.pdf?forcedownload=1` | Both anonymous and VUT-Bearer requests return HTTP 303 to VUT authorize endpoint; no PDF bytes |

All observed Moodle redirect destinations, with query data omitted:
`https://id.vut.cz/auth/common/oauth2/authorize`.
No course-content DOM or `%PDF-` file signature was obtained.

### Course API correction

The obligations lead returns:

```text
format: "structured"
data:
  povinnosti: list of 15 entries
    povinnost_student: string
    priorita_razeni_web: integer
    popis: string
```

This is an obligation-definition/catalog structure, not a verified list of enrolled
course instances. It contains no `aktualni_predmet_id`. The earlier description of
this endpoint as the student's course-obligation/enrollment list was an assumption.
Do not use it as the course selector or substitute Moodle course ID 302503 for a VUT
subject-instance ID. The `/aktualni_predmet/{id}/odkazy/moodle/v1` request was therefore
not attempted with a guessed identifier.

The public old API documentation asks for web login, and the new documentation
listing redirects through SSO. No accessible documentation established a supported
client-token-to-Moodle-session bridge.

## Verification

- Probe `--self-test`: passed; checked schema ID traversal, course DOM classification
  and summaries without credential reads or network requests.
- Live run: verified issuer grant and official VUT API controls, then compared
  anonymous and VUT-Bearer course-list/course/file responses with redirects disabled.
- Targeted `--api-schema` follow-up: verified the obligations wrapper and field types
  without printing account values. It reused the documented form grant.
- Product tests were not rerun because this task changes only planning artifacts and
  the throwaway external probe, not application behavior.

## Implementation consequence

Failed boundary: **Moodle session/course/file authorization**, despite a valid VUT
API token. LIVE-04 remains blocked under D-04/D-09. HTTP 200 from a VUT API is not
Moodle access, and a course URL alone does not authorize its protected attachments.

This invalidates direct VUT-Bearer web scraping for the tested endpoints. It does
not prove that every private/site-specific noninteractive bridge is impossible.
The saved-HTML importer and all its existing verification remain usable.

To proceed, choose one of:

1. Establish a documented VUT-to-Moodle bridge or a Moodle web-service credential
   whose selected-course and file permissions can be verified on this deployment.
2. Explicitly bring student browser/interactive Moodle SSO session access forward
   from Phase 6 and revise Phase 3's OAuth-only constraint before implementing it.

No live adapter/downloader is claimed ready until a genuine protected course and
protected file can be fetched through the selected authorized route.
