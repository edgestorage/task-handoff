use std::env;
use std::fs;
use std::path::PathBuf;

use serde_json::Value;

const VERSIONS_FILE: &str = "../../../shared/managed-app-versions.json";

fn configured_environment_value(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn validate_exact_semver(label: &str, value: &str) -> Result<String, String> {
    let parsed = semver::Version::parse(value).map_err(|error| {
        format!("{label} must be an exact semantic version, got {value:?}: {error}")
    })?;
    if !parsed.build.is_empty() {
        return Err(format!(
            "{label} must not include build metadata, got {value:?}"
        ));
    }
    Ok(value.to_string())
}

fn main() {
    println!("cargo:rerun-if-env-changed=TASK_HANDOFF_THCTL_MANAGED_VERSION");

    let manifest_dir = PathBuf::from(
        env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set by Cargo"),
    );
    let versions_path = manifest_dir.join(VERSIONS_FILE);
    println!("cargo:rerun-if-changed={}", versions_path.display());

    let source = fs::read_to_string(&versions_path).unwrap_or_else(|error| {
        panic!(
            "failed to read managed app versions from {}: {error}",
            versions_path.display()
        )
    });
    let versions: Value = serde_json::from_str(&source).unwrap_or_else(|error| {
        panic!(
            "failed to parse managed app versions from {}: {error}",
            versions_path.display()
        )
    });
    let versions = versions
        .as_object()
        .unwrap_or_else(|| panic!("{} must be a JSON object", versions_path.display()));
    if let Some(unknown) = versions.keys().find(|name| name.as_str() != "thctl") {
        panic!(
            "{} contains unsupported managed app {unknown:?}",
            versions_path.display()
        );
    }
    let fallback = versions
        .get("thctl")
        .and_then(Value::as_str)
        .unwrap_or_else(|| {
            panic!(
                "{} must define string field \"thctl\"",
                versions_path.display()
            )
        });
    let fallback = validate_exact_semver("shared managed app version \"thctl\"", fallback)
        .unwrap_or_else(|error| panic!("{error}"));

    let resolved =
        if let Some(value) = configured_environment_value("TASK_HANDOFF_THCTL_MANAGED_VERSION") {
            validate_exact_semver("TASK_HANDOFF_THCTL_MANAGED_VERSION", &value)
                .unwrap_or_else(|error| panic!("{error}"))
        } else {
            fallback
        };

    println!("cargo:rustc-env=THCTL_INSTANCE_CLI_MANAGED_VERSION={resolved}");
}
