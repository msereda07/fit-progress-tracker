use std::collections::HashMap;


struct Subject {
    id: String,
    info: SInfo,
    entry: Entry,
}

struct SInfo {
    name: String,
    code: String,
    teacher: String,
    credits: u8,
}

enum Entry {
    Folder(Folder),
    Material(Material),
}

struct Folder {
    name: String,
    content: Vec<Entry>,
}
struct Material {
    name: String,
    material_type: MaterialType,
    complexity: u8,
    expected_date: String,
    completed: bool,
}

enum MaterialType {
    PDF,
    ExtLink,
    MD,
}

impl Subject {
    fn new(id: String, info: SInfo) -> Self {
        Subject {
            id,
            info,
            entries: Vec::new(),
        }
    }

    fn add_entry(&mut self, entry: Entry) {
        self.entries.push(entry);
    }
}
impl Folder {
    fn new(name: String) -> Self {
        Folder { name, content: Vec::new() }
    }

    fn add_entry(&mut self, entry: Entry) {
        self.content.push(entry);
    }
}
impl Material {
    fn new(name: String, material_type: MaterialType, complexity: u8, expected_date: String) -> Self {
        Material {
            name,
            material_type,
            complexity,
            expected_date,
            completed: false,
        }
    }

    fn toggle_completed(&mut self) {
        self.completed = !self.completed;
    }
}