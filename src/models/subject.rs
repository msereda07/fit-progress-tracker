// use std::collections::HashMap;


pub struct Subject {
    id: String,
    info: SInfo,
    entry: Entry,
}
pub struct SInfo {
    name: String,
    code: String,
    teacher: String,
    credits: u8,
}
pub enum Entry {
    Folder(Folder),
    Material(Material),
}
pub struct Folder {
    name: String,
    content: Vec<Entry>,
}
pub struct Material {
    name: String,
    material_type: MaterialType,
    complexity: u8,
    expected_date: String,
    completed: bool,
}
pub enum MaterialType {
    PDF,
    ExtLink,
    MD,
}

impl Subject {
    fn new(id: String, info: SInfo, entry: Entry) -> Self {
        Subject {
            id,
            info,
            entry,
        }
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