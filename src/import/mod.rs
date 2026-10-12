pub mod browser;
pub mod http;
pub mod live;
pub mod markdown;
pub mod moodle;
pub mod refresh;
pub mod saved;
pub mod session;
pub mod sink;
pub mod web;
pub use saved::import_saved;

use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct Source {
    pub id: String,
    pub url: String,
}
#[derive(Debug, Clone)]
pub struct Diagnostic {
    pub source_id: String,
    pub code: &'static str,
    pub message: String,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActivityKind {
    Page,
    Assignment,
    Folder,
    Resource,
    LinkOnly,
    Label,
}
#[derive(Debug, Clone)]
pub struct FileReference {
    pub source: Source,
    pub owner_id: String,
    pub label: String,
}
#[derive(Debug, Clone)]
pub struct Activity {
    pub source: Source,
    pub title: String,
    pub kind: ActivityKind,
    pub inline_html: String,
    pub detail_html: Option<String>,
    pub capture: Option<PathBuf>,
    pub files: Vec<FileReference>,
}
#[derive(Debug, Clone)]
pub struct Section {
    pub source: Source,
    pub title: String,
    pub summary_html: String,
    pub capture_dir: Option<PathBuf>,
    pub activities: Vec<Activity>,
}
#[derive(Debug, Clone)]
pub struct Course {
    pub source: Source,
    pub code: String,
    pub title: String,
    pub input_dir: Option<PathBuf>,
    pub direct_files: BTreeMap<String, Vec<FileReference>>,
    pub sections: Vec<Section>,
    pub diagnostics: Vec<Diagnostic>,
}
pub type LinkMap = BTreeMap<String, String>;
#[derive(Clone, Copy)]
pub enum MaterialInput<'a> {
    Saved,
    Live(&'a [MaterialResult]),
}
pub struct MaterialResult {
    pub reference: FileReference,
    pub staged: Result<http::StagedFile, http::LiveError>,
}
pub struct ImportReport {
    pub manifest: PathBuf,
    pub root_note: Option<String>,
    pub work_items: usize,
    pub diagnostics: Vec<Diagnostic>,
    pub organisation: Vec<OrganisationChange>,
}

#[derive(Debug, Clone)]
pub enum ContentAuthority {
    Complete,
    Unverified { reason: &'static str },
}
#[derive(Debug, Clone)]
pub struct OrganisationChange {
    pub source_id: String,
    pub work_item_id: Option<String>,
    pub title: String,
    pub reason: &'static str,
}
