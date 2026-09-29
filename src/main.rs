fn main() {
    if let Err(error) = fit_progress_tracker::cli::run(std::env::args().skip(1)) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
