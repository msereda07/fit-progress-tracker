pub fn run(args: impl IntoIterator<Item = String>) -> Result<(), String> {
    Err(format!(
        "unsupported command: {}",
        args.into_iter().collect::<Vec<_>>().join(" ")
    ))
}
