fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["gateway", "choose_projects", "choose_apps"]),
    ))
    .expect("build gateway permissions");
}
