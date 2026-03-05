pub mod login;
pub mod folder_selection;
pub mod progress;
pub mod subject;
pub mod config;

use ratatui::{
    crossterm::event::Event,
    Frame,
    layout::Rect,
};

enum Action {
    
}


pub trait Page {
    /// Render the scene
    fn draw(&mut self, f: &mut Frame, area: Rect);
    
    /// Handle input event. Returns an Action if something significant happens.
    fn handle_input(&mut self, event: &Event) -> Option<Action>;
    
    /// Handle updates from the controller (like network results)
    fn update(&mut self, action: Action) -> Option<Action>;
}
