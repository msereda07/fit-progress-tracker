use fit_progress_tracker::AppState;
use ratatui::{crossterm::event::Event, Display};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let display = Display::default().await?;

    let mut state = AppState::new();

    loop {
        let events: Vec<_> = display.event_loop().await?;
        for event in &events {
            if let Event::Key(key) = event {
                match key.key() {
                    Some(crossterm::events::KeyKind::Escape) => {
                        println!("Exiting...");
                        return Ok(());
                    }
                    _ => {}
                }
            }
        }

        let action = state.current_page.handle_input(&events[0]).unwrap_or_default();
        if let Some(action) = action {
            match action {
                pages::Action::Cancel | pages::Action::NavigateToHome => {
                    println!("Navigation changed");
                }
                _ => {}
            }
        }

        let _ = display.render(state);
    }
}
