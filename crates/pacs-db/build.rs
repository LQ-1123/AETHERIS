fn main() {
    // sqlx::migrate! embeds migrations at compile time.  Watching the directory
    // ensures that adding a new migration relinks every binary that uses pacs-db.
    println!("cargo:rerun-if-changed=migrations");
}
