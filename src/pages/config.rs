use crate::pages::*;

struct ConfigPage {
    working_dir: String,
    api_key: String,
    // Add fields for configuration settings here
}

impl Page for ConfigPage{
    fn draw(&mut self, f: &mut Frame, area: Rect){
        // Draw the configuration page UI here
    }
    fn handle_input(&mut self, event: &Event) -> Option<Action>{
        // Handle input events for the configuration page here
        None
    }
    fn update(&mut self, action: Action) -> Option<Action>{
        // Handle updates for the configuration page here
        None
    }
}