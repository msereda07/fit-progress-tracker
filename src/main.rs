fn main() -> std::process::ExitCode {
    fit_progress_tracker::cli::run(std::env::args().skip(1))
}
