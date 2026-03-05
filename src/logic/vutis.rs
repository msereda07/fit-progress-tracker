pub mod auth;
pub mod moodle;

use crate::models::AuthMethod;
use auth::Authenticator;
use moodle::MoodleSaver;

struct VUTISManager {
    pub auth: Authenticator,
    pub moodle_saver: MoodleSaver,
}
impl VUTISManager {
    fn new(auth_creds: AuthMethod, saving_path: String) -> Self {
        VUTISManager {
            auth: Authenticator::new(auth_creds),
            moodle_saver: MoodleSaver::new(saving_path),
        }
    }
}