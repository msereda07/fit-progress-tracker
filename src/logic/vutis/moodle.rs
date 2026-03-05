use std::collections::HashMap;

// use reqwest::Result;
pub struct MoodleSaver {
    semesters: HashMap<String, Vec<String>>,
    path: String,
}

impl MoodleSaver {
    pub fn new(path: String) -> MoodleSaver {
        MoodleSaver {
            semesters: HashMap::new(),
            path,
        }
    }
    pub fn fetch_sems(&self) -> Result<(), String> {
        //fetch semesters from moodle page if auth is active
        //if fetch fails
        //    call error
        self.parse_sems();
        self.extend_folders();
        Ok(())
    }
    fn parse_sems(&self) -> Result<(), String> {
        //parse semesters from moodle page if auth is active
        //if parse fails
            //call error
        Ok(())
    }
    fn extend_folders(&self) -> Result<(), String> {
        //extend folders in self.path with semesters that are not present
        //if extend fails
            //call error
        Ok(())
    }
    fn fetch_subjects(&self, sem: String) -> Result<(), String> {
        //fetch each subject`s main page and its new contents of sem from moodle page if auth is active
        //if fetch fails
            //call error
        self.parse_subjects();
        self.extend_subj_folders();
        Ok(())
    }
    fn parse_subjects(&self) -> Result<(), String> {
        //parse subjects from moodle page if auth is active
        //if parse fails
            //call error
        Ok(())
    }
    fn extend_subj_folders(&self) -> Result<(), String> {
        Ok(())
    }

}
