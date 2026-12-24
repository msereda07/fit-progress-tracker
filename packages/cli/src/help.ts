export const HELP = `Commands:
  import-moodle --html PATH --destination SUBJECT_DIR [--code CODE]
  import-moodle --url HTTPS_COURSE_URL --destination SUBJECT_DIR [--browser PATH] [--depth N] [--max-file-mib N] [--code CODE] [WHITELIST]
  import-moodle --live select [--semester YEAR/TERM] [--browser PATH] [--depth N] [--max-file-mib N] [--code CODE] [WHITELIST]
  import-web --url PUBLIC_COURSE_URL --destination SUBJECT_DIR [--code CODE] [--title TITLE] [--depth N] [--max-file-mib N]
  import-web --destination SUBJECT_DIR [--depth N] [--max-file-mib N]  (refresh recorded web sources)
  links --semester YEAR/TERM --subject CODE  (links in imported notes not yet stored locally)
  import-links --semester YEAR/TERM --subject CODE --urls "URL URL..." [--max-file-mib N]
  --json --session-stdin session-check [--url HTTPS_COURSE_URL] [--file MOODLE_FILE_URL]
  --json --session-stdin moodle-courses [--semester YEAR/TERM]
  --json --session-stdin check-moodle --url HTTPS_COURSE_URL [--destination SUBJECT_DIR] [--code CODE] [--depth N] [WHITELIST]
  --json --session-stdin import-moodle --url HTTPS_COURSE_URL --destination SUBJECT_DIR [--code CODE] [--depth N] [--max-file-mib N] [WHITELIST]
  --json --session-stdin nextcloud-check --semester YEAR/TERM [--subject CODE]
  --json --session-stdin nextcloud-list --subject CODE  (every file of the subject's shared folder; downloads nothing)
  --json --session-stdin nextcloud-sync --semester YEAR/TERM --subject CODE [--separate] [--allow-types TYPE,TYPE...] [--max-file-mib N]
  create-subject --semester YEAR/TERM --code CODE --title TITLE
  list-semesters
  list-subjects --semester YEAR/TERM
  add-section --semester YEAR/TERM --subject CODE --title TITLE
  list-sections --semester YEAR/TERM --subject CODE
  add --semester YEAR/TERM --subject CODE --section ID --kind note|task --title TITLE
  add-subtask --semester YEAR/TERM --subject CODE --section ID --item ID|TITLE/PATH|1.2 --title TITLE [--rating 1..10]
  register --semester YEAR/TERM --subject CODE --section ID --path RELATIVE --title TITLE
  list-items --semester YEAR/TERM --subject CODE
  rate --semester YEAR/TERM --subject CODE [--section ID] --item ID|TITLE/PATH|1.2 --rating 1..10
  done --semester YEAR/TERM --subject CODE [--section ID] --item ID|TITLE/PATH|1.2 [--set true|false]
  project-notes --semester YEAR/TERM --subject CODE  (write fpt_* frontmatter into .md notes)
  adopt --semester YEAR/TERM --folder RELATIVE_DIR [--code CODE --title TITLE]  (dry-run plan)
  adopt --semester YEAR/TERM --folder RELATIVE_DIR --apply --base-sha256 HASH|none [--code CODE --title TITLE]
  semester YEAR/TERM  (interactive shell)
  exit                (interactive shell)
  help, --help

Options:
  --root PATH  Workspace directory (default: current directory)
  --json       Print one JSON result object; one-shot commands only (not the shell,
               help or --live select). Place before the command.
  --events     With --json: print NDJSON progress events (phase, count, file) before the
               final result object and read stdin: a \`cancel\` line or EOF stops the run.
  --session-stdin  With --json: read Moodle cookies as one JSON line from stdin
               ({"v":1,"origin":"https://moodle.vut.cz","cookies":[...]}; cookies may
               also hold www.fit.vut.cz ones for FIT website files); with --events,
               cancel lines follow it. Never pass cookies as arguments or environment.
               The nextcloud commands read {"v":1,"share":"LINK"} instead, with optional
               "skip" (top-level folders to leave out), "recordings", "full" and "only"
               (paths to download again after they were deleted locally).
  WHITELIST    [--allow-hosts HOST,HOST...] [--allow-activities TYPE,TYPE...]: what a live
               Moodle import fetches beyond the course page. Linked pages and URL activity
               targets must be on a listed host (or its subdomain); activities must be of a
               listed type (page, folder, assign, url). Omitted allows all; "" allows none.
  --semester   Defaults to the last selected semester when omitted
  --section    Required for numbered paths; disambiguates titles between sections

Run without a command to enter the interactive shell. Shell commands accept
double-quoted arguments and escaped quotes (\\"). add, rate, and done prompt
for missing values in the shell; one-shot commands require all values.
Saved import is offline. Live import opens a temporary Chrome window for VUT SSO;
close that window to cancel. Depth defaults to 1; file limit defaults to 512 MiB.
Failed or incomplete live imports retain usable output and return non-success.
Explicit destinations bypass semester preferences and can use any folder name.
--live select chooses one Moodle course into the active local semester without
changing preferences. Standard study commands still discover CODE-title folders.
import-web fetches public (non-Moodle) course pages without logging in. It crawls
same-site pages up to --depth, saves them as Markdown under web/ and downloads
linked course files; off-site links and files behind a login stay links. It
adds to an existing subject manifest (Moodle-imported or not) or creates one
with --code. Re-running it refreshes without overwriting local edits or progress.
import-links fetches picked links into the folder and section of the note that
links them: a page becomes <Title>/index.md with every file it links beside it, a
file is downloaded there. A Moodle activity linked from the course root note goes
to its course section, titled as on the course page (an earlier copy in "Additional
sources" moves there once); other root-note links go to "Additional sources".
Later import-moodle and import-web runs re-fetch them. Page files behind a separate
login stay links and are not listed by links again; their page retries them. With
--json --session-stdin, Moodle links use the piped Moodle session and FIT website
links its www.fit.vut.cz cookies; other links get only the payload's cookies for
their own site (from the plugin's sign-in tab), else they are fetched anonymously.
A link redirected to a sign-in page (VUT SSO, Google, Microsoft) is reported as
login-required.
nextcloud-sync downloads a subject's folder of the public FIT Nextcloud share into
SUBJECT/Nextcloud with its own list, addressed as --subject CODE/Nextcloud. With
--separate, or when the semester does not have the subject, the files go to
Nextcloud/CODE in the workspace; files that are already in one place stay there. It
never changes the share, replaces an edited file or brings back a file deleted locally.`;
