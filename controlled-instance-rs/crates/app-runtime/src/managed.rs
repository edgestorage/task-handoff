use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};

use controlled_instance_core::text::truncate_utf16;
use controlled_instance_protocol::{
    AppInstallPrivilege, AppInstaller, AppInstallerAccess, AppKind, FinalComputerArch,
    FinalComputerCapabilities, FinalComputerPlatform, ManagedAppActionReason,
    ManagedAppActionReasonCode, ManagedAppManagementSource, ManagedAppProjection, ManagedAppState,
};
use serde_json::Value;
use tokio::process::Command;

use crate::{
    command_invocation::{command_invocation, CommandInvocation, CommandInvocationOptions},
    executable_resolver::ExecutableResolverOptions,
    native_package::{
        detect_managed_app_recipe_target, managed_native_app_launcher, managed_native_app_root,
        read_native_app_manifest, valid_native_launch_path, ManagedAppRecipeLibc,
        ManagedAppRecipeTarget,
    },
    resolve_executable, AppRuntimeError,
};

const ALL_PLATFORMS: [FinalComputerPlatform; 7] = [
    FinalComputerPlatform::Linux,
    FinalComputerPlatform::Darwin,
    FinalComputerPlatform::Win32,
    FinalComputerPlatform::Freebsd,
    FinalComputerPlatform::Openbsd,
    FinalComputerPlatform::Aix,
    FinalComputerPlatform::Sunos,
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManagedAppDetectionRule {
    LauncherExecutable {
        version_args: Vec<String>,
    },
    Executable {
        command: String,
        version_args: Vec<String>,
    },
}

impl ManagedAppDetectionRule {
    fn command<'a>(
        &'a self,
        launcher: &'a controlled_instance_protocol::AppCatalogItem,
    ) -> Option<&'a str> {
        match self {
            Self::LauncherExecutable { .. } => launcher.command.as_deref(),
            Self::Executable { command, .. } => Some(command),
        }
    }

    fn version_args(&self) -> &[String] {
        match self {
            Self::LauncherExecutable { version_args } | Self::Executable { version_args, .. } => {
                version_args
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallRecipe {
    /// Private installed layout; never eligible for installation or updates.
    ArchiveOwnership {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
        install_root: String,
    },
    Bundled {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
    },
    SystemPackage {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
        installer: AppInstaller,
        packages: Vec<String>,
    },
    NodePackage {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
        installer: AppInstaller,
        packages: Vec<String>,
        managed: bool,
        version: Option<String>,
        bin_name: Option<String>,
    },
    NativePackage {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
        libc: Option<ManagedAppRecipeLibc>,
        package: String,
        package_version: String,
        version: String,
        integrity: String,
        launch_path: String,
        tarball_url: Option<String>,
    },
    /// A platform-native npm package resolved to NativePackage only when an
    /// explicit install, update, or update check starts. Discovery uses plain
    /// HTTPS and never invokes npm or npm lifecycle scripts.
    RegistryNativePackage {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
        libc: Option<ManagedAppRecipeLibc>,
        package_prefix: String,
        dist_tag: String,
        launch_path: String,
    },
    Archive {
        platforms: Vec<FinalComputerPlatform>,
        arches: Option<Vec<FinalComputerArch>>,
        privilege: Option<AppInstallPrivilege>,
        url: String,
        sha256: String,
        format: String,
        install_root: String,
    },
}

impl InstallRecipe {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Bundled { .. } => "bundled",
            Self::SystemPackage { .. } => "system-package",
            Self::NodePackage { .. } => "node-package",
            Self::NativePackage { .. } => "native-package",
            Self::RegistryNativePackage { .. } => "registry-native-package",
            Self::Archive { .. } => "archive",
            Self::ArchiveOwnership { .. } => "archive-ownership",
        }
    }

    pub fn platforms(&self) -> &[FinalComputerPlatform] {
        match self {
            Self::Bundled { platforms, .. }
            | Self::SystemPackage { platforms, .. }
            | Self::NodePackage { platforms, .. }
            | Self::NativePackage { platforms, .. }
            | Self::RegistryNativePackage { platforms, .. }
            | Self::ArchiveOwnership { platforms, .. }
            | Self::Archive { platforms, .. } => platforms,
        }
    }

    pub fn arches(&self) -> Option<&[FinalComputerArch]> {
        match self {
            Self::Bundled { arches, .. }
            | Self::SystemPackage { arches, .. }
            | Self::NodePackage { arches, .. }
            | Self::NativePackage { arches, .. }
            | Self::RegistryNativePackage { arches, .. }
            | Self::ArchiveOwnership { arches, .. }
            | Self::Archive { arches, .. } => arches.as_deref(),
        }
    }

    pub fn privilege(&self) -> AppInstallPrivilege {
        match self {
            Self::Bundled { privilege, .. }
            | Self::SystemPackage { privilege, .. }
            | Self::NodePackage { privilege, .. }
            | Self::NativePackage { privilege, .. }
            | Self::RegistryNativePackage { privilege, .. }
            | Self::ArchiveOwnership { privilege, .. }
            | Self::Archive { privilege, .. } => privilege.unwrap_or(AppInstallPrivilege::User),
        }
    }

    pub fn installer(&self) -> Option<AppInstaller> {
        match self {
            Self::SystemPackage { installer, .. } | Self::NodePackage { installer, .. } => {
                Some(*installer)
            }
            Self::Bundled { .. }
            | Self::NativePackage { .. }
            | Self::RegistryNativePackage { .. }
            | Self::ArchiveOwnership { .. }
            | Self::Archive { .. } => None,
        }
    }

    pub fn packages(&self) -> &[String] {
        match self {
            Self::SystemPackage { packages, .. } | Self::NodePackage { packages, .. } => packages,
            Self::NativePackage { package, .. } => std::slice::from_ref(package),
            Self::Bundled { .. }
            | Self::RegistryNativePackage { .. }
            | Self::ArchiveOwnership { .. }
            | Self::Archive { .. } => &[],
        }
    }

    pub fn is_managed_node_package(&self) -> bool {
        matches!(self, Self::NodePackage { managed: true, .. })
    }

    pub fn version(&self) -> Option<&str> {
        match self {
            Self::NodePackage { version, .. } => version.as_deref(),
            Self::NativePackage { version, .. } => Some(version),
            _ => None,
        }
    }

    pub fn libc(&self) -> Option<ManagedAppRecipeLibc> {
        match self {
            Self::NativePackage { libc, .. } | Self::RegistryNativePackage { libc, .. } => *libc,
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedAppDefinition {
    pub launcher: controlled_instance_protocol::AppCatalogItem,
    pub launchable: bool,
    pub hidden_from_app_management: bool,
    pub detection: Vec<ManagedAppDetectionRule>,
    pub recipes: Vec<InstallRecipe>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedAppDetectionResult {
    pub state: ManagedAppState,
    pub executable_paths: Vec<PathBuf>,
    pub version: Option<String>,
}

#[derive(Debug, Clone)]
pub struct InstallRecipeSelection {
    pub recipe: Option<InstallRecipe>,
    pub reason: Option<ManagedAppActionReason>,
}

#[derive(Debug, Clone)]
pub struct ManagedAppOwnership {
    pub source: ManagedAppManagementSource,
    pub recipe: Option<InstallRecipe>,
}

pub struct ManagedAppOwnershipContext<'a> {
    pub state_dir: &'a Path,
    pub install_base_dir: &'a Path,
}

fn env_value(name: &str) -> Option<String> {
    std::env::var_os(name)
        .and_then(|value| value.into_string().ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn env_string(name: &str, fallback: &str) -> String {
    env_value(name).unwrap_or_else(|| fallback.to_string())
}

fn env_flag(name: &str) -> bool {
    std::env::var(name)
        .ok()
        .map(|value| {
            matches!(
                value.to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false)
}

fn model_args(names: &[&str]) -> Vec<String> {
    names
        .iter()
        .find_map(|name| env_value(name))
        .map(|value| vec!["--model".to_string(), value])
        .unwrap_or_default()
}

fn launcher_detection() -> Vec<ManagedAppDetectionRule> {
    vec![ManagedAppDetectionRule::LauncherExecutable {
        version_args: vec!["--version".to_string()],
    }]
}

fn bundled_recipe() -> InstallRecipe {
    InstallRecipe::Bundled {
        platforms: ALL_PLATFORMS.to_vec(),
        arches: None,
        privilege: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn native_recipe(
    platform: FinalComputerPlatform,
    arch: FinalComputerArch,
    libc: Option<ManagedAppRecipeLibc>,
    package: &str,
    package_version: &str,
    version: &str,
    integrity: &str,
    launch_path: &str,
) -> InstallRecipe {
    InstallRecipe::NativePackage {
        platforms: vec![platform],
        arches: Some(vec![arch]),
        privilege: Some(AppInstallPrivilege::User),
        libc,
        package: package.to_string(),
        package_version: package_version.to_string(),
        version: version.to_string(),
        integrity: integrity.to_string(),
        launch_path: launch_path.to_string(),
        tarball_url: None,
    }
}

fn launcher(
    id: &str,
    name: &str,
    kind: AppKind,
    description: &str,
    command: String,
    args: Option<Vec<String>>,
) -> controlled_instance_protocol::AppCatalogItem {
    controlled_instance_protocol::AppCatalogItem {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        description: Some(description.to_string()),
        command: Some(command),
        args,
        cwd: None,
        env: None,
        display: None,
        default_display_target: None,
        automation: None,
        web: None,
    }
}

pub struct ManagedAcpAgent {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub package: &'static str,
    pub version: &'static str,
    pub bin_name: &'static str,
    pub load_session: bool,
    pub acp_args: &'static [&'static str],
}

pub const MANAGED_ACP_AGENTS: &[ManagedAcpAgent] = &[
    ManagedAcpAgent {
        id: "gemini",
        name: "Gemini CLI",
        description: "Google Gemini CLI agent over ACP.",
        package: "@google/gemini-cli",
        version: "0.71.1",
        bin_name: "gemini",
        load_session: true,
        acp_args: &["--acp"],
    },
    ManagedAcpAgent {
        id: "commandcode",
        name: "Command Code",
        description: "Command Code agent over ACP.",
        package: "command-code",
        version: "1.93.2",
        bin_name: "cmd",
        load_session: true,
        acp_args: &["acp"],
    },
    ManagedAcpAgent {
        id: "dsh",
        name: "DeepSeek Harness",
        description: "DeepSeek Harness agent over ACP.",
        package: "@deepseek-ai/dsh",
        version: "0.2.2-rc.5",
        bin_name: "dsh",
        load_session: false,
        acp_args: &["acp"],
    },
];

// ACP Agents publish Node CLI packages with JavaScript bin entries. Their
// native artifacts are optional npm dependencies, so NodePackage must resolve
// the dependency graph. NativePackage only handles one directly executable
// platform artifact and intentionally skips npm and lifecycle scripts.
pub fn builtin_managed_app_definitions() -> Vec<ManagedAppDefinition> {
    let mut definitions = vec![
        ManagedAppDefinition {
            launcher: launcher(
                "terminal-tty",
                "Terminal",
                AppKind::Tty,
                "Interactive shell in the task workspace.",
                env_string(
                    "SHELL",
                    if cfg!(windows) {
                        "cmd.exe"
                    } else {
                        "/bin/bash"
                    },
                ),
                None,
            ),
            launchable: true,
            hidden_from_app_management: false,
            detection: vec![ManagedAppDetectionRule::LauncherExecutable {
                version_args: Vec::new(),
            }],
            recipes: vec![bundled_recipe()],
        },
        ManagedAppDefinition {
            launcher: launcher(
                "codex",
                "Codex",
                AppKind::Tty,
                "OpenAI Codex CLI in the task workspace.",
                env_string("TASK_HANDOFF_CODEX_COMMAND", "codex"),
                {
                    let mut args = vec![
                        "-c".to_string(),
                        "check_for_update_on_startup=false".to_string(),
                    ];
                    args.extend(model_args(&["TASK_HANDOFF_CODEX_MODEL", "CODEX_MODEL"]));
                    Some(args)
                },
            ),
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::X64,
                    None,
                    "@openai/codex",
                    "0.165.0-linux-x64",
                    "0.165.0",
                    "sha512-FotDc7bVHwaommtsdDP8PPrH0a5IwC/t8H/LhdEcH4EBqgeYFRCtptiHcuwgvNRCLbTbOyFE/Ur6GzYCljgaSQ==",
                    "vendor/x86_64-unknown-linux-musl/bin/codex",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::Arm64,
                    None,
                    "@openai/codex",
                    "0.165.0-linux-arm64",
                    "0.165.0",
                    "sha512-qdrYdcabxn3biX2qTtb/GuuMk20ZAQYxcmY7lHcp6CkAzyqsXbL0vIJFwWJr83/pNM+CUZH4YaTPns2kN7ZIfA==",
                    "vendor/aarch64-unknown-linux-musl/bin/codex",
                ),
                native_recipe(
                    FinalComputerPlatform::Darwin,
                    FinalComputerArch::X64,
                    None,
                    "@openai/codex",
                    "0.165.0-darwin-x64",
                    "0.165.0",
                    "sha512-mxMtlntnUq0Xb8rjvHph3Ws045Q82BLbeKRRdkN70Es9mho/D/Blh1ShZvzQOnsoeVw8lbV9fOLjW1vncoufKQ==",
                    "vendor/x86_64-apple-darwin/bin/codex",
                ),
                native_recipe(
                    FinalComputerPlatform::Darwin,
                    FinalComputerArch::Arm64,
                    None,
                    "@openai/codex",
                    "0.165.0-darwin-arm64",
                    "0.165.0",
                    "sha512-MQ/Z0Xw9v08DHunnzodi9NwA844MI3+RO72IM8o0Lr/UemnlEoBMCxpojstxX6mf5ZQwUrIg0yekDd9cFZ29hg==",
                    "vendor/aarch64-apple-darwin/bin/codex",
                ),
                native_recipe(
                    FinalComputerPlatform::Win32,
                    FinalComputerArch::X64,
                    None,
                    "@openai/codex",
                    "0.165.0-win32-x64",
                    "0.165.0",
                    "sha512-f5LMyugPSnAovnTnR1N+SNHSTfWZ+ym5A4H3zZHz/zhuMGMGZD8IxUdlSUlEbiENYyPXrJ8G3Jh+CLyzTfQB6Q==",
                    "vendor/x86_64-pc-windows-msvc/bin/codex.exe",
                ),
                native_recipe(
                    FinalComputerPlatform::Win32,
                    FinalComputerArch::Arm64,
                    None,
                    "@openai/codex",
                    "0.165.0-win32-arm64",
                    "0.165.0",
                    "sha512-6HLE44VQECPITRZN85NCV/w268Fw/083VKe+5ReOKO9wlL6Kyq1j1mLP2vZ3rmr0goG/HOykrJpZZT0aUD1ntg==",
                    "vendor/aarch64-pc-windows-msvc/bin/codex.exe",
                ),
            ],
        },
        ManagedAppDefinition {
            launcher: launcher(
                "opencode",
                "OpenCode",
                AppKind::Tty,
                "OpenCode CLI attached to the managed TaskHandoff agent server.",
                env_string("TASK_HANDOFF_OPENCODE_COMMAND", "opencode"),
                Some(vec![]),
            ),
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![
                native_recipe(
                    FinalComputerPlatform::Darwin,
                    FinalComputerArch::Arm64,
                    None,
                    "opencode-darwin-arm64",
                    "1.18.30",
                    "1.18.30",
                    "sha512-KO4FJGZpgmSz+NNQ6PizynT5qAzVfoZI5HJLpyD0tYNqePPu87g2/UgVmNW663Bock2r75koLZFjR5waZiFiqw==",
                    "bin/opencode",
                ),
                native_recipe(
                    FinalComputerPlatform::Darwin,
                    FinalComputerArch::X64,
                    None,
                    "opencode-darwin-x64-baseline",
                    "1.18.30",
                    "1.18.30",
                    "sha512-DMQWRe9blvI+639fcwqG+JUxppTOVrPyasMF/uWhTi5N+5veXpB1K/wV15D8Lz7uqblH/CE7apxroaz/E7vudA==",
                    "bin/opencode",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::X64,
                    Some(ManagedAppRecipeLibc::Gnu),
                    "opencode-linux-x64-baseline",
                    "1.18.30",
                    "1.18.30",
                    "sha512-//sHZuMaNZXo6fzBtgUI5vf1oXiMX9Un2a2R3AUzajRahuW42+98wg9J33uuICblE3RS6G4HxobrvnWA8mr4VA==",
                    "bin/opencode",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::X64,
                    Some(ManagedAppRecipeLibc::Musl),
                    "opencode-linux-x64-baseline-musl",
                    "1.18.30",
                    "1.18.30",
                    "sha512-8VAJb4VnNP6MbqWHMDMUwJ5k47tb5SPDqM0lcsCgfbeGjDy7rgFtlA8PYSgUgA9VTByBWmpfERR/34VVOHe82g==",
                    "bin/opencode",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::Arm64,
                    Some(ManagedAppRecipeLibc::Gnu),
                    "opencode-linux-arm64",
                    "1.18.30",
                    "1.18.30",
                    "sha512-KU2VO9oGRhV3M9LCYJXeBBtadIIgJYf620KMHFeghrGL0967Zz7PAcMBFZqTy7gUqNEnMaqOqAkSGx57BIw41Q==",
                    "bin/opencode",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::Arm64,
                    Some(ManagedAppRecipeLibc::Musl),
                    "opencode-linux-arm64-musl",
                    "1.18.30",
                    "1.18.30",
                    "sha512-IQedvhqaisv886gwk3bR603fPTErdExQa0z3hmqi7waIeuSsQG9B+suhg6iaD74lmxMbYMRlPlg4kIioytiHGg==",
                    "bin/opencode",
                ),
                native_recipe(
                    FinalComputerPlatform::Win32,
                    FinalComputerArch::X64,
                    None,
                    "opencode-windows-x64-baseline",
                    "1.18.30",
                    "1.18.30",
                    "sha512-BaqwQxA2TWBUNKsmrDoTF1gg3x6lbt7vA4WluRNuT6GuuJJhQ+lJzOTk2G9tqp4bMybR31p5zXAmPf9JwHP2GA==",
                    "bin/opencode.exe",
                ),
                native_recipe(
                    FinalComputerPlatform::Win32,
                    FinalComputerArch::Arm64,
                    None,
                    "opencode-windows-arm64",
                    "1.18.30",
                    "1.18.30",
                    "sha512-NLnAzRNqv+6ebLeK5DBGRcN6Fk3PM4STXyrp+IuI8w2WNLJ6JbIk7xxTfbMsrO+CBEV88DCurFOKHB4dpDBaYQ==",
                    "bin/opencode.exe",
                ),
            ],
        },
        ManagedAppDefinition {
            launcher: launcher(
                "claude",
                "Claude",
                AppKind::Tty,
                "Claude Code CLI in the task workspace.",
                env_string("TASK_HANDOFF_CLAUDE_COMMAND", "claude"),
                {
                    let mut args = Vec::new();
                    if env_flag("TASK_HANDOFF_CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS")
                        || env_flag("TASK_HANDOFF_CLAUDE_SKIP_PERMISSIONS")
                    {
                        args.push("--dangerously-skip-permissions".to_string());
                    }
                    if std::env::var("TASK_HANDOFF_CONTROL_MODE").ok().as_deref()
                        != Some("controlled")
                    {
                        args.extend(model_args(&["TASK_HANDOFF_CLAUDE_MODEL", "CLAUDE_MODEL"]));
                    }
                    Some(args)
                },
            ),
            launchable: true,
            hidden_from_app_management: true,
            detection: launcher_detection(),
            recipes: vec![
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::X64,
                    Some(ManagedAppRecipeLibc::Gnu),
                    "@anthropic-ai/claude-code-linux-x64",
                    "2.1.286",
                    "2.1.286",
                    "sha512-PnVL8ZCEev3IexLeOc9/QRfqRDUZRgnsaMLdpjlBN0VaieeTrf7mZ2JJi29ue2KAqHvq6SsOadU5G/shnFE4MA==",
                    "claude",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::X64,
                    Some(ManagedAppRecipeLibc::Musl),
                    "@anthropic-ai/claude-code-linux-x64-musl",
                    "2.1.286",
                    "2.1.286",
                    "sha512-+jDoHSkrSoucNqsnwQP/bioMEb39r3pBxn0sZPA7MINUZUBdrdG87nr/lzXxEAHaqspWvHMLaWMtmduEg4cIhg==",
                    "claude",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::Arm64,
                    Some(ManagedAppRecipeLibc::Gnu),
                    "@anthropic-ai/claude-code-linux-arm64",
                    "2.1.286",
                    "2.1.286",
                    "sha512-dHQ/ObyC4jaGHVk+gFE8P8PALMIVLhQSyhiC3y3kkuLp0H0MHgLxHt/srQ3zJs892ClDbtl1swxv4bw1ioruZA==",
                    "claude",
                ),
                native_recipe(
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::Arm64,
                    Some(ManagedAppRecipeLibc::Musl),
                    "@anthropic-ai/claude-code-linux-arm64-musl",
                    "2.1.286",
                    "2.1.286",
                    "sha512-FZVGE3iU0eFRudjgyooGRsPAUqjqlcJ4dq64g4HDp9Wg6FsUpDFpVsKn9S6phSXogwSyMU3SfiI9oOTKvw4wVA==",
                    "claude",
                ),
                native_recipe(
                    FinalComputerPlatform::Darwin,
                    FinalComputerArch::X64,
                    None,
                    "@anthropic-ai/claude-code-darwin-x64",
                    "2.1.286",
                    "2.1.286",
                    "sha512-RlnglbMpkdvIdKzPphXI+KMwXefKpMJXYGpGAfpTI6XvkDcjgj5j8WXxvoySyl2qTetWOEqjkFB/V8rtW4qp4g==",
                    "claude",
                ),
                native_recipe(
                    FinalComputerPlatform::Darwin,
                    FinalComputerArch::Arm64,
                    None,
                    "@anthropic-ai/claude-code-darwin-arm64",
                    "2.1.286",
                    "2.1.286",
                    "sha512-QlU1+S7cNO1BKzlMJGRR/ZqdsP6c3+QAA2u9EX7dTO6HUo1/RAenn/q+mlyX60MZzTZOjPkAmTt77eYrH1IAwg==",
                    "claude",
                ),
                native_recipe(
                    FinalComputerPlatform::Win32,
                    FinalComputerArch::X64,
                    None,
                    "@anthropic-ai/claude-code-win32-x64",
                    "2.1.286",
                    "2.1.286",
                    "sha512-Cvq6m1e2eP0p47Ze+b6rw+DjXMhLCcT9g8ZKfFDxT0NB9d9mjHcNs6Qjb1oTqbO6AsN3Ie1DIqWt50J7kboz7g==",
                    "claude.exe",
                ),
                native_recipe(
                    FinalComputerPlatform::Win32,
                    FinalComputerArch::Arm64,
                    None,
                    "@anthropic-ai/claude-code-win32-arm64",
                    "2.1.286",
                    "2.1.286",
                    "sha512-d1pLr6/Z+/y4J+9j2AwpsfkKlGzf93cA2nfCbSqV81rciTCZpYYMKG1T0AhtJ2RbfQFicO1/rl1XdLOZAHZn0w==",
                    "claude.exe",
                ),
            ],
        },
    ];
    definitions.extend(MANAGED_ACP_AGENTS.iter().map(|agent| ManagedAppDefinition {
        launcher: launcher(
            agent.id,
            agent.name,
            AppKind::Tty,
            agent.description,
            agent.id.to_string(),
            None,
        ),
        launchable: true,
        hidden_from_app_management: false,
        detection: launcher_detection(),
        recipes: vec![InstallRecipe::NodePackage {
            platforms: vec![
                FinalComputerPlatform::Linux,
                FinalComputerPlatform::Darwin,
                FinalComputerPlatform::Win32,
            ],
            arches: Some(vec![FinalComputerArch::X64, FinalComputerArch::Arm64]),
            privilege: Some(AppInstallPrivilege::User),
            installer: AppInstaller::Npm,
            packages: vec![agent.package.to_string()],
            managed: true,
            version: Some(agent.version.to_string()),
            bin_name: Some(agent.bin_name.to_string()),
        }],
    }));
    definitions.extend([
        ManagedAppDefinition {
            launcher: {
                let mut app = launcher(
                    "terminal-gui",
                    "GUI Terminal",
                    AppKind::Gui,
                    "xterm terminal in an isolated virtual desktop with VNC access.",
                    env_string("TASK_HANDOFF_XTERM_COMMAND", "xterm"),
                    Some(vec!["-geometry".to_string(), "120x32".to_string()]),
                );
                app.display = Some(controlled_instance_protocol::AppDisplayOptions {
                    width: Some(1024),
                    height: Some(768),
                    depth: Some(24),
                });
                app
            },
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![InstallRecipe::SystemPackage {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: None,
                privilege: Some(AppInstallPrivilege::PasswordlessSudo),
                installer: AppInstaller::Apt,
                packages: vec!["xterm".to_string()],
            }],
        },
        ManagedAppDefinition {
            launcher: {
                let mut app = launcher(
                    "chromium",
                    "Browser",
                    AppKind::Gui,
                    "Chromium browser with VNC and CDP endpoints.",
                    env_string("TASK_HANDOFF_CHROMIUM_COMMAND", "chromium"),
                    Some(vec!["about:blank".to_string()]),
                );
                app.display = Some(controlled_instance_protocol::AppDisplayOptions {
                    width: Some(1440),
                    height: Some(900),
                    depth: Some(24),
                });
                app.automation = Some(controlled_instance_protocol::AppAutomationCatalog {
                    kind: "cdp".to_string(),
                    port_arg: Some("--remote-debugging-port={port}".to_string()),
                    endpoint_path: None,
                });
                app
            },
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![InstallRecipe::SystemPackage {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: None,
                privilege: Some(AppInstallPrivilege::PasswordlessSudo),
                installer: AppInstaller::Apt,
                packages: vec!["chromium".to_string(), "chromium-sandbox".to_string()],
            }],
        },
        ManagedAppDefinition {
            launcher: {
                let mut app = launcher(
                    "vscode-web",
                    "VS Code",
                    AppKind::Web,
                    "VS Code Web in the task workspace.",
                    env_string("TASK_HANDOFF_VSCODE_WEB_COMMAND", "code-server"),
                    [
                        "--auth",
                        "none",
                        "--bind-addr",
                        "127.0.0.1:{port}",
                        "--disable-telemetry",
                        "--user-data-dir",
                        "{sessionDir}/user-data",
                        "--extensions-dir",
                        "{sessionDir}/extensions",
                        "{cwd}",
                    ]
                    .into_iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
                    .into(),
                );
                app.web = Some(controlled_instance_protocol::AppWebCatalog {
                    port_arg: None,
                    ready_path: Some("/".to_string()),
                });
                app
            },
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![bundled_recipe()],
        },
    ]);
    if env_flag("TASK_HANDOFF_ENABLE_CC_SWITCH") {
        definitions.push(ManagedAppDefinition {
            launcher: {
                let mut app = launcher(
                    "cc-switch",
                    "CC Switch",
                    AppKind::Gui,
                    "CC Switch desktop app in an isolated virtual desktop.",
                    env_string("TASK_HANDOFF_CC_SWITCH_COMMAND", "cc-switch"),
                    None,
                );
                app.display = Some(controlled_instance_protocol::AppDisplayOptions {
                    width: Some(1440),
                    height: Some(900),
                    depth: Some(24),
                });
                app
            },
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![bundled_recipe()],
        });
    }
    definitions.push(ManagedAppDefinition {
        launcher: launcher(
            "thctl",
            "thctl",
            AppKind::Tty,
            "TaskHandoff Control Plane command line client.",
            env_string("TASK_HANDOFF_THCTL_COMMAND", "thctl"),
            None,
        ),
        launchable: false,
        hidden_from_app_management: false,
        detection: launcher_detection(),
        recipes: vec![InstallRecipe::NodePackage {
            platforms: vec![
                FinalComputerPlatform::Linux,
                FinalComputerPlatform::Darwin,
                FinalComputerPlatform::Win32,
            ],
            arches: Some(vec![FinalComputerArch::X64, FinalComputerArch::Arm64]),
            privilege: Some(AppInstallPrivilege::User),
            installer: AppInstaller::Npm,
            packages: vec!["@task-handoff/thctl".to_string()],
            managed: true,
            version: Some(
                controlled_instance_protocol::thctl_instance_control::THCTL_INSTANCE_CLI_MANAGED_VERSION
                    .to_string(),
            ),
            bin_name: None,
        }],
    });
    definitions.push(crate::remote_desktop::definition());
    if let Some(claude) = definitions
        .iter_mut()
        .find(|definition| definition.launcher.id == "claude")
    {
        claude.launcher.env = Some(BTreeMap::from([(
            "DISABLE_AUTOUPDATER".to_string(),
            "1".to_string(),
        )]));
    }
    if let Some(opencode) = definitions
        .iter_mut()
        .find(|definition| definition.launcher.id == "opencode")
    {
        opencode.launcher.env = Some(BTreeMap::from([(
            "OPENCODE_DISABLE_AUTOUPDATE".to_string(),
            "1".to_string(),
        )]));
    }
    definitions
}

pub fn find_builtin_managed_app(app_id: &str) -> Option<ManagedAppDefinition> {
    builtin_managed_app_definitions()
        .into_iter()
        .find(|definition| definition.launcher.id == app_id)
}

pub fn current_platform() -> FinalComputerPlatform {
    match std::env::consts::OS {
        "linux" => FinalComputerPlatform::Linux,
        "macos" => FinalComputerPlatform::Darwin,
        "windows" => FinalComputerPlatform::Win32,
        "freebsd" => FinalComputerPlatform::Freebsd,
        "openbsd" => FinalComputerPlatform::Openbsd,
        "aix" => FinalComputerPlatform::Aix,
        "solaris" | "illumos" => FinalComputerPlatform::Sunos,
        _ => FinalComputerPlatform::Unknown,
    }
}

pub fn current_arch() -> FinalComputerArch {
    match std::env::consts::ARCH {
        "x86_64" => FinalComputerArch::X64,
        "aarch64" => FinalComputerArch::Arm64,
        "arm" => FinalComputerArch::Arm,
        "x86" => FinalComputerArch::Ia32,
        "powerpc64" => FinalComputerArch::Ppc64,
        "s390x" => FinalComputerArch::S390x,
        "riscv64" => FinalComputerArch::Riscv64,
        _ => FinalComputerArch::Unknown,
    }
}

fn find_executable(
    command: &str,
    app: &controlled_instance_protocol::AppCatalogItem,
) -> Option<PathBuf> {
    resolve_executable(
        command,
        &app.env.clone().unwrap_or_default(),
        app.cwd.as_deref(),
    )
}

pub fn detect_managed_app(definition: &ManagedAppDefinition) -> ManagedAppDetectionResult {
    detect_managed_app_inner(definition, false)
}

pub fn detect_managed_app_with_managed_root(
    definition: &ManagedAppDefinition,
    managed_root: Option<&Path>,
) -> ManagedAppDetectionResult {
    detect_managed_app_with_managed_root_for_target(
        definition,
        managed_root,
        current_platform(),
        current_arch(),
        detect_managed_app_recipe_target(current_platform()),
    )
}

pub fn detect_managed_app_with_managed_root_for_target(
    definition: &ManagedAppDefinition,
    managed_root: Option<&Path>,
    platform: FinalComputerPlatform,
    arch: FinalComputerArch,
    target: ManagedAppRecipeTarget,
) -> ManagedAppDetectionResult {
    detect_managed_app_with_managed_root_for_target_and_env(
        definition,
        managed_root,
        platform,
        arch,
        target,
        None,
    )
}

pub fn detect_managed_app_with_managed_root_for_target_and_env(
    definition: &ManagedAppDefinition,
    managed_root: Option<&Path>,
    platform: FinalComputerPlatform,
    arch: FinalComputerArch,
    target: ManagedAppRecipeTarget,
    environment: Option<&BTreeMap<String, String>>,
) -> ManagedAppDetectionResult {
    let mut scoped = definition.clone();
    if let Some(environment) = environment {
        let env = scoped.launcher.env.get_or_insert_with(BTreeMap::new);
        for (key, value) in environment {
            env.entry(key.clone()).or_insert_with(|| value.clone());
        }
    }
    let Some(root) = managed_root else {
        return detect_managed_app_with_version(&scoped);
    };
    let Some(launcher) = managed_app_launcher_path(root, &scoped, platform, arch, target) else {
        return detect_managed_app_with_version(&scoped);
    };
    let directory = launcher
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| launcher.clone());
    scoped.launcher.command = Some(launcher.display().to_string());
    let env = scoped.launcher.env.get_or_insert_with(BTreeMap::new);
    let current_path = env
        .get("PATH")
        .cloned()
        .or_else(|| std::env::var("PATH").ok())
        .unwrap_or_default();
    env.insert(
        "PATH".to_string(),
        std::iter::once(directory.display().to_string())
            .chain((!current_path.is_empty()).then_some(current_path))
            .collect::<Vec<_>>()
            .join(if cfg!(windows) { ";" } else { ":" }),
    );
    detect_managed_app_inner(&scoped, true)
}

pub fn managed_app_launcher_path(
    root: &Path,
    definition: &ManagedAppDefinition,
    platform: FinalComputerPlatform,
    arch: FinalComputerArch,
    target: ManagedAppRecipeTarget,
) -> Option<PathBuf> {
    definition
        .recipes
        .iter()
        .filter(|recipe| recipe.platforms().contains(&platform))
        .filter(|recipe| {
            recipe
                .arches()
                .map(|arches| arches.contains(&arch))
                .unwrap_or(true)
        })
        .filter(|recipe| {
            recipe
                .libc()
                .map(|libc| target.libc == Some(libc))
                .unwrap_or(true)
        })
        .find_map(|recipe| match recipe {
            InstallRecipe::ArchiveOwnership { install_root, .. }
            | InstallRecipe::Archive { install_root, .. } => {
                let command = definition.launcher.command.as_deref()?;
                if !valid_native_launch_path(command) || !valid_native_launch_path(install_root) {
                    return None;
                }
                Some(root.join(install_root).join(command))
            }
            InstallRecipe::NativePackage { launch_path, .. }
            | InstallRecipe::RegistryNativePackage { launch_path, .. }
                if valid_native_launch_path(launch_path) =>
            {
                Some(managed_native_app_launcher(
                    root,
                    &definition.launcher.id,
                    launch_path,
                ))
            }
            InstallRecipe::NodePackage {
                managed: true,
                bin_name,
                ..
            } => Some(
                root.join("node-package")
                    .join(&definition.launcher.id)
                    .join("node_modules")
                    .join(".bin")
                    .join(bin_name.as_deref().unwrap_or(&definition.launcher.id)),
            ),
            _ => None,
        })
}

pub fn detect_managed_app_with_version(
    definition: &ManagedAppDefinition,
) -> ManagedAppDetectionResult {
    detect_managed_app_inner(definition, true)
}

fn detect_managed_app_inner(
    definition: &ManagedAppDefinition,
    include_version: bool,
) -> ManagedAppDetectionResult {
    let paths = definition
        .detection
        .iter()
        .filter_map(|rule| rule.command(&definition.launcher))
        .filter_map(|command| find_executable(command, &definition.launcher))
        .collect::<Vec<_>>();
    let state = if paths.is_empty() {
        ManagedAppState::NotInstalled
    } else if paths.len() == definition.detection.len() {
        ManagedAppState::Installed
    } else {
        ManagedAppState::Broken
    };
    ManagedAppDetectionResult {
        state,
        executable_paths: paths,
        version: (include_version && state == ManagedAppState::Installed)
            .then(|| {
                definition
                    .detection
                    .iter()
                    .find(|rule| !rule.version_args().is_empty())
                    .and_then(|rule| little_version(rule, &definition.launcher))
            })
            .flatten(),
    }
}

fn little_version(
    rule: &ManagedAppDetectionRule,
    launcher: &controlled_instance_protocol::AppCatalogItem,
) -> Option<String> {
    let command = rule.command(launcher)?;
    let output = command_output_with_timeout(
        command,
        rule.version_args(),
        &launcher.env.clone().unwrap_or_default(),
        launcher.cwd.as_deref(),
        Duration::from_secs(2),
        1024,
    )?;
    if !output.status.success() {
        return None;
    }
    let value = format!(
        "{}{}",
        crate::command_output::decode_output(&output.stdout, cfg!(windows)),
        crate::command_output::decode_output(&output.stderr, cfg!(windows))
    )
    .trim()
    .to_string();
    (!value.is_empty()).then(|| truncate_utf16(&value, 120))
}

fn privilege_rank(privilege: AppInstallPrivilege) -> u8 {
    match privilege {
        AppInstallPrivilege::User => 0,
        AppInstallPrivilege::PasswordlessSudo => 1,
        AppInstallPrivilege::Root => 2,
    }
}

pub fn select_install_recipe(
    definition: &ManagedAppDefinition,
    capabilities: &FinalComputerCapabilities,
) -> InstallRecipeSelection {
    select_install_recipe_with_target(
        definition,
        capabilities,
        detect_managed_app_recipe_target(capabilities.platform),
    )
}

pub fn select_install_recipe_with_target(
    definition: &ManagedAppDefinition,
    capabilities: &FinalComputerCapabilities,
    target: ManagedAppRecipeTarget,
) -> InstallRecipeSelection {
    let platform_matches = definition
        .recipes
        .iter()
        .filter(|recipe| !matches!(recipe, InstallRecipe::ArchiveOwnership { .. }))
        .filter(|recipe| recipe.platforms().contains(&capabilities.platform))
        .collect::<Vec<_>>();
    let arch_matches = platform_matches
        .into_iter()
        .filter(|recipe| {
            recipe
                .arches()
                .map(|arches| arches.contains(&capabilities.arch))
                .unwrap_or(true)
        })
        .collect::<Vec<_>>();
    let libc_matches = arch_matches
        .into_iter()
        .filter(|recipe| {
            recipe
                .libc()
                .map(|libc| target.libc == Some(libc))
                .unwrap_or(true)
        })
        .collect::<Vec<_>>();
    if libc_matches.is_empty() {
        return InstallRecipeSelection {
            recipe: None,
            reason: Some(ManagedAppActionReason {
                code: ManagedAppActionReasonCode::UnsupportedPlatform,
                message: format!(
                    "No built-in recipe supports {}/{}.",
                    platform_name(capabilities.platform),
                    arch_name(capabilities.arch)
                ),
            }),
        };
    }
    let installer_matches = libc_matches
        .into_iter()
        .filter(|recipe| {
            recipe
                .installer()
                .map(|installer| capabilities.installers.contains(&installer))
                .unwrap_or(true)
        })
        .collect::<Vec<_>>();
    if installer_matches.is_empty() {
        return InstallRecipeSelection {
            recipe: None,
            reason: Some(ManagedAppActionReason {
                code: ManagedAppActionReasonCode::InstallerUnavailable,
                message: "The required package installer is unavailable on this computer."
                    .to_string(),
            }),
        };
    }
    let privilege_matches = installer_matches
        .into_iter()
        .filter(|recipe| {
            privilege_rank(capabilities.privilege) >= privilege_rank(recipe.privilege())
        })
        .collect::<Vec<_>>();
    if privilege_matches.is_empty() {
        return InstallRecipeSelection {
            recipe: None,
            reason: Some(ManagedAppActionReason {
                code: ManagedAppActionReasonCode::InsufficientPrivilege,
                message:
                    "The controlled instance does not have the privilege required by this recipe."
                        .to_string(),
            }),
        };
    }
    let writable_matches = privilege_matches
        .into_iter()
        .filter(|recipe| {
            recipe.is_managed_node_package()
                || !matches!(
                    recipe,
                    InstallRecipe::NodePackage {
                        privilege: Some(AppInstallPrivilege::User),
                        ..
                    }
                )
                || capabilities.privilege == AppInstallPrivilege::Root
                || capabilities
                    .installer_access
                    .as_ref()
                    .and_then(|access| access.npm_global_writable)
                    == Some(true)
        })
        .collect::<Vec<_>>();
    if let Some(recipe) = writable_matches.first() {
        return InstallRecipeSelection {
            recipe: Some((*recipe).clone()),
            reason: None,
        };
    }
    InstallRecipeSelection {
        recipe: None,
        reason: Some(ManagedAppActionReason {
            code: ManagedAppActionReasonCode::InstallerNotWritable,
            message: "The npm global installation directory is not writable by this controlled-instance user.".to_string(),
        }),
    }
}

fn platform_name(platform: FinalComputerPlatform) -> &'static str {
    match platform {
        FinalComputerPlatform::Linux => "linux",
        FinalComputerPlatform::Darwin => "darwin",
        FinalComputerPlatform::Win32 => "win32",
        FinalComputerPlatform::Freebsd => "freebsd",
        FinalComputerPlatform::Openbsd => "openbsd",
        FinalComputerPlatform::Aix => "aix",
        FinalComputerPlatform::Sunos => "sunos",
        FinalComputerPlatform::Unknown => "unknown",
    }
}

fn arch_name(arch: FinalComputerArch) -> &'static str {
    match arch {
        FinalComputerArch::X64 => "x64",
        FinalComputerArch::Arm64 => "arm64",
        FinalComputerArch::Arm => "arm",
        FinalComputerArch::Ia32 => "ia32",
        FinalComputerArch::Ppc64 => "ppc64",
        FinalComputerArch::S390x => "s390x",
        FinalComputerArch::Riscv64 => "riscv64",
        FinalComputerArch::Unknown => "unknown",
    }
}

pub fn managed_app_projection(
    definition: &ManagedAppDefinition,
    detection: &ManagedAppDetectionResult,
    capabilities: &FinalComputerCapabilities,
    management_source: Option<ManagedAppManagementSource>,
) -> ManagedAppProjection {
    let selected = select_install_recipe(definition, capabilities);
    let source = management_source.unwrap_or_else(|| {
        if detection.state == ManagedAppState::NotInstalled {
            ManagedAppManagementSource::None
        } else if matches!(selected.recipe, Some(InstallRecipe::Bundled { .. })) {
            ManagedAppManagementSource::Bundled
        } else if selected.recipe.is_some() {
            ManagedAppManagementSource::Recipe
        } else {
            ManagedAppManagementSource::External
        }
    });
    let state = if detection.state == ManagedAppState::NotInstalled && selected.recipe.is_none() {
        ManagedAppState::Unsupported
    } else {
        detection.state
    };
    let bundled = matches!(selected.recipe, Some(InstallRecipe::Bundled { .. }));
    let can_install =
        state == ManagedAppState::NotInstalled && selected.recipe.is_some() && !bundled;
    let can_uninstall = matches!(state, ManagedAppState::Installed | ManagedAppState::Broken)
        && !bundled
        && source == ManagedAppManagementSource::Recipe;
    let can_update = can_uninstall && selected.recipe.is_some();
    let install_reason = if can_install {
        None
    } else if bundled {
        Some(reason(
            Bundled,
            "This app is supplied with the controlled computer.",
        ))
    } else if matches!(state, ManagedAppState::Installed | ManagedAppState::Broken) {
        Some(reason(AlreadyInstalled, "This app is already present."))
    } else {
        selected.reason.clone()
    };
    let uninstall_reason = if can_uninstall {
        None
    } else if bundled {
        Some(reason(
            Bundled,
            "Bundled apps cannot be removed by app management.",
        ))
    } else if source == ManagedAppManagementSource::External {
        Some(reason(
            ExternallyManaged,
            "This app was installed outside App management and must be removed with its original installer.",
        ))
    } else if matches!(
        state,
        ManagedAppState::NotInstalled | ManagedAppState::Unsupported
    ) {
        Some(reason(NotInstalled, "This app is not installed."))
    } else {
        selected.reason.clone()
    };
    let update_reason = if can_update {
        None
    } else if bundled {
        Some(reason(
            Bundled,
            "Bundled apps are supplied with the controlled computer and cannot be updated by app management.",
        ))
    } else if source == ManagedAppManagementSource::External {
        Some(reason(
            ExternallyManaged,
            "This app was installed outside App management and must be updated with its original installer.",
        ))
    } else if matches!(
        state,
        ManagedAppState::NotInstalled | ManagedAppState::Unsupported
    ) {
        Some(reason(NotInstalled, "This app is not installed."))
    } else {
        selected.reason.clone()
    };
    ManagedAppProjection {
        target_version: None,
        id: definition.launcher.id.clone(),
        name: definition.launcher.name.clone(),
        kind: definition.launcher.kind,
        description: definition.launcher.description.clone(),
        state,
        management_source: source,
        version: detection.version.clone(),
        can_install,
        can_uninstall,
        can_update: Some(can_update),
        install_reason,
        uninstall_reason,
        update_reason,
        update_check: None,
        active_job_id: None,
    }
}

fn reason(code: ManagedAppActionReasonCode, message: &str) -> ManagedAppActionReason {
    ManagedAppActionReason {
        code,
        message: message.to_string(),
    }
}

use ManagedAppActionReasonCode::{AlreadyInstalled, Bundled, ExternallyManaged, NotInstalled};

fn managed_command_invocation(
    command: &str,
    args: &[String],
    overrides: &BTreeMap<String, String>,
    cwd: Option<&str>,
) -> Option<CommandInvocation> {
    let mut resolver = ExecutableResolverOptions::default();
    resolver.env.extend(overrides.clone());
    if let Some(cwd) = cwd {
        resolver.cwd = PathBuf::from(cwd);
    }
    let invocation =
        command_invocation(command, args, &CommandInvocationOptions::from(resolver)).ok()?;
    invocation.resolver.is_some().then_some(invocation)
}

fn command_output_with_timeout(
    executable: &str,
    args: &[String],
    overrides: &BTreeMap<String, String>,
    cwd: Option<&str>,
    timeout: Duration,
    max_bytes: usize,
) -> Option<std::process::Output> {
    let invocation = managed_command_invocation(executable, args, overrides, cwd)?;
    let mut command = std::process::Command::new(invocation.executable);
    command
        .args(invocation.args)
        .envs(invocation.env)
        .stdin(Stdio::null());
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut output = child.wait_with_output().ok()?;
    output.stdout.truncate(max_bytes);
    output.stderr.truncate(max_bytes);
    Some(output)
}

async fn quick_command(name: &str, args: &[&str]) -> Option<std::process::Output> {
    let args = args.iter().map(ToString::to_string).collect::<Vec<_>>();
    let invocation = managed_command_invocation(name, &args, &BTreeMap::new(), None)?;
    let output = tokio::time::timeout(
        Duration::from_secs(2),
        Command::new(invocation.executable)
            .args(invocation.args)
            .envs(invocation.env)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    Some(output)
}

fn command_available(name: &str) -> bool {
    resolve_executable(name, &BTreeMap::new(), None).is_some()
}

fn path_writable_or_creatable(value: &Path) -> bool {
    let mut candidate = value;
    while !candidate.exists() {
        let Some(parent) = candidate.parent() else {
            return false;
        };
        if parent == candidate {
            break;
        }
        candidate = parent;
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(path) = std::ffi::CString::new(candidate.as_os_str().as_bytes()) else {
            return false;
        };
        unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
    }
    #[cfg(not(unix))]
    {
        std::fs::metadata(candidate)
            .map(|metadata| !metadata.permissions().readonly())
            .unwrap_or(false)
    }
}

pub fn detect_final_computer_capabilities_sync() -> FinalComputerCapabilities {
    let platform = current_platform();
    let arch = current_arch();
    let installers = [
        AppInstaller::Apt,
        AppInstaller::Dnf,
        AppInstaller::Brew,
        AppInstaller::Npm,
    ]
    .into_iter()
    .filter(|installer| command_available(installer.as_str()))
    .collect::<Vec<_>>();
    let uid = {
        #[cfg(unix)]
        unsafe {
            libc::geteuid()
        }
        #[cfg(not(unix))]
        1
    };
    let privilege = if uid == 0 {
        AppInstallPrivilege::Root
    } else {
        let sudo = command_output_with_timeout(
            "sudo",
            &["-n".to_string(), "true".to_string()],
            &BTreeMap::new(),
            None,
            Duration::from_secs(2),
            1024,
        );
        if sudo.is_some_and(|output| output.status.success()) {
            AppInstallPrivilege::PasswordlessSudo
        } else {
            AppInstallPrivilege::User
        }
    };
    let installer_access = if installers.contains(&AppInstaller::Npm) {
        let read = |args: &[String]| -> String {
            command_output_with_timeout(
                "npm",
                args,
                &BTreeMap::new(),
                None,
                Duration::from_secs(2),
                1024 * 1024,
            )
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .unwrap_or_default()
        };
        let prefix = read(&["prefix".to_string(), "--global".to_string()]);
        let root = read(&["root".to_string(), "--global".to_string()]);
        let writable = !prefix.is_empty()
            && !root.is_empty()
            && Path::new(&prefix).is_absolute()
            && Path::new(&root).is_absolute()
            && {
                let bin = if platform == FinalComputerPlatform::Win32 {
                    PathBuf::from(&prefix)
                } else {
                    Path::new(&prefix).join("bin")
                };
                path_writable_or_creatable(Path::new(&root)) && path_writable_or_creatable(&bin)
            };
        Some(AppInstallerAccess {
            npm_global_writable: Some(writable),
        })
    } else {
        None
    };
    FinalComputerCapabilities {
        platform,
        arch,
        installers,
        privilege,
        installer_access,
    }
}

async fn passwordless_sudo() -> bool {
    #[cfg(unix)]
    {
        quick_command("sudo", &["-n", "true"])
            .await
            .map(|output| output.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    false
}

pub async fn detect_final_computer_capabilities() -> FinalComputerCapabilities {
    let platform = current_platform();
    let arch = current_arch();
    let installers = [
        AppInstaller::Apt,
        AppInstaller::Dnf,
        AppInstaller::Brew,
        AppInstaller::Npm,
    ]
    .into_iter()
    .filter(|installer| command_available(installer.as_str()))
    .collect::<Vec<_>>();
    let uid = {
        #[cfg(unix)]
        unsafe {
            libc::geteuid()
        }
        #[cfg(not(unix))]
        1
    };
    let privilege = if uid == 0 {
        AppInstallPrivilege::Root
    } else if passwordless_sudo().await {
        AppInstallPrivilege::PasswordlessSudo
    } else {
        AppInstallPrivilege::User
    };
    let installer_access = if installers.contains(&AppInstaller::Npm) {
        let prefix = quick_command("npm", &["prefix", "--global"]).await;
        let root = quick_command("npm", &["root", "--global"]).await;
        let prefix = prefix
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .unwrap_or_default();
        let root = root
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .unwrap_or_default();
        let writable = if prefix.is_empty()
            || root.is_empty()
            || !Path::new(&prefix).is_absolute()
            || !Path::new(&root).is_absolute()
        {
            false
        } else {
            let bin = if platform == FinalComputerPlatform::Win32 {
                PathBuf::from(&prefix)
            } else {
                Path::new(&prefix).join("bin")
            };
            path_writable_or_creatable(Path::new(&root)) && path_writable_or_creatable(&bin)
        };
        Some(AppInstallerAccess {
            npm_global_writable: Some(writable),
        })
    } else {
        None
    };
    FinalComputerCapabilities {
        platform,
        arch,
        installers,
        privilege,
        installer_access,
    }
}

async fn ownership_command(executable: &str, args: &[String]) -> Option<(i32, String, String)> {
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    let output = quick_command(executable, &args).await?;
    Some((
        output.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&output.stdout).to_string(),
        String::from_utf8_lossy(&output.stderr).to_string(),
    ))
}

fn resolved_path(value: &Path) -> PathBuf {
    std::fs::canonicalize(value).unwrap_or_else(|_| value.to_path_buf())
}

fn path_inside(candidate: &Path, root: &Path) -> bool {
    candidate == root || candidate.starts_with(root)
}

async fn node_package_owns_executable(
    recipe: &InstallRecipe,
    detection: &ManagedAppDetectionResult,
    capabilities: &FinalComputerCapabilities,
) -> bool {
    let InstallRecipe::NodePackage {
        installer,
        packages,
        privilege: Some(privilege),
        ..
    } = recipe
    else {
        return false;
    };
    let response = if capabilities.privilege == AppInstallPrivilege::PasswordlessSudo
        && *privilege != AppInstallPrivilege::User
    {
        ownership_command(
            "sudo",
            &[
                "-n".to_string(),
                installer.as_str().to_string(),
                "root".to_string(),
                "--global".to_string(),
            ],
        )
        .await
    } else {
        ownership_command(
            installer.as_str(),
            &["root".to_string(), "--global".to_string()],
        )
        .await
    };
    let Some((0, stdout, _)) = response else {
        return false;
    };
    let npm_root = PathBuf::from(stdout.trim());
    if !npm_root.is_absolute() {
        return false;
    }
    let detected = detection
        .executable_paths
        .iter()
        .map(|path| resolved_path(path))
        .collect::<Vec<_>>();
    for package_name in packages {
        let package_root = package_name
            .split('/')
            .filter(|segment| !segment.is_empty())
            .fold(npm_root.clone(), |path, segment| path.join(segment));
        let Ok(raw) = std::fs::read_to_string(package_root.join("package.json")) else {
            continue;
        };
        let Ok(Value::Object(record)) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let default_bin = package_name.rsplit('/').next().unwrap_or(package_name);
        let bin = match record.get("bin") {
            Some(Value::String(value)) => {
                BTreeMap::from([(default_bin.to_string(), value.clone())])
            }
            Some(Value::Object(values)) => values
                .iter()
                .filter_map(|(name, value)| {
                    value
                        .as_str()
                        .map(|value| (name.clone(), value.to_string()))
                })
                .collect(),
            _ => BTreeMap::new(),
        };
        let owned = bin
            .values()
            .map(|value| package_root.join(value))
            .filter(|value| path_inside(value, &package_root))
            .map(|value| resolved_path(&value))
            .collect::<Vec<_>>();
        if detected.iter().any(|candidate| owned.contains(candidate)) {
            return true;
        }
        if capabilities.platform == FinalComputerPlatform::Win32 {
            let prefix = npm_root.parent().unwrap_or(&npm_root);
            let names = bin.keys().collect::<std::collections::HashSet<_>>();
            if detection.executable_paths.iter().any(|candidate| {
                candidate.parent() == Some(prefix)
                    && candidate
                        .file_stem()
                        .and_then(|value| value.to_str())
                        .map(|value| names.contains(&value.to_string()))
                        .unwrap_or(false)
            }) {
                return true;
            }
        }
    }
    false
}

async fn system_package_owns_executable(
    recipe: &InstallRecipe,
    detection: &ManagedAppDetectionResult,
) -> bool {
    let InstallRecipe::SystemPackage {
        installer,
        packages,
        ..
    } = recipe
    else {
        return false;
    };
    let candidates = detection
        .executable_paths
        .iter()
        .flat_map(|path| [path.clone(), resolved_path(path)])
        .collect::<Vec<_>>();
    match installer {
        AppInstaller::Apt => {
            for candidate in candidates {
                let Some((0, stdout, _)) = ownership_command(
                    "dpkg-query",
                    &["--search".to_string(), candidate.display().to_string()],
                )
                .await
                else {
                    continue;
                };
                if stdout.lines().any(|line| {
                    let package = line.split(':').next().unwrap_or_default();
                    let package = package
                        .rsplit_once(':')
                        .map(|(name, _)| name)
                        .unwrap_or(package);
                    packages.iter().any(|expected| expected == package)
                }) {
                    return true;
                }
            }
            false
        }
        AppInstaller::Dnf => {
            for candidate in candidates {
                let Some((0, stdout, _)) = ownership_command(
                    "rpm",
                    &[
                        "-qf".to_string(),
                        candidate.display().to_string(),
                        "--qf".to_string(),
                        "%{NAME}".to_string(),
                    ],
                )
                .await
                else {
                    continue;
                };
                if packages.iter().any(|package| package == stdout.trim()) {
                    return true;
                }
            }
            false
        }
        AppInstaller::Brew => {
            for package in packages {
                let Some((0, stdout, _)) =
                    ownership_command("brew", &["--prefix".to_string(), package.clone()]).await
                else {
                    continue;
                };
                let prefix = resolved_path(Path::new(stdout.trim()));
                if candidates
                    .iter()
                    .any(|candidate| path_is_inside(candidate, &prefix))
                {
                    return true;
                }
            }
            false
        }
        AppInstaller::Npm => false,
    }
}

fn path_is_inside(candidate: &Path, root: &Path) -> bool {
    let candidate = resolved_path(candidate);
    path_inside(&candidate, root)
}

pub async fn detect_managed_app_ownership(
    definition: &ManagedAppDefinition,
    detection: &ManagedAppDetectionResult,
    capabilities: &FinalComputerCapabilities,
) -> ManagedAppOwnership {
    detect_managed_app_ownership_with_context(definition, detection, capabilities, None).await
}

pub async fn detect_managed_app_ownership_with_context(
    definition: &ManagedAppDefinition,
    detection: &ManagedAppDetectionResult,
    capabilities: &FinalComputerCapabilities,
    context: Option<&ManagedAppOwnershipContext<'_>>,
) -> ManagedAppOwnership {
    if detection.state == ManagedAppState::NotInstalled {
        return ManagedAppOwnership {
            source: ManagedAppManagementSource::None,
            recipe: None,
        };
    }
    let viable = definition
        .recipes
        .iter()
        .filter(|recipe| {
            if matches!(recipe, InstallRecipe::ArchiveOwnership { .. }) {
                return recipe.platforms().contains(&capabilities.platform)
                    && recipe
                        .arches()
                        .is_none_or(|arches| arches.contains(&capabilities.arch))
                    && privilege_rank(capabilities.privilege)
                        >= privilege_rank(recipe.privilege());
            }
            select_install_recipe(
                &ManagedAppDefinition {
                    recipes: vec![(*recipe).clone()],
                    ..definition.clone()
                },
                capabilities,
            )
            .recipe
            .is_some()
        })
        .cloned()
        .collect::<Vec<_>>();
    if let Some(recipe) = viable
        .iter()
        .find(|recipe| matches!(recipe, InstallRecipe::Bundled { .. }))
    {
        return ManagedAppOwnership {
            source: ManagedAppManagementSource::Bundled,
            recipe: Some(recipe.clone()),
        };
    }
    for recipe in viable {
        let owned = match &recipe {
            InstallRecipe::NodePackage { .. } if recipe.is_managed_node_package() => context
                .is_some_and(|context| {
                    let root = absolute_normalized(
                        &resolved_path(context.install_base_dir)
                            .join("node-package")
                            .join(&definition.launcher.id),
                    );
                    !detection.executable_paths.is_empty()
                        && detection
                            .executable_paths
                            .iter()
                            .all(|path| path_is_inside(path, &root))
                }),
            InstallRecipe::NodePackage { .. } => {
                node_package_owns_executable(&recipe, detection, capabilities).await
            }
            InstallRecipe::SystemPackage { .. } => {
                system_package_owns_executable(&recipe, detection).await
            }
            InstallRecipe::NativePackage { launch_path, .. }
            | InstallRecipe::RegistryNativePackage { launch_path, .. } => {
                context.is_some_and(|context| {
                    native_package_owns_executable(
                        &definition.launcher.id,
                        launch_path,
                        detection,
                        context,
                    )
                })
            }
            InstallRecipe::ArchiveOwnership { install_root, .. }
            | InstallRecipe::Archive { install_root, .. } => context.is_some_and(|context| {
                archive_manifest_owns_executable(
                    &definition.launcher.id,
                    install_root,
                    detection,
                    context,
                )
            }),
            InstallRecipe::Bundled { .. } => false,
        };
        if owned {
            return ManagedAppOwnership {
                source: ManagedAppManagementSource::Recipe,
                recipe: Some(recipe),
            };
        }
    }
    ManagedAppOwnership {
        source: ManagedAppManagementSource::External,
        recipe: None,
    }
}

fn native_package_owns_executable(
    app_id: &str,
    launch_path: &str,
    detection: &ManagedAppDetectionResult,
    context: &ManagedAppOwnershipContext<'_>,
) -> bool {
    if !valid_native_launch_path(launch_path) || detection.executable_paths.is_empty() {
        return false;
    }
    let Some(manifest) = read_native_app_manifest(context.install_base_dir, app_id) else {
        return false;
    };
    if manifest.launch_path != launch_path {
        return false;
    }
    let root = absolute_normalized(&managed_native_app_root(context.install_base_dir, app_id));
    let manifest_root = absolute_normalized(&manifest.install_root);
    let launcher = absolute_normalized(&managed_native_app_launcher(
        context.install_base_dir,
        app_id,
        launch_path,
    ));
    if manifest_root != root || !path_inside(&launcher, &root) {
        return false;
    }
    detection
        .executable_paths
        .iter()
        .all(|candidate| absolute_normalized(candidate) == launcher)
}

fn archive_manifest_owns_executable(
    app_id: &str,
    install_root: &str,
    detection: &ManagedAppDetectionResult,
    context: &ManagedAppOwnershipContext<'_>,
) -> bool {
    let expected_root = absolute_normalized(&context.install_base_dir.join(install_root));
    let manifest_file = context
        .state_dir
        .join("manifests")
        .join(format!("{app_id}.json"));
    let Ok(raw) = std::fs::read_to_string(manifest_file) else {
        return false;
    };
    let Ok(Value::Object(record)) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    if record.get("installRoot").and_then(Value::as_str)
        != Some(expected_root.to_string_lossy().as_ref())
    {
        return false;
    }
    let Some(files) = record.get("files").and_then(Value::as_array) else {
        return false;
    };
    let owned = files
        .iter()
        .map(manifest_value_string)
        .map(|relative| absolute_normalized(&expected_root.join(relative)))
        .filter(|path| path.starts_with(&expected_root))
        .collect::<BTreeSet<_>>();
    detection
        .executable_paths
        .iter()
        .map(|path| absolute_normalized(path))
        .any(|path| owned.contains(&path))
}

fn manifest_value_string(value: &Value) -> String {
    value
        .as_str()
        .map(ToString::to_string)
        .unwrap_or_else(|| value.to_string())
}

fn absolute_normalized(path: &Path) -> PathBuf {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

pub fn is_launchable_managed_definition(definition: &ManagedAppDefinition) -> bool {
    definition.launchable
}

pub fn validate_managed_definition(
    definition: &ManagedAppDefinition,
) -> Result<(), AppRuntimeError> {
    if definition.launcher.id.is_empty() {
        return Err(AppRuntimeError::catalog_invalid(
            "Managed app id must not be empty.",
        ));
    }
    if definition.detection.is_empty() {
        return Err(AppRuntimeError::catalog_invalid(
            "Managed app detection must not be empty.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_apps_use_private_roots_with_package_bin_names() {
        let definitions = builtin_managed_app_definitions();
        let root = Path::new("/private/apps");
        for (id, bin_name, package, version) in [
            ("gemini", "gemini", "@google/gemini-cli", "0.71.1"),
            ("commandcode", "cmd", "command-code", "1.93.2"),
            ("dsh", "dsh", "@deepseek-ai/dsh", "0.2.2-rc.5"),
        ] {
            let definition = definitions
                .iter()
                .find(|definition| definition.launcher.id == id)
                .unwrap();
            assert!(definition
                .launcher
                .description
                .as_deref()
                .is_some_and(|description| description.ends_with("ACP.")));
            assert!(matches!(
                &definition.recipes[0],
                InstallRecipe::NodePackage {
                    packages,
                    version: Some(installed_version),
                    managed: true,
                    bin_name: Some(installed_bin),
                    ..
                } if packages == &vec![package.to_string()]
                    && installed_version == version
                    && installed_bin == bin_name
            ));
            let target = ManagedAppRecipeTarget { libc: None };
            assert_eq!(
                managed_app_launcher_path(
                    root,
                    definition,
                    FinalComputerPlatform::Linux,
                    FinalComputerArch::X64,
                    target
                ),
                Some(
                    root.join("node-package")
                        .join(id)
                        .join("node_modules/.bin")
                        .join(bin_name)
                )
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn managed_version_detection_keeps_the_resolvers_launch_environment() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().expect("tempdir");
        let bin = root.path().join("nvm-bin");
        std::fs::create_dir_all(&bin).expect("bin");
        for (name, script) in [
            ("parity-version", "#!/bin/sh\nexec parity-helper\n"),
            ("parity-helper", "#!/bin/sh\nprintf '1.2.3\\n'\n"),
        ] {
            let path = bin.join(name);
            std::fs::write(&path, script).expect("script");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
                .expect("executable");
        }
        let launcher = serde_json::from_value(serde_json::json!({
            "id": "parity", "name": "Parity", "kind": "tty", "command": "parity-version",
            "env": {"PATH": root.path().join("empty"), "NVM_BIN": bin}
        }))
        .expect("launcher");
        let rule = ManagedAppDetectionRule::LauncherExecutable {
            version_args: vec!["--version".to_string()],
        };
        assert_eq!(little_version(&rule, &launcher).as_deref(), Some("1.2.3"));
    }

    #[cfg(unix)]
    #[test]
    fn managed_node_package_version_probe_uses_runtime_environment() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().expect("tempdir");
        let package_bin = root.path().join("node-package/tool/node_modules/.bin");
        std::fs::create_dir_all(&package_bin).expect("package bin");
        let tool = package_bin.join("tool");
        std::fs::write(&tool, "#!/usr/bin/env node\nconsole.log('host-node');\n")
            .expect("tool launcher");
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755))
            .expect("tool executable");
        let private_bin = root.path().join("private-bin");
        std::fs::create_dir_all(&private_bin).expect("private bin");
        let node = private_bin.join("node");
        std::fs::write(&node, "#!/bin/sh\nprintf 'private-node 1.2.3\\n'\n").expect("private node");
        std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755))
            .expect("private node executable");
        let definition = ManagedAppDefinition {
            launcher: serde_json::from_value(serde_json::json!({
                "id": "tool", "name": "Tool", "kind": "tty", "command": "tool"
            }))
            .expect("launcher"),
            launchable: false,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![InstallRecipe::NodePackage {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: Some(vec![FinalComputerArch::X64]),
                privilege: Some(AppInstallPrivilege::User),
                installer: AppInstaller::Npm,
                packages: vec!["@vendor/tool".to_string()],
                managed: true,
                version: Some("1.2.3".to_string()),
                bin_name: None,
            }],
        };
        let environment = BTreeMap::from([("PATH".to_string(), private_bin.display().to_string())]);

        let detection = detect_managed_app_with_managed_root_for_target_and_env(
            &definition,
            Some(root.path()),
            FinalComputerPlatform::Linux,
            FinalComputerArch::X64,
            ManagedAppRecipeTarget { libc: None },
            Some(&environment),
        );

        assert_eq!(detection.state, ManagedAppState::Installed);
        assert_eq!(detection.version.as_deref(), Some("private-node 1.2.3"));
    }

    #[cfg(unix)]
    #[test]
    fn managed_root_detection_includes_the_installed_version() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().expect("tempdir");
        let launcher = root.path().join("app/bin/managed-version");
        std::fs::create_dir_all(launcher.parent().expect("launcher parent")).expect("bin");
        std::fs::write(
            &launcher,
            "#!/bin/sh\nprintf '1.2.3\\n'\nprintf 'build 7\\n' >&2\n",
        )
        .expect("launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        let definition = ManagedAppDefinition {
            launcher: serde_json::from_value(serde_json::json!({
                "id": "managed-version",
                "name": "Managed Version",
                "kind": "tty",
                "command": "bin/managed-version"
            }))
            .expect("launcher"),
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![InstallRecipe::Archive {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: Some(vec![FinalComputerArch::X64]),
                privilege: Some(AppInstallPrivilege::User),
                url: "https://example.invalid/managed-version.tar.gz".to_string(),
                sha256: "0".repeat(64),
                format: "tar.gz".to_string(),
                install_root: "app".to_string(),
            }],
        };

        let detection = detect_managed_app_with_managed_root_for_target(
            &definition,
            Some(root.path()),
            FinalComputerPlatform::Linux,
            FinalComputerArch::X64,
            ManagedAppRecipeTarget { libc: None },
        );

        assert_eq!(detection.state, ManagedAppState::Installed);
        assert_eq!(detection.version.as_deref(), Some("1.2.3\nbuild 7"));
    }

    #[cfg(unix)]
    #[test]
    fn managed_root_falls_back_to_version_for_bundled_apps() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().expect("tempdir");
        let launcher = root.path().join("bundled-version");
        std::fs::write(&launcher, "#!/bin/sh\nprintf '4.5.6\\n'\n").expect("launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        let definition = ManagedAppDefinition {
            launcher: serde_json::from_value(serde_json::json!({
                "id": "bundled-version",
                "name": "Bundled Version",
                "kind": "tty",
                "command": launcher.display().to_string()
            }))
            .expect("launcher"),
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![bundled_recipe()],
        };

        let detection = detect_managed_app_with_managed_root_for_target(
            &definition,
            Some(root.path()),
            FinalComputerPlatform::Linux,
            FinalComputerArch::X64,
            ManagedAppRecipeTarget { libc: None },
        );

        assert_eq!(detection.state, ManagedAppState::Installed);
        assert_eq!(detection.version.as_deref(), Some("4.5.6"));
    }

    fn capabilities(privilege: AppInstallPrivilege) -> FinalComputerCapabilities {
        FinalComputerCapabilities {
            platform: FinalComputerPlatform::Linux,
            arch: FinalComputerArch::X64,
            installers: vec![AppInstaller::Npm],
            privilege,
            installer_access: Some(AppInstallerAccess {
                npm_global_writable: Some(true),
            }),
        }
    }

    #[test]
    fn builtin_definitions_keep_launchable_and_management_only_apps_distinct() {
        let definitions = builtin_managed_app_definitions();
        assert!(definitions
            .iter()
            .any(|item| item.launcher.id == "thctl" && !item.launchable));
        assert!(definitions
            .iter()
            .any(|item| item.launcher.id == "codex" && item.launchable));
        assert_eq!(
            definitions.last().map(|item| item.launcher.id.as_str()),
            Some("remote-desktop")
        );
        let codex = find_builtin_managed_app("codex").expect("codex");
        let codex_recipe = &codex.recipes[0];
        assert!(matches!(codex_recipe, InstallRecipe::NativePackage { .. }));
        assert_eq!(codex_recipe.kind(), "native-package");
        assert_eq!(codex_recipe.version(), Some("0.165.0"));
        assert_eq!(codex_recipe.packages(), &["@openai/codex".to_string()]);
        assert_eq!(codex.recipes.len(), 6);
        let opencode = find_builtin_managed_app("opencode").expect("opencode");
        assert!(matches!(
            opencode.recipes[0],
            InstallRecipe::NativePackage { .. }
        ));
        assert_eq!(opencode.recipes[0].version(), Some("1.18.30"));
        assert_eq!(opencode.recipes.len(), 8);
        let claude = find_builtin_managed_app("claude").expect("claude");
        assert!(claude.hidden_from_app_management);
        assert!(matches!(
            claude.recipes[0],
            InstallRecipe::NativePackage { .. }
        ));
        assert_eq!(claude.recipes[0].version(), Some("2.1.286"));
        assert_eq!(claude.recipes.len(), 8);
        assert_eq!(
            claude
                .recipes
                .iter()
                .filter(|recipe| recipe
                    .libc()
                    .is_some_and(|libc| libc == ManagedAppRecipeLibc::Musl))
                .count(),
            2
        );
    }

    #[test]
    fn managed_recipes_do_not_require_a_writable_global_npm_prefix() {
        let caps = FinalComputerCapabilities {
            installer_access: Some(AppInstallerAccess {
                npm_global_writable: Some(false),
            }),
            ..capabilities(AppInstallPrivilege::User)
        };
        let codex = find_builtin_managed_app("codex").expect("codex");
        assert!(select_install_recipe(&codex, &caps).recipe.is_some());
        let thctl = find_builtin_managed_app("thctl").expect("thctl");
        let selection = select_install_recipe(&thctl, &caps);
        assert!(selection
            .recipe
            .as_ref()
            .is_some_and(InstallRecipe::is_managed_node_package));
    }

    #[test]
    fn windows_selects_npm_recipes_for_thctl_and_acp_agents() {
        let caps = FinalComputerCapabilities {
            platform: FinalComputerPlatform::Win32,
            ..capabilities(AppInstallPrivilege::User)
        };
        for id in ["thctl", "gemini", "commandcode", "dsh"] {
            let definition = find_builtin_managed_app(id).expect(id);
            let selection = select_install_recipe(&definition, &caps);
            assert!(
                selection
                    .recipe
                    .as_ref()
                    .is_some_and(InstallRecipe::is_managed_node_package),
                "{id} should select a managed npm recipe on Windows"
            );
        }
    }

    #[test]
    fn recipe_selection_prefers_the_first_privilege_compatible_recipe() {
        let definition = find_builtin_managed_app("codex").expect("codex");
        let selected = select_install_recipe(&definition, &capabilities(AppInstallPrivilege::User));
        assert_eq!(
            selected.recipe.as_ref().map(InstallRecipe::kind),
            Some("native-package")
        );
        assert_eq!(
            selected.recipe.as_ref().map(InstallRecipe::privilege),
            Some(AppInstallPrivilege::User)
        );

        let unsupported = FinalComputerCapabilities {
            platform: FinalComputerPlatform::Sunos,
            ..capabilities(AppInstallPrivilege::User)
        };
        let selected = select_install_recipe(&definition, &unsupported);
        assert!(selected.recipe.is_none());
        assert_eq!(
            selected.reason.map(|reason| reason.code),
            Some(ManagedAppActionReasonCode::UnsupportedPlatform)
        );
    }

    #[test]
    fn projections_disable_bundled_management_actions() {
        let definition = find_builtin_managed_app("terminal-tty").expect("terminal");
        assert!(definition
            .detection
            .iter()
            .all(|rule| rule.version_args().is_empty()));
        let detection = detect_managed_app_with_version(&definition);
        assert_eq!(detection.version, None);
        let projection = managed_app_projection(
            &definition,
            &detection,
            &capabilities(AppInstallPrivilege::User),
            None,
        );
        assert!(!projection.can_install);
        assert!(!projection.can_uninstall);
        assert_eq!(
            projection.update_reason.map(|reason| reason.code),
            Some(Bundled)
        );
    }

    #[test]
    fn native_recipe_selection_distinguishes_linux_libc_variants() {
        let opencode = find_builtin_managed_app("opencode").expect("opencode");
        let caps = capabilities(AppInstallPrivilege::User);
        for (libc, expected) in [
            (ManagedAppRecipeLibc::Gnu, "opencode-linux-x64-baseline"),
            (
                ManagedAppRecipeLibc::Musl,
                "opencode-linux-x64-baseline-musl",
            ),
        ] {
            let selected = select_install_recipe_with_target(
                &opencode,
                &caps,
                ManagedAppRecipeTarget { libc: Some(libc) },
            );
            let Some(InstallRecipe::NativePackage {
                package,
                libc: Some(selected_libc),
                ..
            }) = selected.recipe
            else {
                panic!("expected a libc-specific native recipe");
            };
            assert_eq!(package, expected);
            assert_eq!(selected_libc, libc);
        }
    }

    #[tokio::test]
    async fn archive_manifests_establish_recipe_ownership() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("apps");
        let install_root = install_base_dir.join("example");
        std::fs::create_dir_all(state_dir.join("manifests")).expect("manifest directory");
        std::fs::write(
            state_dir.join("manifests").join("example.json"),
            serde_json::json!({
                "schemaVersion": 1,
                "appId": "example",
                "installRoot": install_root,
                "files": ["bin/example"],
            })
            .to_string(),
        )
        .expect("manifest");
        let definition = ManagedAppDefinition {
            launcher: launcher(
                "example",
                "Example",
                AppKind::Tty,
                "Example app",
                "example".to_string(),
                None,
            ),
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![InstallRecipe::Archive {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: Some(vec![FinalComputerArch::X64]),
                privilege: None,
                url: "https://example.invalid/example.tar.gz".to_string(),
                sha256: "0".repeat(64),
                format: "tar.gz".to_string(),
                install_root: "example".to_string(),
            }],
        };
        let detection = ManagedAppDetectionResult {
            state: ManagedAppState::Installed,
            executable_paths: vec![install_root.join("bin").join("example")],
            version: None,
        };
        let ownership = detect_managed_app_ownership_with_context(
            &definition,
            &detection,
            &capabilities(AppInstallPrivilege::User),
            Some(&ManagedAppOwnershipContext {
                state_dir: &state_dir,
                install_base_dir: &install_base_dir,
            }),
        )
        .await;
        assert_eq!(ownership.source, ManagedAppManagementSource::Recipe);
    }

    #[tokio::test]
    async fn native_manifests_establish_recipe_ownership_only_for_the_owned_launcher() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("apps");
        let install_root = install_base_dir.join("native").join("example");
        let launcher_path = install_root.join("bin").join("example");
        std::fs::create_dir_all(launcher_path.parent().expect("launcher directory"))
            .expect("launcher directory");
        std::fs::write(&launcher_path, "#!/bin/sh\nexit 0\n").expect("launcher");
        std::fs::write(
            install_root.join("managed-app.json"),
            serde_json::json!({
                "schemaVersion": 1,
                "appId": "example",
                "version": "1.2.3",
                "package": "example-native",
                "packageVersion": "1.2.3",
                "integrity": "sha512-FotDc7bVHwaommtsdDP8PPrH0a5IwC/t8H/LhdEcH4EBqgeYFRCtptiHcuwgvNRCLbTbOyFE/Ur6GzYCljgaSQ==",
                "installRoot": install_root,
                "launchPath": "bin/example",
                "files": ["bin/example", "managed-app.json"],
            })
            .to_string(),
        )
        .expect("manifest");
        let definition = ManagedAppDefinition {
            launcher: launcher(
                "example",
                "Example",
                AppKind::Tty,
                "Example app",
                "example".to_string(),
                None,
            ),
            launchable: true,
            hidden_from_app_management: false,
            detection: launcher_detection(),
            recipes: vec![InstallRecipe::NativePackage {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: Some(vec![FinalComputerArch::X64]),
                privilege: Some(AppInstallPrivilege::User),
                libc: None,
                package: "example-native".to_string(),
                package_version: "1.2.3".to_string(),
                version: "1.2.3".to_string(),
                integrity: "sha512-FotDc7bVHwaommtsdDP8PPrH0a5IwC/t8H/LhdEcH4EBqgeYFRCtptiHcuwgvNRCLbTbOyFE/Ur6GzYCljgaSQ==".to_string(),
                launch_path: "bin/example".to_string(),
                tarball_url: None,
            }],
        };
        let detection = ManagedAppDetectionResult {
            state: ManagedAppState::Installed,
            executable_paths: vec![launcher_path.clone()],
            version: Some("1.2.3".to_string()),
        };
        let ownership = detect_managed_app_ownership_with_context(
            &definition,
            &detection,
            &capabilities(AppInstallPrivilege::User),
            Some(&ManagedAppOwnershipContext {
                state_dir: &state_dir,
                install_base_dir: &install_base_dir,
            }),
        )
        .await;
        assert_eq!(ownership.source, ManagedAppManagementSource::Recipe);

        let external = ManagedAppDetectionResult {
            executable_paths: vec![temporary.path().join("external-example")],
            ..detection
        };
        let ownership = detect_managed_app_ownership_with_context(
            &definition,
            &external,
            &capabilities(AppInstallPrivilege::User),
            Some(&ManagedAppOwnershipContext {
                state_dir: &state_dir,
                install_base_dir: &install_base_dir,
            }),
        )
        .await;
        assert_eq!(ownership.source, ManagedAppManagementSource::External);
    }
}
