use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use base64::Engine as _;
use controlled_instance_core::text::truncate_utf16_tail;
use controlled_instance_protocol::{
    AppInstallPrivilege, AppInstaller, AppManagementCommand, AppManagementOperation,
    AppManagementProgress, FinalComputerCapabilities, FinalComputerPlatform,
};
use flate2::read::GzDecoder;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256, Sha512};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};
use url::Url;
use xz2::read::XzDecoder;

use crate::{
    command_invocation::{command_invocation, CommandInvocationOptions},
    command_output::{is_windows_interpreter, OutputDecoder},
    executable_resolver::{ExecutableResolverOptions, Platform},
    install_environment::{AppInstallEnvironmentManager, AppInstallExecutionPolicy},
    native_package::{
        managed_native_app_root, managed_native_app_staging, normalized_https_url, npm_tarball_url,
        read_native_app_manifest, valid_https_url, valid_native_launch_path,
        valid_native_package_name, valid_native_package_version, NativeAppManifest,
        NativePackageIntegrity,
    },
    resolve_executable, InstallRecipe,
};

const MAX_LOG_CHARS: usize = 8_192;
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 100_000;
const MAX_EXTRACTED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ARTIFACT_REDIRECTS: usize = 8;
const NPM_REGISTRY_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const DOWNLOAD_TOTAL_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const DEFAULT_NPM_REGISTRIES: [&str; 2] = [
    "https://registry.npmjs.org",
    "https://registry.npmmirror.com",
];
const RETRYABLE_NPM_ERROR_CODES: [&str; 14] = [
    "EAI_AGAIN",
    "ECONNREFUSED",
    "ECONNRESET",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ENOTFOUND",
    "EPIPE",
    "ERR_SOCKET_TIMEOUT",
    "ETIMEDOUT",
    "FETCH_ERROR",
    "E500",
    "E502",
    "E503",
    "E504",
];
const PACKAGE_COMMAND_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MANAGED_NODE_PACKAGE_DIR: &str = "node-package";

fn artifact_redirect_allowed(url: &Url, previous: usize) -> bool {
    previous < MAX_ARTIFACT_REDIRECTS && valid_https_url(url)
}

fn artifact_http_client() -> Result<reqwest::Client, AppRecipeExecutionError> {
    reqwest::Client::builder()
        .timeout(DOWNLOAD_TOTAL_TIMEOUT)
        .read_timeout(DOWNLOAD_IDLE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if artifact_redirect_allowed(attempt.url(), attempt.previous().len()) {
                attempt.follow()
            } else {
                attempt.error(std::io::Error::other(
                    "managed artifact redirects must use HTTPS without credentials, query strings, or fragments and stay within the limit",
                ))
            }
        }))
        .build()
        .map_err(|error| AppRecipeExecutionError::new("download_failed", error.to_string(), false))
}

fn artifact_request_error(error: reqwest::Error) -> AppRecipeExecutionError {
    if error.is_redirect() {
        AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "Managed artifact redirects must use HTTPS without credentials, query strings, or fragments and stay within the redirect limit.",
            false,
        )
    } else if error.is_timeout() {
        AppRecipeExecutionError::new(
            "download_timeout",
            "The managed artifact download timed out.",
            true,
        )
    } else {
        AppRecipeExecutionError::new("download_failed", error.to_string(), true)
    }
}

fn artifact_stream_error(error: reqwest::Error) -> AppRecipeExecutionError {
    if error.is_timeout() {
        AppRecipeExecutionError::new(
            "download_timeout",
            "The managed artifact download timed out.",
            true,
        )
    } else {
        AppRecipeExecutionError::new("download_failed", error.to_string(), true)
    }
}

#[derive(Clone, Copy)]
struct NodePackageOptions<'a> {
    bin_name: Option<&'a str>,
    managed: bool,
    version: Option<&'a str>,
    privilege: AppInstallPrivilege,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppRecipeExecutionError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl AppRecipeExecutionError {
    pub fn new(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retryable,
        }
    }

    fn checksum_mismatch() -> Self {
        Self::new(
            "checksum_mismatch",
            "Artifact checksum does not match the built-in recipe.",
            false,
        )
    }
}

impl std::fmt::Display for AppRecipeExecutionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AppRecipeExecutionError {}

#[derive(Debug, Clone)]
pub struct AppRecipeCommand {
    pub executable: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub timeout: Duration,
    pub termination_grace: Duration,
}

#[derive(Debug, Clone, Default)]
pub struct AppRecipeCommandResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

type RecipeOutputHook = Arc<dyn Fn(&str, &str) + Send + Sync>;
type RecipePhaseHook = Arc<dyn Fn(&str, Option<AppManagementProgress>) + Send + Sync>;
type RecipeCommandHook = Arc<dyn Fn(AppManagementCommand) + Send + Sync>;

#[derive(Clone, Default)]
pub struct AppRecipeHooks {
    pub on_output: Option<RecipeOutputHook>,
}

#[derive(Clone)]
pub struct AppRecipeExecutionContext {
    pub pinned: bool,
    pub app_id: String,
    pub capabilities: FinalComputerCapabilities,
    pub on_phase: Option<RecipePhaseHook>,
    pub on_command: Option<RecipeCommandHook>,
    pub on_output: Option<RecipeOutputHook>,
}

#[async_trait::async_trait]
pub trait AppRecipeRunner: Send + Sync {
    async fn execute_with_policy(
        &self,
        operation: AppManagementOperation,
        recipe: &InstallRecipe,
        context: &AppRecipeExecutionContext,
        frozen_policy: Option<&AppInstallExecutionPolicy>,
    ) -> Result<String, AppRecipeExecutionError>;
}

#[derive(Clone)]
pub struct AppRecipeExecutor {
    install_base_dir: PathBuf,
    state_dir: PathBuf,
    env: BTreeMap<String, String>,
    install_environment: Option<AppInstallEnvironmentManager>,
    #[cfg(test)]
    archive_fixture: Option<Vec<u8>>,
    #[cfg(test)]
    npm_source_probe: Option<Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>>,
}

#[async_trait::async_trait]
impl AppRecipeRunner for AppRecipeExecutor {
    async fn execute_with_policy(
        &self,
        operation: AppManagementOperation,
        recipe: &InstallRecipe,
        context: &AppRecipeExecutionContext,
        frozen_policy: Option<&AppInstallExecutionPolicy>,
    ) -> Result<String, AppRecipeExecutionError> {
        AppRecipeExecutor::execute_with_policy(self, operation, recipe, context, frozen_policy)
            .await
    }
}

impl AppRecipeExecutor {
    pub fn new(install_base_dir: impl Into<PathBuf>, state_dir: impl Into<PathBuf>) -> Self {
        Self {
            install_base_dir: install_base_dir.into(),
            state_dir: state_dir.into(),
            env: std::env::vars().collect(),
            install_environment: None,
            #[cfg(test)]
            archive_fixture: None,
            #[cfg(test)]
            npm_source_probe: None,
        }
    }

    pub fn with_install_environment(
        mut self,
        install_environment: AppInstallEnvironmentManager,
    ) -> Self {
        self.install_environment = Some(install_environment);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_archive_fixture(mut self, artifact: Vec<u8>) -> Self {
        self.archive_fixture = Some(artifact);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_npm_source_probe(
        mut self,
        probe: Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>,
    ) -> Self {
        self.npm_source_probe = Some(probe);
        self
    }

    async fn probe_node_package_source(
        &self,
        registry: &str,
        packages: &[String],
        version: &str,
    ) -> Result<(), AppRecipeExecutionError> {
        #[cfg(test)]
        if let Some(probe) = self.npm_source_probe.as_ref() {
            return probe(registry).map_err(|message| {
                AppRecipeExecutionError::new("npm_registry_unavailable", message, true)
            });
        }
        probe_npm_package_version(registry, packages, version).await
    }

    pub async fn execute(
        &self,
        operation: AppManagementOperation,
        recipe: &InstallRecipe,
        context: &AppRecipeExecutionContext,
    ) -> Result<String, AppRecipeExecutionError> {
        self.execute_with_policy(operation, recipe, context, None)
            .await
    }

    pub async fn execute_with_policy(
        &self,
        operation: AppManagementOperation,
        recipe: &InstallRecipe,
        context: &AppRecipeExecutionContext,
        frozen_policy: Option<&AppInstallExecutionPolicy>,
    ) -> Result<String, AppRecipeExecutionError> {
        let source_policy = frozen_policy.cloned().or_else(|| {
            self.install_environment
                .as_ref()
                .map(|environment| environment.create_execution_policy())
        });
        match recipe {
            InstallRecipe::Bundled { .. } => Err(AppRecipeExecutionError::new(
                "bundled_app",
                "Bundled apps do not support managed installation, update, or removal.",
                false,
            )),
            InstallRecipe::SystemPackage {
                installer,
                packages,
                privilege,
                ..
            } => {
                self.system_package(
                    operation,
                    *installer,
                    packages,
                    privilege.unwrap_or(AppInstallPrivilege::User),
                    context,
                    source_policy.as_ref(),
                )
                .await
            }
            InstallRecipe::NodePackage {
                installer,
                packages,
                managed,
                version,
                bin_name,
                privilege,
                ..
            } => {
                self.node_package(
                    operation,
                    *installer,
                    packages,
                    NodePackageOptions {
                        bin_name: bin_name.as_deref(),
                        managed: *managed,
                        version: version.as_deref(),
                        privilege: privilege.unwrap_or(AppInstallPrivilege::User),
                    },
                    context,
                    source_policy.as_ref(),
                )
                .await
            }
            InstallRecipe::NativePackage {
                package,
                package_version,
                version,
                integrity,
                launch_path,
                tarball_url,
                ..
            } => {
                self.native_package(
                    operation,
                    package,
                    package_version,
                    version,
                    integrity,
                    launch_path,
                    tarball_url.as_deref(),
                    context,
                    source_policy.as_ref(),
                )
                .await
            }
            InstallRecipe::RegistryNativePackage { launch_path, .. } => {
                if operation != AppManagementOperation::Uninstall {
                    return Err(AppRecipeExecutionError::new(
                        "invalid_builtin_recipe",
                        "A registry native package must be resolved to an exact version before installation or update.",
                        false,
                    ));
                }
                let target = managed_native_app_root(&self.install_base_dir, &context.app_id);
                let Some(manifest) =
                    read_native_app_manifest(&self.install_base_dir, &context.app_id)
                else {
                    return Err(AppRecipeExecutionError::new(
                        "ownership_manifest_missing",
                        "The native package ownership manifest is missing or invalid.",
                        false,
                    ));
                };
                if manifest.app_id != context.app_id
                    || manifest.install_root != target
                    || manifest.launch_path != *launch_path
                {
                    return Err(AppRecipeExecutionError::new(
                        "ownership_manifest_missing",
                        "The native package ownership manifest is missing or invalid.",
                        false,
                    ));
                }
                fs::remove_dir_all(target).map_err(|error| {
                    AppRecipeExecutionError::new(
                        "uninstall_failed",
                        format!("The native package could not be removed: {error}"),
                        true,
                    )
                })?;
                Ok(String::new())
            }
            InstallRecipe::ArchiveOwnership { install_root, .. } => {
                if operation != AppManagementOperation::Uninstall {
                    return Err(AppRecipeExecutionError::new(
                        "invalid_builtin_recipe",
                        "Ownership layouts only support removal.",
                        false,
                    ));
                }
                let root = controlled_path(&self.install_base_dir, install_root)?;
                uninstall_archive(&self.state_dir, context, &root, &self.install_base_dir)?;
                Ok(String::new())
            }
            InstallRecipe::Archive {
                url,
                sha256,
                format,
                install_root,
                ..
            } => {
                self.archive(operation, url, sha256, format, install_root, context)
                    .await
            }
        }
    }

    async fn system_package(
        &self,
        operation: AppManagementOperation,
        installer: AppInstaller,
        packages: &[String],
        recipe_privilege: AppInstallPrivilege,
        context: &AppRecipeExecutionContext,
        source_policy: Option<&AppInstallExecutionPolicy>,
    ) -> Result<String, AppRecipeExecutionError> {
        if packages.is_empty()
            || packages
                .iter()
                .any(|package| !valid_system_package(package))
        {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The built-in system package recipe contains an invalid package name.",
                false,
            ));
        }
        if !context.capabilities.installers.contains(&installer) {
            return Err(AppRecipeExecutionError::new(
                "installer_unavailable",
                format!("The {} installer is unavailable.", installer.as_str()),
                false,
            ));
        }
        phase(
            context,
            match operation {
                AppManagementOperation::Install => "install-package",
                AppManagementOperation::Update => "update-package",
                AppManagementOperation::Uninstall => "uninstall-package",
            },
        );
        let apt_options = if installer == AppInstaller::Apt {
            source_policy
                .map(AppInstallExecutionPolicy::apt_source_configuration)
                .transpose()
                .map_err(source_policy_error)?
                .flatten()
                .map(|configuration| configuration.options)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let command = system_package_command(
            operation,
            installer,
            packages,
            recipe_privilege,
            &context.capabilities,
            &self.env,
            &apt_options,
        )?;
        if operation != AppManagementOperation::Uninstall && installer == AppInstaller::Apt {
            let refresh =
                apt_refresh_command(recipe_privilege, &context.capabilities, &apt_options).await?;
            let result = self.run_command(refresh, context).await?;
            if result.exit_code != 0 {
                return Err(AppRecipeExecutionError::new(
                    "package_manager_failed",
                    bounded(if result.stderr.is_empty() {
                        "The apt package index could not be refreshed."
                    } else {
                        &result.stderr
                    }),
                    true,
                ));
            }
        }
        let result = self.run_command(command, context).await?;
        if result.exit_code != 0 {
            return Err(AppRecipeExecutionError::new(
                "package_manager_failed",
                bounded(if result.stderr.is_empty() {
                    "The system package manager failed."
                } else {
                    &result.stderr
                }),
                true,
            ));
        }
        Ok(bounded(if result.stdout.is_empty() {
            &result.stderr
        } else {
            &result.stdout
        }))
    }

    async fn node_package(
        &self,
        operation: AppManagementOperation,
        installer: AppInstaller,
        packages: &[String],
        options: NodePackageOptions<'_>,
        context: &AppRecipeExecutionContext,
        source_policy: Option<&AppInstallExecutionPolicy>,
    ) -> Result<String, AppRecipeExecutionError> {
        let NodePackageOptions {
            bin_name,
            managed,
            version,
            privilege: recipe_privilege,
        } = options;
        if packages.is_empty() || packages.iter().any(|package| !valid_node_package(package)) {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The built-in Node package recipe contains an invalid package name.",
                false,
            ));
        }
        if managed && !version.is_some_and(valid_node_version) {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "A managed Node package recipe requires an exact version.",
                false,
            ));
        }
        if !context.capabilities.installers.contains(&installer) {
            return Err(AppRecipeExecutionError::new(
                "installer_unavailable",
                format!("The {} installer is unavailable.", installer.as_str()),
                false,
            ));
        }
        phase(
            context,
            match operation {
                AppManagementOperation::Install => "install-node-package",
                AppManagementOperation::Update => "update-node-package",
                AppManagementOperation::Uninstall => "uninstall-node-package",
            },
        );
        if !(managed && operation == AppManagementOperation::Uninstall) {
            if let Some(policy) = source_policy {
                policy
                    .prepare_node_runtime()
                    .await
                    .map_err(source_policy_error)?;
            }
        }
        let mut npm_env = source_policy
            .map(|policy| policy.node_environment(&self.env))
            .unwrap_or_else(|| self.env.clone());
        npm_env.insert(
            "npm_config_cache".to_string(),
            self.state_dir.join("npm-cache").display().to_string(),
        );
        if managed {
            let target = managed_node_package_dir(&self.install_base_dir, &context.app_id)?;
            if operation == AppManagementOperation::Uninstall {
                match fs::remove_dir_all(&target) {
                    Ok(()) => return Ok(String::new()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        return Ok(String::new())
                    }
                    Err(error) => {
                        return Err(AppRecipeExecutionError::new(
                            "package_cleanup_failed",
                            error.to_string(),
                            true,
                        ))
                    }
                }
            }
            let staging = managed_node_package_staging(&self.install_base_dir, &context.app_id)?;
            let pinned_version = version.unwrap_or_default();
            let attempts = node_package_registry_attempts(
                source_policy.and_then(|policy| policy.effective.npm_registry.as_deref()),
                &self.env,
            );
            let mut failures: Vec<String> = Vec::new();
            let mut fallback = false;
            for (index, registry) in attempts.iter().enumerate() {
                if let Some(registry) = registry {
                    match self
                        .probe_node_package_source(registry, packages, pinned_version)
                        .await
                    {
                        Ok(()) => write_recipe_log(
                            context,
                            "stdout",
                            &format!(
                                "{} {registry}",
                                if fallback {
                                    "Using fallback npm source"
                                } else {
                                    "Using npm source"
                                }
                            ),
                        ),
                        Err(error) => {
                            write_recipe_log(
                                context,
                                "stderr",
                                &format!("npm source {registry} unavailable: {}", error.message),
                            );
                            failures.push(format!("{registry}: {}", error.message));
                            fallback = true;
                            continue;
                        }
                    }
                }
                let _ = fs::remove_dir_all(&staging);
                fs::create_dir_all(&staging).map_err(|error| {
                    AppRecipeExecutionError::new("storage_error", error.to_string(), false)
                })?;
                let attempt_env = with_npm_registry(&npm_env, registry.as_deref());
                let command = node_package_command(
                    operation,
                    packages,
                    version,
                    Some(&staging),
                    recipe_privilege,
                    &context.capabilities,
                    &attempt_env,
                )?;
                let result = match self.run_command(command, context).await {
                    Ok(result) => result,
                    Err(error) => {
                        let _ = fs::remove_dir_all(&staging);
                        return Err(error);
                    }
                };
                if result.exit_code != 0 {
                    let retry =
                        index + 1 < attempts.len() && npm_failure_is_network(&result.stderr);
                    let _ = fs::remove_dir_all(&staging);
                    if retry {
                        let failed = registry.as_deref().unwrap_or("npm configuration");
                        write_recipe_log(
                            context,
                            "stderr",
                            &format!("npm source {failed} failed: {}", bounded(&result.stderr)),
                        );
                        failures.push(format!("{failed}: {}", bounded(&result.stderr)));
                        fallback = true;
                        continue;
                    }
                    return Err(AppRecipeExecutionError::new(
                        "package_manager_failed",
                        bounded(if result.stderr.is_empty() {
                            "The Node package manager failed."
                        } else {
                            &result.stderr
                        }),
                        true,
                    ));
                }
                if let Err(error) = verify_managed_node_package(
                    &staging,
                    packages,
                    bin_name.unwrap_or(&context.app_id),
                ) {
                    let _ = fs::remove_dir_all(&staging);
                    return Err(error);
                }
                if let Err(error) = write_managed_node_package_manifest(
                    &staging,
                    &context.app_id,
                    packages,
                    pinned_version,
                    context.pinned,
                ) {
                    let _ = fs::remove_dir_all(&staging);
                    return Err(error);
                }
                if let Err(error) =
                    replace_managed_node_package(&self.install_base_dir, &context.app_id, &staging)
                {
                    let _ = fs::remove_dir_all(&staging);
                    return Err(error);
                }
                return Ok(bounded(if result.stdout.is_empty() {
                    &result.stderr
                } else {
                    &result.stdout
                }));
            }
            return Err(AppRecipeExecutionError::new(
                "npm_registry_unavailable",
                format!(
                    "No npm source responded for {}@{pinned_version}: {}",
                    packages.join(", "),
                    failures.join("; ")
                ),
                true,
            ));
        }
        let command = node_package_command(
            operation,
            packages,
            version,
            None,
            recipe_privilege,
            &context.capabilities,
            &npm_env,
        )?;
        let mut result = self.run_command(command.clone(), context).await?;
        if result.exit_code != 0 {
            if let Some(directory) = npm_retirement_directory(&result.stderr, packages) {
                phase(context, "cleanup-node-package");
                let cleanup =
                    npm_retirement_cleanup_command(&command, &directory, &context.capabilities);
                let cleanup_result = self.run_command(cleanup, context).await?;
                if cleanup_result.exit_code != 0 {
                    return Err(AppRecipeExecutionError::new(
                        "package_cleanup_failed",
                        bounded(if cleanup_result.stderr.is_empty() {
                            "The stale Node package directory could not be removed."
                        } else {
                            &cleanup_result.stderr
                        }),
                        true,
                    ));
                }
                result = self.run_command(command, context).await?;
            }
        }
        if result.exit_code != 0 {
            return Err(AppRecipeExecutionError::new(
                "package_manager_failed",
                bounded(if result.stderr.is_empty() {
                    "The Node package manager failed."
                } else {
                    &result.stderr
                }),
                true,
            ));
        }
        Ok(bounded(if result.stdout.is_empty() {
            &result.stderr
        } else {
            &result.stdout
        }))
    }

    #[allow(clippy::too_many_arguments)]
    async fn native_package(
        &self,
        operation: AppManagementOperation,
        package: &str,
        package_version: &str,
        version: &str,
        integrity: &str,
        launch_path: &str,
        tarball_url: Option<&str>,
        context: &AppRecipeExecutionContext,
        source_policy: Option<&AppInstallExecutionPolicy>,
    ) -> Result<String, AppRecipeExecutionError> {
        if !valid_native_package_name(package)
            || !valid_native_package_version(package_version)
            || !valid_native_package_version(version)
        {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The native package recipe contains an invalid package or version.",
                false,
            ));
        }
        let integrity = NativePackageIntegrity::parse(integrity).ok_or_else(|| {
            AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The native package recipe contains an invalid integrity value.",
                false,
            )
        })?;
        if !valid_native_launch_path(launch_path) {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The native package launcher path must be a safe relative path.",
                false,
            ));
        }
        let target = managed_native_app_root(&self.install_base_dir, &context.app_id);
        phase(
            context,
            match operation {
                AppManagementOperation::Install => "install-native-package",
                AppManagementOperation::Update => "update-native-package",
                AppManagementOperation::Uninstall => "uninstall-native-package",
            },
        );
        if operation == AppManagementOperation::Uninstall {
            let manifest = read_native_app_manifest(&self.install_base_dir, &context.app_id)
                .ok_or_else(|| {
                    AppRecipeExecutionError::new(
                        "ownership_manifest_missing",
                        "The native package ownership manifest is missing or invalid.",
                        false,
                    )
                })?;
            if !same_path(&manifest.install_root, &target) {
                return Err(AppRecipeExecutionError::new(
                    "ownership_manifest_invalid",
                    "The native package ownership manifest does not match the install root.",
                    false,
                ));
            }
            match fs::remove_dir_all(&target) {
                Ok(()) => return Ok(String::new()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(String::new())
                }
                Err(error) => {
                    return Err(AppRecipeExecutionError::new(
                        "package_cleanup_failed",
                        error.to_string(),
                        true,
                    ))
                }
            }
        }
        let registry = source_policy
            .and_then(|policy| policy.effective.npm_registry.as_deref())
            .or_else(|| npm_registry_from_env(&self.env));
        let staging = managed_native_app_staging(&self.install_base_dir, &context.app_id);
        if let Some(parent) = staging.parent() {
            fs::create_dir_all(parent).map_err(storage_error)?;
        }
        fs::create_dir_all(&staging).map_err(storage_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&staging, fs::Permissions::from_mode(0o700));
        }
        let artifact = staging.join("artifact.tgz");
        let extracted = staging.join("root");
        let result = async {
            phase(context, "download");
            let url = select_native_package_url(
                tarball_url,
                registry,
                package,
                package_version,
                &self.env,
                context,
            )
            .await?;
            self.download_native_package(&url, &artifact, &integrity, context)
                .await?;
            phase(context, "inspect");
            inspect_native_tarball(&artifact)?;
            fs::create_dir_all(&extracted).map_err(storage_error)?;
            phase(context, "extract");
            extract_native_tarball(&artifact, &extracted)?;
            let launcher = verify_native_package(&extracted, launch_path)?;
            phase(context, "verify");
            let verify = self
                .run_command(
                    AppRecipeCommand {
                        executable: launcher.display().to_string(),
                        args: vec!["--version".to_string()],
                        env: self.env.clone(),
                        timeout: Duration::from_secs(15),
                        termination_grace: Duration::from_secs(5),
                    },
                    context,
                )
                .await?;
            if verify.exit_code != 0 {
                return Err(AppRecipeExecutionError::new(
                    "postcondition_failed",
                    bounded(if verify.stderr.is_empty() {
                        "The native package launcher failed its version check."
                    } else {
                        &verify.stderr
                    }),
                    false,
                ));
            }
            let mut files = walk_owned_files(&extracted)?;
            if !files.iter().any(|file| file == "managed-app.json") {
                files.push("managed-app.json".to_string());
            }
            write_native_package_manifest(
                &extracted,
                &target,
                &context.app_id,
                context.pinned,
                package,
                package_version,
                version,
                &integrity,
                launch_path,
                &files,
            )?;
            replace_managed_native_package(&target, &extracted)?;
            Ok(bounded(if verify.stdout.is_empty() {
                &verify.stderr
            } else {
                &verify.stdout
            }))
        }
        .await;
        let _ = fs::remove_dir_all(&staging);
        result
    }

    async fn archive(
        &self,
        operation: AppManagementOperation,
        url: &str,
        sha256: &str,
        format: &str,
        install_root: &str,
        context: &AppRecipeExecutionContext,
    ) -> Result<String, AppRecipeExecutionError> {
        if format == "zip" {
            return Err(AppRecipeExecutionError::new(
                "unsupported_archive_format",
                "ZIP managed artifacts are not enabled by this controlled instance.",
                false,
            ));
        }
        if !matches!(format, "tar.gz" | "tar.xz") {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The built-in archive recipe has an unsupported format.",
                false,
            ));
        }
        let root = controlled_path(&self.install_base_dir, install_root)?;
        if operation == AppManagementOperation::Uninstall {
            uninstall_archive(&self.state_dir, context, &root, &self.install_base_dir)?;
            return Ok(String::new());
        }
        let manifest_path = manifest_path(&self.state_dir, &context.app_id);
        let update_manifest = if operation == AppManagementOperation::Update {
            let manifest = read_manifest(&manifest_path, &root)?;
            if !manifest.install_root.exists() {
                return Err(AppRecipeExecutionError::new(
                    "ownership_manifest_invalid",
                    "The managed install target does not exist.",
                    false,
                ));
            }
            Some(manifest)
        } else {
            if manifest_path.exists() {
                return Err(AppRecipeExecutionError::new(
                    "install_target_exists",
                    "The managed install target already exists.",
                    false,
                ));
            }
            None
        };
        let staged = self
            .stage_archive(url, sha256, format, &root, context)
            .await?;
        let result = (|| {
            let candidate = if let Some(manifest) = &update_manifest {
                let current = walk_owned_files(&root)?;
                if staged
                    .files
                    .iter()
                    .any(|file| current.contains(file) && !manifest.files.contains(file))
                {
                    return Err(AppRecipeExecutionError::new(
                        "archive_unowned_conflict",
                        "An artifact would replace an unowned file.",
                        false,
                    ));
                }
                let candidate = staged.staging.join("candidate");
                copy_tree(&root, &candidate)?;
                remove_owned_files(&candidate, &manifest.files)?;
                copy_tree(&staged.extracted, &candidate)?;
                candidate
            } else if root.exists() {
                let current = walk_owned_files(&root)?;
                if staged.files.iter().any(|file| current.contains(file)) {
                    return Err(AppRecipeExecutionError::new(
                        "archive_unowned_conflict",
                        "An artifact would replace an unowned file.",
                        false,
                    ));
                }
                let candidate = staged.staging.join("candidate");
                copy_tree(&root, &candidate)?;
                copy_tree(&staged.extracted, &candidate)?;
                candidate
            } else {
                staged.extracted.clone()
            };
            let payload = json!({"schemaVersion":1,"appId":context.app_id,"installRoot":root,"files":staged.files});
            crate::archive_transaction::commit(
                &root,
                &staged.staging,
                &candidate,
                &manifest_path,
                &payload,
                &self.install_base_dir,
            )
        })();
        if !crate::archive_transaction::journal_path(&manifest_path).exists() {
            let _ = fs::remove_dir_all(&staged.staging);
        }
        result?;
        Ok(String::new())
    }

    async fn stage_archive(
        &self,
        url: &str,
        expected_sha256: &str,
        format: &str,
        install_root: &Path,
        context: &AppRecipeExecutionContext,
    ) -> Result<StagedArchive, AppRecipeExecutionError> {
        if !Url::parse(url).ok().as_ref().is_some_and(valid_https_url)
            || expected_sha256.len() != 64
            || !expected_sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "Archive recipes require a canonical HTTPS URL and a SHA-256 checksum.",
                false,
            ));
        }
        let staging = create_archive_staging(install_root, &context.app_id)?;
        let artifact = staging.join(format!("artifact.{}", format.replace('.', "-")));
        let extracted = staging.join("root");
        let result = async {
            phase(context, "download");
            self.download(url, &artifact, expected_sha256, context)
                .await?;
            phase(context, "inspect");
            inspect_archive(format, &artifact)?;
            fs::create_dir_all(&extracted).map_err(storage_error)?;
            phase(context, "extract");
            extract_archive(format, &artifact, &extracted)?;
            let files = walk_owned_files(&extracted)?;
            Ok(StagedArchive {
                extracted,
                staging: staging.clone(),
                files,
            })
        }
        .await;
        if result.is_err() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    async fn download(
        &self,
        url: &str,
        destination: &Path,
        expected_sha256: &str,
        context: &AppRecipeExecutionContext,
    ) -> Result<(), AppRecipeExecutionError> {
        #[cfg(test)]
        if let Some(bytes) = &self.archive_fixture {
            return Self::persist_archive_stream(
                destination,
                expected_sha256,
                context,
                Some(bytes.len() as u64),
                futures_util::stream::iter([Ok(bytes.as_slice())]),
            )
            .await;
        }
        let response = artifact_http_client()?
            .get(url)
            .send()
            .await
            .map_err(artifact_request_error)?;
        if !valid_https_url(response.url()) {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The artifact redirected to an unsafe URL.",
                false,
            ));
        }
        if !response.status().is_success() {
            return Err(AppRecipeExecutionError::new(
                "download_failed",
                format!("Artifact download failed with HTTP {}.", response.status()),
                true,
            ));
        }
        Self::persist_archive_stream(
            destination,
            expected_sha256,
            context,
            response.content_length(),
            response
                .bytes_stream()
                .map(|chunk| chunk.map_err(artifact_stream_error)),
        )
        .await
    }

    async fn persist_archive_stream<B: AsRef<[u8]>>(
        destination: &Path,
        expected_sha256: &str,
        context: &AppRecipeExecutionContext,
        declared: Option<u64>,
        stream: impl futures_util::Stream<Item = Result<B, AppRecipeExecutionError>>,
    ) -> Result<(), AppRecipeExecutionError> {
        if declared.is_some_and(|length| length > MAX_ARCHIVE_BYTES) {
            return Err(AppRecipeExecutionError::new(
                "artifact_too_large",
                "Artifact exceeds the managed download limit.",
                false,
            ));
        }
        let mut file = tokio::fs::File::create(destination)
            .await
            .map_err(storage_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = tokio::fs::set_permissions(destination, std::fs::Permissions::from_mode(0o600))
                .await;
        }
        let mut stream = Box::pin(stream);
        let mut hash = Sha256::new();
        let mut received = 0_u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            let chunk = chunk.as_ref();
            received = received.saturating_add(chunk.len() as u64);
            if received > MAX_ARCHIVE_BYTES {
                return Err(AppRecipeExecutionError::new(
                    "artifact_too_large",
                    "Artifact exceeds the managed download limit.",
                    false,
                ));
            }
            hash.update(chunk);
            tokio::io::AsyncWriteExt::write_all(&mut file, chunk)
                .await
                .map_err(storage_error)?;
            phase_with_progress(
                context,
                "download",
                Some(AppManagementProgress {
                    current: Some(received),
                    total: declared.filter(|total| *total > 0),
                    unit: Some("bytes".to_string()),
                }),
            );
        }
        tokio::io::AsyncWriteExt::flush(&mut file)
            .await
            .map_err(storage_error)?;
        let digest = hex::encode(hash.finalize());
        if !digest.eq_ignore_ascii_case(expected_sha256) {
            return Err(AppRecipeExecutionError::checksum_mismatch());
        }
        Ok(())
    }

    async fn download_native_package(
        &self,
        url: &str,
        destination: &Path,
        integrity: &NativePackageIntegrity,
        context: &AppRecipeExecutionContext,
    ) -> Result<(), AppRecipeExecutionError> {
        let response = artifact_http_client()?
            .get(url)
            .send()
            .await
            .map_err(artifact_request_error)?;
        if !valid_https_url(response.url()) {
            return Err(AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The npm registry redirected to an unsafe URL.",
                false,
            ));
        }
        if !response.status().is_success() {
            return Err(AppRecipeExecutionError::new(
                "download_failed",
                format!("Artifact download failed with HTTP {}.", response.status()),
                true,
            ));
        }
        let declared = response.content_length();
        if declared.is_some_and(|length| length > MAX_ARCHIVE_BYTES) {
            return Err(AppRecipeExecutionError::new(
                "artifact_too_large",
                "Artifact exceeds the managed download limit.",
                false,
            ));
        }
        let mut file = tokio::fs::File::create(destination)
            .await
            .map_err(storage_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = tokio::fs::set_permissions(destination, std::fs::Permissions::from_mode(0o600))
                .await;
        }
        let mut stream = response.bytes_stream();
        let mut sha256 = Sha256::new();
        let mut sha512 = Sha512::new();
        let mut received = 0_u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(artifact_stream_error)?;
            received = received.saturating_add(chunk.len() as u64);
            if received > MAX_ARCHIVE_BYTES {
                return Err(AppRecipeExecutionError::new(
                    "artifact_too_large",
                    "Artifact exceeds the managed download limit.",
                    false,
                ));
            }
            sha256.update(&chunk);
            sha512.update(&chunk);
            tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
                .await
                .map_err(storage_error)?;
            phase_with_progress(
                context,
                "download",
                Some(AppManagementProgress {
                    current: Some(received),
                    total: declared.filter(|total| *total > 0),
                    unit: Some("bytes".to_string()),
                }),
            );
        }
        tokio::io::AsyncWriteExt::flush(&mut file)
            .await
            .map_err(storage_error)?;
        let sha256 = sha256.finalize();
        let sha512 = sha512.finalize();
        if !integrity.matches(&sha256, &sha512) {
            return Err(AppRecipeExecutionError::checksum_mismatch());
        }
        Ok(())
    }

    async fn run_command(
        &self,
        command: AppRecipeCommand,
        context: &AppRecipeExecutionContext,
    ) -> Result<AppRecipeCommandResult, AppRecipeExecutionError> {
        if let Some(on_command) = &context.on_command {
            on_command(AppManagementCommand {
                executable: command.executable.clone(),
                args: command.args.clone(),
            });
        }
        run_app_recipe_command(
            command,
            AppRecipeHooks {
                on_output: context.on_output.clone(),
            },
        )
        .await
    }
}

struct StagedArchive {
    staging: PathBuf,
    extracted: PathBuf,
    files: Vec<String>,
}

fn npm_registry_from_env(env: &BTreeMap<String, String>) -> Option<&str> {
    env.iter()
        .find(|(name, _)| {
            name.eq_ignore_ascii_case("npm_config_registry")
                || name.eq_ignore_ascii_case("NPM_CONFIG_REGISTRY")
        })
        .map(|(_, value)| value.trim())
        .filter(|value| !value.is_empty())
}

fn normalized_npm_registry(value: &str) -> Option<String> {
    normalized_https_url(value).map(|value| value.trim_end_matches('/').to_string())
}

fn npm_registry_candidates(preferred: Option<&str>, env: &BTreeMap<String, String>) -> Vec<String> {
    let preferred = match preferred {
        Some(value) => normalized_npm_registry(value),
        None => npm_registry_from_env(env).and_then(normalized_npm_registry),
    };
    let mut candidates = Vec::new();
    for candidate in preferred
        .into_iter()
        .chain(DEFAULT_NPM_REGISTRIES.iter().map(|value| value.to_string()))
    {
        if !candidates.contains(&candidate) {
            candidates.push(candidate);
        }
    }
    candidates
}

/// Managed Node packages need their full dependency tree, so npm has to run
/// once per source. Keep the configured source first, let npm use its own
/// configuration when nothing is configured, then fall back to the public
/// mirrors that the native package installer already trusts.
fn node_package_registry_attempts(
    preferred: Option<&str>,
    env: &BTreeMap<String, String>,
) -> Vec<Option<String>> {
    let preferred = preferred
        .and_then(normalized_npm_registry)
        .or_else(|| npm_registry_from_env(env).and_then(normalized_npm_registry));
    let mut attempts = vec![preferred];
    for candidate in DEFAULT_NPM_REGISTRIES {
        if !attempts.iter().flatten().any(|value| value == candidate) {
            attempts.push(Some(candidate.to_string()));
        }
    }
    attempts
}

fn npm_package_version_url(registry: &str, package: &str, version: &str) -> Option<String> {
    normalized_npm_registry(registry).map(|base| format!("{base}/{package}/{version}"))
}

fn with_npm_registry(
    env: &BTreeMap<String, String>,
    registry: Option<&str>,
) -> BTreeMap<String, String> {
    let mut env = env.clone();
    if let Some(registry) = registry {
        env.insert("npm_config_registry".to_string(), registry.to_string());
        env.insert("NPM_CONFIG_REGISTRY".to_string(), registry.to_string());
    }
    env
}

fn npm_failure_is_network(stderr: &str) -> bool {
    if stderr.lines().any(|line| {
        line.strip_prefix("npm ERR! code ")
            .map(str::trim)
            .is_some_and(|code| RETRYABLE_NPM_ERROR_CODES.contains(&code))
    }) {
        return true;
    }
    let stderr = stderr.to_ascii_lowercase();
    [
        "network request to",
        "network timeout",
        "socket hang up",
        "getaddrinfo",
        "econnrefused",
        "econnreset",
        "eai_again",
        "enetunreach",
        "etimedout",
    ]
    .iter()
    .any(|needle| stderr.contains(needle))
}

async fn probe_npm_package_version(
    registry: &str,
    packages: &[String],
    version: &str,
) -> Result<(), AppRecipeExecutionError> {
    for package in packages {
        let url = npm_package_version_url(registry, package, version).ok_or_else(|| {
            AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The npm registry must use HTTPS.",
                false,
            )
        })?;
        probe_npm_package_url(&url).await?;
    }
    Ok(())
}

fn write_recipe_log(context: &AppRecipeExecutionContext, stream: &str, message: &str) {
    if let Some(hook) = context.on_output.as_ref() {
        hook(stream, &format!("{message}\n"));
    }
}

async fn probe_npm_package_url(url: &str) -> Result<(), AppRecipeExecutionError> {
    let response = artifact_http_client()?
        .get(url)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .timeout(NPM_REGISTRY_PROBE_TIMEOUT)
        .send()
        .await
        .map_err(artifact_request_error)?;
    if !response.status().is_success() {
        return Err(AppRecipeExecutionError::new(
            "npm_registry_unavailable",
            format!("HTTP {}", response.status()),
            true,
        ));
    }
    Ok(())
}

async fn select_native_package_url(
    tarball_url: Option<&str>,
    registry: Option<&str>,
    package: &str,
    package_version: &str,
    env: &BTreeMap<String, String>,
    context: &AppRecipeExecutionContext,
) -> Result<String, AppRecipeExecutionError> {
    if let Some(value) = tarball_url {
        return normalized_https_url(value).ok_or_else(|| {
            AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The native package tarball URL must use HTTPS.",
                false,
            )
        });
    }
    let candidates = npm_registry_candidates(registry, env);
    if candidates.is_empty() {
        return Err(AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "The npm registry must be a valid HTTPS URL.",
            false,
        ));
    }
    let mut failures = Vec::new();
    for (index, candidate) in candidates.iter().enumerate() {
        let url = npm_tarball_url(Some(candidate), package, package_version).ok_or_else(|| {
            AppRecipeExecutionError::new(
                "invalid_builtin_recipe",
                "The npm registry must be a valid HTTPS URL.",
                false,
            )
        })?;
        match probe_npm_package_url(&url).await {
            Ok(()) => {
                write_recipe_log(
                    context,
                    "stdout",
                    &format!(
                        "{} {candidate}",
                        if index > 0 {
                            "Using fallback npm source"
                        } else {
                            "Using npm source"
                        }
                    ),
                );
                return Ok(url);
            }
            Err(error) => {
                write_recipe_log(
                    context,
                    "stderr",
                    &format!("npm source {candidate} unavailable: {}", error.message),
                );
                failures.push(format!("{candidate}: {}", error.message));
            }
        }
    }
    Err(AppRecipeExecutionError::new(
        "npm_registry_unavailable",
        format!(
            "No npm source responded within {}ms: {}",
            NPM_REGISTRY_PROBE_TIMEOUT.as_millis(),
            failures.join("; ")
        ),
        true,
    ))
}

fn same_path(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    match (fs::canonicalize(left), fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn verify_native_package(
    root: &Path,
    launch_path: &str,
) -> Result<PathBuf, AppRecipeExecutionError> {
    if !valid_native_launch_path(launch_path) {
        return Err(AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "The native package launcher path must be a safe relative path.",
            false,
        ));
    }
    let candidate = root.join(launch_path);
    let root = fs::canonicalize(root).map_err(storage_error)?;
    let metadata = fs::symlink_metadata(&candidate).map_err(|_| {
        AppRecipeExecutionError::new(
            "postcondition_failed",
            "The native package has no usable launcher inside its install root.",
            false,
        )
    })?;
    let candidate = fs::canonicalize(&candidate).map_err(storage_error)?;
    if !metadata.file_type().is_file() || !candidate.starts_with(&root) {
        return Err(AppRecipeExecutionError::new(
            "postcondition_failed",
            "The native package has no usable launcher inside its install root.",
            false,
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&candidate, fs::Permissions::from_mode(0o755))
            .map_err(storage_error)?;
    }
    Ok(candidate)
}

#[allow(clippy::too_many_arguments)]
fn write_native_package_manifest(
    staging: &Path,
    install_root: &Path,
    app_id: &str,
    pinned: bool,
    package: &str,
    package_version: &str,
    version: &str,
    integrity: &NativePackageIntegrity,
    launch_path: &str,
    files: &[String],
) -> Result<(), AppRecipeExecutionError> {
    let integrity = match integrity {
        NativePackageIntegrity::Sha256(digest) => {
            format!(
                "sha256-{}",
                base64::engine::general_purpose::STANDARD.encode(digest)
            )
        }
        NativePackageIntegrity::Sha512(digest) => {
            format!(
                "sha512-{}",
                base64::engine::general_purpose::STANDARD.encode(digest)
            )
        }
    };
    let manifest = NativeAppManifest {
        pinned,
        schema_version: 1,
        app_id: app_id.to_string(),
        version: version.to_string(),
        package: package.to_string(),
        package_version: package_version.to_string(),
        integrity,
        install_root: install_root.to_path_buf(),
        launch_path: launch_path.to_string(),
        files: files.to_vec(),
    };
    let mut bytes = serde_json::to_vec_pretty(&manifest).map_err(|error| {
        AppRecipeExecutionError::new("app_operation_failed", error.to_string(), false)
    })?;
    bytes.push(b'\n');
    controlled_instance_core::atomic::write_atomic(
        &staging.join("managed-app.json"),
        &bytes,
        Some(0o600),
    )
    .map_err(storage_error)
}

fn replace_managed_native_package(
    target: &Path,
    staging: &Path,
) -> Result<(), AppRecipeExecutionError> {
    let parent = target.parent().ok_or_else(|| {
        AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "The native package install root has no parent directory.",
            false,
        )
    })?;
    fs::create_dir_all(parent).map_err(storage_error)?;
    let previous = parent.join(format!(".previous-{}", uuid::Uuid::new_v4()));
    if target.exists() {
        fs::rename(target, &previous).map_err(storage_error)?;
    }
    if let Err(error) = fs::rename(staging, target) {
        if target.exists() {
            let _ = fs::remove_dir_all(target);
        }
        if previous.exists() {
            let _ = fs::rename(&previous, target);
        }
        return Err(storage_error(error));
    }
    let _ = fs::remove_dir_all(previous);
    Ok(())
}

fn native_tar_entry_path(path: &str) -> Result<Option<String>, AppRecipeExecutionError> {
    let path = path.trim_end_matches('/');
    if path == "package" {
        return Ok(None);
    }
    let Some(path) = path.strip_prefix("package/") else {
        return Err(AppRecipeExecutionError::new(
            "unsafe_archive",
            "The npm package tarball must contain a single package root.",
            false,
        ));
    };
    Ok(Some(path.to_string()))
}

fn inspect_native_tarball(path: &Path) -> Result<(), AppRecipeExecutionError> {
    use std::collections::BTreeSet;

    let file = fs::File::open(path).map_err(storage_error)?;
    let mut archive = tar::Archive::new(GzDecoder::new(file));
    let mut seen = BTreeSet::new();
    let mut entries = 0_usize;
    let mut total = 0_u64;
    for (index, entry) in archive
        .entries()
        .map_err(archive_inspection_error)?
        .enumerate()
    {
        if index >= MAX_ARCHIVE_ENTRIES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Artifact contains too many entries.",
                false,
            ));
        }
        let entry = entry.map_err(archive_inspection_error)?;
        let header = entry.header();
        let kind = header.entry_type();
        if kind.is_symlink() || kind.is_hard_link() {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The built-in artifact contains an unsafe link.",
                false,
            ));
        }
        if !kind.is_file() && !kind.is_dir() {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The npm package tarball contains an unsupported entry type.",
                false,
            ));
        }
        let raw = entry
            .path()
            .map_err(archive_inspection_error)?
            .to_str()
            .ok_or_else(|| {
                AppRecipeExecutionError::new(
                    "unsafe_archive",
                    "The npm package tarball contains a non-UTF-8 path.",
                    false,
                )
            })?
            .to_string();
        let Some(relative) = native_tar_entry_path(&raw)? else {
            entries += 1;
            continue;
        };
        let validated = validate_archive_paths([(relative.as_str(), false)])?;
        let [relative] = validated.as_slice() else {
            unreachable!()
        };
        if !seen.insert(relative.clone()) {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                format!("Archive contains duplicate path: {relative}"),
                false,
            ));
        }
        entries += 1;
        total = total.saturating_add(header.size().unwrap_or(0));
        if total > MAX_EXTRACTED_BYTES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Extracted artifact exceeds the managed size limit.",
                false,
            ));
        }
    }
    if entries == 0 {
        return Err(AppRecipeExecutionError::new(
            "unsafe_archive",
            "The npm package tarball is empty.",
            false,
        ));
    }
    Ok(())
}

fn extract_native_tarball(path: &Path, destination: &Path) -> Result<(), AppRecipeExecutionError> {
    let file = fs::File::open(path).map_err(storage_error)?;
    let mut archive = tar::Archive::new(GzDecoder::new(file));
    let mut total = 0_u64;
    for (index, entry) in archive
        .entries()
        .map_err(archive_extraction_error)?
        .enumerate()
    {
        if index >= MAX_ARCHIVE_ENTRIES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Artifact contains too many entries.",
                false,
            ));
        }
        let mut entry = entry.map_err(archive_extraction_error)?;
        let header = entry.header();
        let kind = header.entry_type();
        let mode = header.mode().unwrap_or(0o644);
        if kind.is_symlink() || kind.is_hard_link() {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The built-in artifact contains an unsafe link.",
                false,
            ));
        }
        if !kind.is_file() && !kind.is_dir() {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The npm package tarball contains an unsupported entry type.",
                false,
            ));
        }
        let raw = entry
            .path()
            .map_err(archive_extraction_error)?
            .to_str()
            .ok_or_else(|| {
                AppRecipeExecutionError::new(
                    "unsafe_archive",
                    "The npm package tarball contains a non-UTF-8 path.",
                    false,
                )
            })?
            .to_string();
        let Some(relative) = native_tar_entry_path(&raw)? else {
            continue;
        };
        let validated = validate_archive_paths([(relative.as_str(), false)])?;
        let [relative] = validated.as_slice() else {
            unreachable!()
        };
        if relative.split('/').count() > 100 {
            return Err(archive_extraction_error(
                "Archive path exceeds the maximum extraction depth of 100.",
            ));
        }
        let target = destination.join(relative);
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(archive_extraction_error)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(archive_extraction_error)?;
        }
        let mut output = fs::File::create(&target).map_err(archive_extraction_error)?;
        let copied = std::io::copy(&mut entry, &mut output).map_err(archive_extraction_error)?;
        total = total.saturating_add(copied);
        if total > MAX_EXTRACTED_BYTES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Extracted artifact exceeds the managed size limit.",
                false,
            ));
        }
        output.flush().map_err(archive_extraction_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = (mode & 0o755) | 0o600;
            let _ = fs::set_permissions(&target, fs::Permissions::from_mode(mode));
        }
    }
    Ok(())
}

fn create_archive_staging(
    install_root: &Path,
    app_id: &str,
) -> Result<PathBuf, AppRecipeExecutionError> {
    let parent = install_root.parent().ok_or_else(|| {
        AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "Archive installRoot must have a parent directory.",
            false,
        )
    })?;
    fs::create_dir_all(parent).map_err(storage_error)?;
    let staging = parent.join(format!(".install-{app_id}-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).map_err(storage_error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o700));
    }
    Ok(staging)
}

struct ArchiveManifest {
    install_root: PathBuf,
    files: Vec<String>,
}

fn storage_error(error: std::io::Error) -> AppRecipeExecutionError {
    AppRecipeExecutionError::new("app_operation_failed", error.to_string(), true)
}

fn archive_inspection_error(error: impl std::fmt::Display) -> AppRecipeExecutionError {
    AppRecipeExecutionError::new("archive_inspection_failed", error.to_string(), false)
}

fn archive_extraction_error(error: impl std::fmt::Display) -> AppRecipeExecutionError {
    AppRecipeExecutionError::new("archive_extraction_failed", error.to_string(), false)
}

fn bounded(value: &str) -> String {
    truncate_utf16_tail(value, MAX_LOG_CHARS)
}

fn source_policy_error(
    error: crate::install_environment::AppInstallEnvironmentError,
) -> AppRecipeExecutionError {
    AppRecipeExecutionError::new(&error.code, error.message, false)
}

fn phase(context: &AppRecipeExecutionContext, value: &str) {
    phase_with_progress(context, value, None);
}

fn phase_with_progress(
    context: &AppRecipeExecutionContext,
    value: &str,
    progress: Option<AppManagementProgress>,
) {
    if let Some(on_phase) = &context.on_phase {
        on_phase(value, progress);
    }
}

fn valid_system_package(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'+' | b'.' | b'_' | b':' | b'@' | b'/' | b'-')
        })
}

fn valid_node_package(value: &str) -> bool {
    fn segment(value: &str) -> bool {
        !value.is_empty()
            && value.len() <= 100
            && value
                .bytes()
                .next()
                .is_some_and(|byte| byte.is_ascii_alphanumeric())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    }

    if let Some(scoped) = value.strip_prefix('@') {
        let Some((scope, name)) = scoped.split_once('/') else {
            return false;
        };
        !name.contains('/') && segment(scope) && segment(name)
    } else {
        !value.contains('/') && segment(value)
    }
}

fn resolved_command(
    executable: &str,
    args: Vec<String>,
    env: &BTreeMap<String, String>,
    timeout: Duration,
    platform: FinalComputerPlatform,
    win32_shim_when_unresolved: bool,
) -> Result<AppRecipeCommand, AppRecipeExecutionError> {
    let invocation = command_invocation(
        executable,
        &args,
        &CommandInvocationOptions {
            resolver: ExecutableResolverOptions {
                env: env.clone(),
                platform: recipe_platform(platform),
                ..ExecutableResolverOptions::default()
            },
            win32_shim_when_unresolved,
        },
    )
    .map_err(|error| AppRecipeExecutionError::new(error.code(), error.to_string(), false))?;
    Ok(AppRecipeCommand {
        executable: invocation.executable.display().to_string(),
        args: invocation.args,
        env: invocation.env,
        timeout,
        termination_grace: Duration::from_secs(5),
    })
}

fn recipe_platform(platform: FinalComputerPlatform) -> Platform {
    match platform {
        FinalComputerPlatform::Linux => Platform::Linux,
        FinalComputerPlatform::Darwin => Platform::MacOs,
        FinalComputerPlatform::Win32 => Platform::Windows,
        FinalComputerPlatform::Freebsd
        | FinalComputerPlatform::Openbsd
        | FinalComputerPlatform::Aix
        | FinalComputerPlatform::Sunos => Platform::OtherUnix,
        FinalComputerPlatform::Unknown => Platform::current(),
    }
}

fn system_package_command(
    operation: AppManagementOperation,
    installer: AppInstaller,
    packages: &[String],
    recipe_privilege: AppInstallPrivilege,
    capabilities: &FinalComputerCapabilities,
    env: &BTreeMap<String, String>,
    apt_options: &[String],
) -> Result<AppRecipeCommand, AppRecipeExecutionError> {
    let (executable, action): (&str, &[&str]) = match installer {
        AppInstaller::Apt => (
            "apt-get",
            match operation {
                AppManagementOperation::Install => &["install", "-y", "--no-install-recommends"],
                AppManagementOperation::Update => {
                    &["install", "-y", "--only-upgrade", "--no-install-recommends"]
                }
                AppManagementOperation::Uninstall => &["remove", "-y"],
            },
        ),
        AppInstaller::Dnf => (
            "dnf",
            match operation {
                AppManagementOperation::Install => &["install", "-y"],
                AppManagementOperation::Update => &["upgrade", "-y"],
                AppManagementOperation::Uninstall => &["remove", "-y"],
            },
        ),
        AppInstaller::Brew => (
            "brew",
            match operation {
                AppManagementOperation::Install => &["install"],
                AppManagementOperation::Update => &["upgrade"],
                AppManagementOperation::Uninstall => &["uninstall"],
            },
        ),
        AppInstaller::Npm => unreachable!("npm is not a system package installer"),
    };
    let args = if installer == AppInstaller::Apt {
        apt_options.to_vec()
    } else {
        Vec::new()
    }
    .into_iter()
    .chain(action.iter().map(ToString::to_string))
    .chain(packages.iter().cloned())
    .collect::<Vec<_>>();
    if capabilities.privilege == AppInstallPrivilege::Root
        || recipe_privilege == AppInstallPrivilege::User
    {
        return resolved_command(
            executable,
            args,
            env,
            PACKAGE_COMMAND_TIMEOUT,
            capabilities.platform,
            false,
        );
    }
    if capabilities.privilege == AppInstallPrivilege::PasswordlessSudo {
        return Ok(AppRecipeCommand {
            executable: "sudo".to_string(),
            args: ["-n".to_string(), executable.to_string()]
                .into_iter()
                .chain(args)
                .collect(),
            env: BTreeMap::new(),
            timeout: PACKAGE_COMMAND_TIMEOUT,
            termination_grace: Duration::from_secs(5),
        });
    }
    Err(AppRecipeExecutionError::new(
        "insufficient_privilege",
        "The controlled instance cannot run this system package recipe.",
        false,
    ))
}

async fn apt_refresh_command(
    recipe_privilege: AppInstallPrivilege,
    capabilities: &FinalComputerCapabilities,
    apt_options: &[String],
) -> Result<AppRecipeCommand, AppRecipeExecutionError> {
    if capabilities.privilege == AppInstallPrivilege::Root
        || recipe_privilege == AppInstallPrivilege::User
    {
        return Ok(AppRecipeCommand {
            executable: "apt-get".to_string(),
            args: apt_options
                .iter()
                .cloned()
                .chain(std::iter::once("update".to_string()))
                .collect(),
            env: BTreeMap::new(),
            timeout: PACKAGE_COMMAND_TIMEOUT,
            termination_grace: Duration::from_secs(5),
        });
    }
    if capabilities.privilege == AppInstallPrivilege::PasswordlessSudo {
        return Ok(AppRecipeCommand {
            executable: "sudo".to_string(),
            args: vec!["-n".to_string(), "apt-get".to_string()]
                .into_iter()
                .chain(apt_options.iter().cloned())
                .chain(std::iter::once("update".to_string()))
                .collect(),
            env: BTreeMap::new(),
            timeout: PACKAGE_COMMAND_TIMEOUT,
            termination_grace: Duration::from_secs(5),
        });
    }
    Err(AppRecipeExecutionError::new(
        "insufficient_privilege",
        "The controlled instance cannot refresh the apt package index.",
        false,
    ))
}

pub(crate) fn valid_node_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 121
        && value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'_' | b'-'))
}

fn valid_managed_app_id(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.contains('/')
        && !value.contains('\\')
}

fn managed_node_package_dir(
    install_base_dir: &Path,
    app_id: &str,
) -> Result<PathBuf, AppRecipeExecutionError> {
    if !valid_managed_app_id(app_id) {
        return Err(AppRecipeExecutionError::new(
            "invalid_app_id",
            "The managed app id is invalid.",
            false,
        ));
    }
    Ok(install_base_dir.join(MANAGED_NODE_PACKAGE_DIR).join(app_id))
}

fn managed_node_package_staging(
    install_base_dir: &Path,
    app_id: &str,
) -> Result<PathBuf, AppRecipeExecutionError> {
    if !valid_managed_app_id(app_id) {
        return Err(AppRecipeExecutionError::new(
            "invalid_app_id",
            "The managed app id is invalid.",
            false,
        ));
    }
    Ok(install_base_dir
        .join(MANAGED_NODE_PACKAGE_DIR)
        .join(".staging")
        .join(format!("{app_id}-{}", uuid::Uuid::new_v4())))
}

fn verify_managed_node_package(
    staging: &Path,
    packages: &[String],
    app_id: &str,
) -> Result<(), AppRecipeExecutionError> {
    let launcher = staging.join("node_modules/.bin").join(app_id);
    let launcher = resolve_executable(&launcher.display().to_string(), &BTreeMap::new(), None);
    let owned = launcher
        .and_then(|launcher| fs::canonicalize(launcher).ok())
        .zip(fs::canonicalize(staging).ok())
        .is_some_and(|(launcher, root)| launcher.starts_with(root));
    if !owned {
        return Err(AppRecipeExecutionError::new(
            "postcondition_failed",
            "The staged package has no executable managed launcher.",
            false,
        ));
    }
    for package in packages {
        let package_root = staging
            .join("node_modules")
            .join(package.split('/').collect::<PathBuf>());
        let manifest_path = package_root.join("package.json");
        let raw = fs::read_to_string(&manifest_path).map_err(|error| {
            AppRecipeExecutionError::new(
                "postcondition_failed",
                format!("Installed package {package} has no readable package manifest: {error}"),
                false,
            )
        })?;
        let manifest = serde_json::from_str::<Value>(&raw).map_err(|error| {
            AppRecipeExecutionError::new(
                "postcondition_failed",
                format!("Installed package {package} has an invalid package manifest: {error}"),
                false,
            )
        })?;
        let bins = match manifest.get("bin") {
            Some(Value::String(value)) => vec![value.clone()],
            Some(Value::Object(values)) => values
                .values()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect(),
            _ => Vec::new(),
        };
        if bins.is_empty()
            || bins.iter().any(|value| {
                let candidate = package_root.join(value);
                !candidate.starts_with(&package_root) || !candidate.is_file()
            })
        {
            return Err(AppRecipeExecutionError::new(
                "postcondition_failed",
                format!("Installed package {package} has no usable executable."),
                false,
            ));
        }
    }
    Ok(())
}

fn write_managed_node_package_manifest(
    staging: &Path,
    app_id: &str,
    packages: &[String],
    version: &str,
    pinned: bool,
) -> Result<(), AppRecipeExecutionError> {
    let packages = packages
        .iter()
        .map(|package| (package.clone(), Value::String(version.to_string())))
        .collect::<serde_json::Map<_, _>>();
    let mut manifest = json!({
        "appId": app_id,
        "packages": packages,
        "source": "npm",
        "installedAt": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
    if pinned {
        manifest["pinned"] = json!(true);
    }
    fs::write(
        staging.join("managed-app.json"),
        format!(
            "{}\n",
            serde_json::to_string_pretty(&manifest).unwrap_or_default()
        ),
    )
    .map_err(|error| AppRecipeExecutionError::new("storage_error", error.to_string(), false))
}

fn replace_managed_node_package(
    install_base_dir: &Path,
    app_id: &str,
    staging: &Path,
) -> Result<(), AppRecipeExecutionError> {
    let target = managed_node_package_dir(install_base_dir, app_id)?;
    let previous = target.with_file_name(format!(
        "{}.previous-{}",
        target
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or(app_id),
        uuid::Uuid::new_v4()
    ));
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            AppRecipeExecutionError::new("storage_error", error.to_string(), false)
        })?;
    }
    if target.exists() {
        fs::rename(&target, &previous).map_err(|error| {
            AppRecipeExecutionError::new("storage_error", error.to_string(), false)
        })?;
    }
    if let Err(error) = fs::rename(staging, &target) {
        if previous.exists() {
            let _ = fs::rename(&previous, &target);
        }
        return Err(AppRecipeExecutionError::new(
            "storage_error",
            error.to_string(),
            false,
        ));
    }
    let _ = fs::remove_dir_all(previous);
    Ok(())
}

fn node_package_command(
    operation: AppManagementOperation,
    packages: &[String],
    version: Option<&str>,
    managed_prefix: Option<&Path>,
    recipe_privilege: AppInstallPrivilege,
    capabilities: &FinalComputerCapabilities,
    env: &BTreeMap<String, String>,
) -> Result<AppRecipeCommand, AppRecipeExecutionError> {
    let package_specs = version
        .filter(|_| managed_prefix.is_some())
        .map(|version| {
            packages
                .iter()
                .map(|package| format!("{package}@{version}"))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| packages.to_vec());
    let args = if let Some(prefix) = managed_prefix {
        [
            "install".to_string(),
            "--prefix".to_string(),
            prefix.display().to_string(),
            "--no-save".to_string(),
            "--include=optional".to_string(),
            "--no-audit".to_string(),
            "--no-fund".to_string(),
        ]
        .into_iter()
        .chain(package_specs)
        .collect::<Vec<_>>()
    } else if operation == AppManagementOperation::Uninstall {
        ["uninstall", "--global"]
            .into_iter()
            .map(ToString::to_string)
            .chain(package_specs)
            .collect::<Vec<_>>()
    } else {
        [
            "install",
            "--global",
            "--include=optional",
            "--no-audit",
            "--no-fund",
        ]
        .into_iter()
        .map(ToString::to_string)
        .chain(package_specs)
        .collect::<Vec<_>>()
    };
    if managed_prefix.is_some()
        || capabilities.privilege == AppInstallPrivilege::Root
        || recipe_privilege == AppInstallPrivilege::User
    {
        return resolved_command(
            "npm",
            args,
            env,
            PACKAGE_COMMAND_TIMEOUT,
            capabilities.platform,
            true,
        );
    }
    if capabilities.privilege == AppInstallPrivilege::PasswordlessSudo {
        let command = resolved_command(
            "npm",
            args,
            env,
            PACKAGE_COMMAND_TIMEOUT,
            capabilities.platform,
            true,
        )?;
        let mut environment = Vec::new();
        for key in [
            "PATH",
            "npm_config_registry",
            "NPM_CONFIG_REGISTRY",
            "npm_config_cache",
        ] {
            if let Some((name, value)) = command
                .env
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(key))
            {
                environment.push(format!("{name}={value}"));
            }
        }
        return Ok(AppRecipeCommand {
            executable: "sudo".to_string(),
            args: ["-n".to_string(), "env".to_string()]
                .into_iter()
                .chain(environment)
                .chain(std::iter::once(command.executable))
                .chain(command.args)
                .collect(),
            env: BTreeMap::new(),
            timeout: PACKAGE_COMMAND_TIMEOUT,
            termination_grace: Duration::from_secs(5),
        });
    }
    Err(AppRecipeExecutionError::new(
        "insufficient_privilege",
        "The controlled instance cannot run this Node package recipe.",
        false,
    ))
}

fn npm_retirement_directory(stderr: &str, packages: &[String]) -> Option<PathBuf> {
    if !stderr
        .lines()
        .any(|line| line.trim() == "npm ERR! code ENOTEMPTY")
    {
        return None;
    }
    let field = |prefix: &str| {
        stderr
            .lines()
            .find_map(|line| line.strip_prefix(prefix).map(str::trim))
            .filter(|value| !value.is_empty())
    };
    let source = PathBuf::from(field("npm ERR! path ")?);
    let destination = PathBuf::from(field("npm ERR! dest ")?);
    if !source.is_absolute() || !destination.is_absolute() || packages.len() != 1 {
        return None;
    }
    let segments = packages[0]
        .split('/')
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>();
    let leaf = segments.last()?;
    if !source.ends_with(Path::new("node_modules").join(segments.iter().collect::<PathBuf>()))
        || source.parent() != destination.parent()
    {
        return None;
    }
    let name = destination.file_name()?.to_str()?;
    let prefix = format!(".{leaf}-");
    (name.starts_with(&prefix)
        && name[prefix.len()..]
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')))
    .then_some(destination)
}

fn npm_retirement_cleanup_command(
    command: &AppRecipeCommand,
    destination: &Path,
    capabilities: &FinalComputerCapabilities,
) -> AppRecipeCommand {
    if capabilities.platform == FinalComputerPlatform::Win32 {
        return AppRecipeCommand {
            executable: std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string()),
            args: vec![
                "/d".to_string(),
                "/s".to_string(),
                "/c".to_string(),
                "rmdir".to_string(),
                "/s".to_string(),
                "/q".to_string(),
                destination.display().to_string(),
            ],
            env: BTreeMap::new(),
            timeout: Duration::from_secs(60),
            termination_grace: Duration::from_secs(5),
        };
    }
    if command.executable == "sudo" {
        AppRecipeCommand {
            executable: "sudo".to_string(),
            args: vec![
                "-n".to_string(),
                "rm".to_string(),
                "-rf".to_string(),
                "--".to_string(),
                destination.display().to_string(),
            ],
            env: BTreeMap::new(),
            timeout: Duration::from_secs(60),
            termination_grace: Duration::from_secs(5),
        }
    } else {
        AppRecipeCommand {
            executable: "rm".to_string(),
            args: vec![
                "-rf".to_string(),
                "--".to_string(),
                destination.display().to_string(),
            ],
            env: BTreeMap::new(),
            timeout: Duration::from_secs(60),
            termination_grace: Duration::from_secs(5),
        }
    }
}

pub async fn run_app_recipe_command(
    command: AppRecipeCommand,
    hooks: AppRecipeHooks,
) -> Result<AppRecipeCommandResult, AppRecipeExecutionError> {
    let mut process = Command::new(&command.executable);
    process
        .args(&command.args)
        .envs(&command.env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    process.process_group(0);
    let mut child = process.spawn().map_err(|error| {
        AppRecipeExecutionError::new("command_start_failed", error.to_string(), true)
    })?;
    let stdout = child.stdout.take().expect("stdout pipe");
    let stderr = child.stderr.take().expect("stderr pipe");
    let stdout_hook = hooks.on_output.clone();
    let stderr_hook = hooks.on_output.clone();
    let windows_text = is_windows_interpreter(&command.executable);
    let stdout_task = tokio::spawn(read_stream(stdout, "stdout", stdout_hook, windows_text));
    let stderr_task = tokio::spawn(read_stream(stderr, "stderr", stderr_hook, windows_text));
    let status = match tokio::time::timeout(command.timeout, child.wait()).await {
        Ok(result) => result.map_err(|error| {
            AppRecipeExecutionError::new("command_start_failed", error.to_string(), true)
        })?,
        Err(_) => {
            terminate_child(&mut child, false).await;
            if tokio::time::timeout(command.termination_grace, child.wait())
                .await
                .is_err()
            {
                terminate_child(&mut child, true).await;
                let _ = child.wait().await;
            }
            return Err(AppRecipeExecutionError::new(
                "command_timeout",
                format!(
                    "App installer command timed out after {}ms.",
                    command.timeout.as_millis()
                ),
                true,
            ));
        }
    };
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();
    Ok(AppRecipeCommandResult {
        exit_code: status.code().unwrap_or(-1),
        stdout,
        stderr,
    })
}

async fn terminate_child(child: &mut tokio::process::Child, force: bool) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        unsafe {
            libc::kill(
                -(pid as libc::pid_t),
                if force { libc::SIGKILL } else { libc::SIGTERM },
            );
        }
    }
    if force || !cfg!(unix) {
        let _ = child.kill().await;
    }
}

async fn read_stream(
    mut stream: impl AsyncRead + Unpin,
    name: &'static str,
    hook: Option<RecipeOutputHook>,
    windows_text: bool,
) -> String {
    let mut output = String::new();
    let mut buffer = [0_u8; 8192];
    let mut decoder = OutputDecoder::new(windows_text);
    let mut append = |chunk: String| {
        if chunk.is_empty() {
            return;
        }
        output.push_str(&chunk);
        trim_log(&mut output);
        if let Some(hook) = &hook {
            hook(name, &chunk);
        }
    };
    while let Ok(read) = stream.read(&mut buffer).await {
        if read == 0 {
            break;
        }
        append(decoder.push(&buffer[..read]));
    }
    append(decoder.finish());
    output
}

fn trim_log(value: &mut String) {
    if controlled_instance_core::text::utf16_len(value) <= MAX_LOG_CHARS {
        return;
    }
    *value = controlled_instance_core::text::truncate_utf16_tail(value, MAX_LOG_CHARS);
}

fn controlled_path(
    base_dir: &Path,
    relative_path: &str,
) -> Result<PathBuf, AppRecipeExecutionError> {
    let relative = Path::new(relative_path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err(AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "Archive installRoot escapes the managed app root.",
            false,
        ));
    }
    // Keep the configured lexical root, as the Node installer does. Resolving
    // macOS /var aliases here would disagree with ownership and journal paths.
    let base = if base_dir.is_absolute() {
        base_dir.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(storage_error)?
            .join(base_dir)
    };
    let resolved = base.join(relative);
    if resolved == base {
        return Err(AppRecipeExecutionError::new(
            "invalid_builtin_recipe",
            "Archive installRoot escapes the managed app root.",
            false,
        ));
    }
    Ok(resolved)
}

fn manifest_path(state_dir: &Path, app_id: &str) -> PathBuf {
    state_dir.join("manifests").join(format!("{app_id}.json"))
}

fn read_manifest(
    path: &Path,
    expected_root: &Path,
) -> Result<ArchiveManifest, AppRecipeExecutionError> {
    let raw = fs::read_to_string(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            AppRecipeExecutionError::new(
                "ownership_manifest_missing",
                "The archive ownership manifest is missing.",
                false,
            )
        } else {
            storage_error(error)
        }
    })?;
    let value: Value = serde_json::from_str(&raw).map_err(|_| {
        AppRecipeExecutionError::new(
            "ownership_manifest_invalid",
            "The archive ownership manifest is invalid.",
            false,
        )
    })?;
    let install_root = value.get("installRoot").and_then(Value::as_str);
    let files = value.get("files").and_then(Value::as_array);
    if install_root != Some(expected_root.to_string_lossy().as_ref()) || files.is_none() {
        return Err(AppRecipeExecutionError::new(
            "ownership_manifest_invalid",
            "The archive ownership manifest is invalid.",
            false,
        ));
    }
    let files = files
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap_or_default().replace('\\', "/"))
        .collect::<Vec<_>>();
    validate_archive_paths(files.iter().map(|path| (path.as_str(), false)))?;
    Ok(ArchiveManifest {
        install_root: expected_root.to_path_buf(),
        files,
    })
}

fn remove_owned_files(
    install_root: &Path,
    files: &[String],
) -> Result<(), AppRecipeExecutionError> {
    for relative in files {
        let path = install_root.join(relative);
        if !path.starts_with(install_root) {
            return Err(AppRecipeExecutionError::new(
                "ownership_manifest_invalid",
                "An owned path escapes the managed install root.",
                false,
            ));
        }
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(storage_error(error)),
        }
    }
    let mut directories = files
        .iter()
        .filter_map(|file| install_root.join(file).parent().map(Path::to_path_buf))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    directories.sort_by_key(|path| std::cmp::Reverse(path.components().count()));
    for directory in directories {
        let _ = fs::remove_dir(directory);
    }
    Ok(())
}

fn copy_tree(source: &Path, destination: &Path) -> Result<(), AppRecipeExecutionError> {
    fs::create_dir_all(destination).map_err(storage_error)?;
    for entry in fs::read_dir(source).map_err(storage_error)? {
        let entry = entry.map_err(storage_error)?;
        let target = destination.join(entry.file_name());
        if entry.file_type().map_err(storage_error)?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target).map_err(storage_error)?;
        }
    }
    Ok(())
}

fn walk_owned_files(root: &Path) -> Result<Vec<String>, AppRecipeExecutionError> {
    let metadata = fs::symlink_metadata(root).map_err(storage_error)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(AppRecipeExecutionError::new(
            "unsafe_archive",
            "Archive root must be a real directory.",
            false,
        ));
    }
    fn visit(
        root: &Path,
        current: &Path,
        values: &mut Vec<String>,
    ) -> Result<(), AppRecipeExecutionError> {
        for entry in fs::read_dir(current).map_err(storage_error)? {
            let entry = entry.map_err(storage_error)?;
            let metadata = fs::symlink_metadata(entry.path()).map_err(storage_error)?;
            if metadata.file_type().is_symlink() {
                return Err(AppRecipeExecutionError::new(
                    "unsafe_archive",
                    "Extracted archive contains a symbolic link.",
                    false,
                ));
            }
            if metadata.is_dir() {
                visit(root, &entry.path(), values)?;
            } else if metadata.is_file() {
                let relative = entry
                    .path()
                    .strip_prefix(root)
                    .map_err(|_| storage_error(std::io::Error::other("relative path")))?
                    .to_string_lossy()
                    .replace('\\', "/");
                values.push(relative);
            } else {
                return Err(AppRecipeExecutionError::new(
                    "unsafe_archive",
                    "Extracted archive contains an unsupported file type.",
                    false,
                ));
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    visit(root, root, &mut files)?;
    files.sort();
    Ok(files)
}

fn validate_archive_paths<'a>(
    paths: impl IntoIterator<Item = (&'a str, bool)>,
) -> Result<Vec<String>, AppRecipeExecutionError> {
    let mut seen = BTreeSet::new();
    let mut normalized = Vec::new();
    for (path, link) in paths {
        if link || path.contains('\\') || path.contains('\0') {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The built-in artifact contains an unsafe path or link.",
                false,
            ));
        }
        let value = path.trim_start_matches("./").trim_end_matches('/');
        if value.is_empty()
            || value.starts_with('/')
            || value.as_bytes().get(1) == Some(&b':')
            || value
                .split('/')
                .any(|segment| segment.is_empty() || segment == "." || segment == "..")
        {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The built-in artifact contains an unsafe path or link.",
                false,
            ));
        }
        if !seen.insert(value.to_string()) {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                format!("Archive contains duplicate path: {value}"),
                false,
            ));
        }
        normalized.push(value.to_string());
    }
    Ok(normalized)
}

fn archive_reader(format: &str, path: &Path) -> Result<Box<dyn Read>, AppRecipeExecutionError> {
    let file = fs::File::open(path).map_err(storage_error)?;
    Ok(match format {
        "tar.gz" => Box::new(GzDecoder::new(file)),
        "tar.xz" => Box::new(XzDecoder::new(file)),
        _ => {
            return Err(AppRecipeExecutionError::new(
                "unsupported_archive_format",
                "Archive format is not supported.",
                false,
            ))
        }
    })
}

fn inspect_archive(format: &str, path: &Path) -> Result<(), AppRecipeExecutionError> {
    let reader = archive_reader(format, path)?;
    let mut archive = tar::Archive::new(reader);
    let mut paths = Vec::new();
    let mut total = 0_u64;
    let entries = archive.entries().map_err(archive_inspection_error)?;
    for (index, entry) in entries.enumerate() {
        if index >= MAX_ARCHIVE_ENTRIES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Artifact contains too many entries.",
                false,
            ));
        }
        let entry = entry.map_err(archive_inspection_error)?;
        let header = entry.header();
        let kind = header.entry_type();
        let link = kind.is_symlink() || kind.is_hard_link();
        let path = entry
            .path()
            .map_err(archive_inspection_error)?
            .to_string_lossy()
            .to_string();
        if !kind.is_file() && !kind.is_dir() && !link {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "Archive contains an unsupported entry type.",
                false,
            ));
        }
        total = total.saturating_add(header.size().unwrap_or(0));
        if total > MAX_EXTRACTED_BYTES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Extracted artifact exceeds the managed size limit.",
                false,
            ));
        }
        paths.push((path, link));
    }
    validate_archive_paths(paths.iter().map(|(path, link)| (path.as_str(), *link)))?;
    Ok(())
}

fn extract_archive(
    format: &str,
    path: &Path,
    destination: &Path,
) -> Result<(), AppRecipeExecutionError> {
    let reader = archive_reader(format, path)?;
    let mut archive = tar::Archive::new(reader);
    let mut total = 0_u64;
    for (index, entry) in archive
        .entries()
        .map_err(archive_extraction_error)?
        .enumerate()
    {
        if index >= MAX_ARCHIVE_ENTRIES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Artifact contains too many entries.",
                false,
            ));
        }
        let mut entry = entry.map_err(archive_extraction_error)?;
        let header = entry.header();
        let kind = header.entry_type();
        let mode = header.mode().unwrap_or(0o644);
        if kind.is_symlink() || kind.is_hard_link() {
            return Err(AppRecipeExecutionError::new(
                "unsafe_archive",
                "The built-in artifact contains an unsafe path or link.",
                false,
            ));
        }
        let relative = entry
            .path()
            .map_err(archive_extraction_error)?
            .to_string_lossy()
            .to_string();
        let validated = validate_archive_paths([(relative.as_str(), false)])?;
        let [relative] = validated.as_slice() else {
            unreachable!()
        };
        if relative.split('/').count() > 100 {
            return Err(archive_extraction_error(
                "Archive path exceeds the maximum extraction depth of 100.",
            ));
        }
        let target = destination.join(relative);
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(archive_extraction_error)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = (mode & 0o755) | 0o600;
                fs::set_permissions(&target, fs::Permissions::from_mode(mode))
                    .map_err(archive_extraction_error)?;
            }
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(archive_extraction_error)?;
        }
        let mut output = fs::File::create(&target).map_err(archive_extraction_error)?;
        let copied = std::io::copy(&mut entry, &mut output).map_err(archive_extraction_error)?;
        total = total.saturating_add(copied);
        if total > MAX_EXTRACTED_BYTES {
            return Err(AppRecipeExecutionError::new(
                "archive_too_large",
                "Extracted artifact exceeds the managed size limit.",
                false,
            ));
        }
        output.flush().map_err(archive_extraction_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = (mode & 0o755) | 0o600;
            fs::set_permissions(&target, fs::Permissions::from_mode(mode))
                .map_err(archive_extraction_error)?;
        }
    }
    Ok(())
}

fn uninstall_archive(
    state_dir: &Path,
    context: &AppRecipeExecutionContext,
    root: &Path,
    base: &Path,
) -> Result<(), AppRecipeExecutionError> {
    let manifest_file = manifest_path(state_dir, &context.app_id);
    let manifest = read_manifest(&manifest_file, root)?;
    walk_owned_files(root)?;
    let staging = create_archive_staging(root, &context.app_id)?;
    let result = (|| {
        let candidate = staging.join("candidate");
        copy_tree(root, &candidate)?;
        remove_owned_files(&candidate, &manifest.files)?;
        crate::archive_transaction::commit(
            root,
            &staging,
            &candidate,
            &manifest_file,
            &Value::Null,
            base,
        )
    })();
    if !crate::archive_transaction::journal_path(&manifest_file).exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    result?;
    let _ = fs::remove_dir(root);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_protocol::FinalComputerArch;

    fn write_native_tarball(path: &Path, entries: &[(&str, &[u8])], include_link: bool) {
        let file = fs::File::create(path).expect("tarball");
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        for (entry_path, contents) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(contents.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder
                .append_data(&mut header, entry_path, *contents)
                .expect("tar entry");
        }
        if include_link {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            header.set_mode(0o777);
            header.set_cksum();
            builder
                .append_link(&mut header, "package/bin/link", "/bin/sh")
                .expect("tar link");
        }
        builder
            .into_inner()
            .expect("tar encoder")
            .finish()
            .expect("gzip");
    }

    #[tokio::test]
    async fn archive_install_update_failure_uninstall_reinstall_share_complete_ownership_transactions(
    ) {
        fn artifact(content: &str) -> Vec<u8> {
            let gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
            let mut tar = tar::Builder::new(gzip);
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o700);
            header.set_cksum();
            tar.append_data(&mut header, "bin/tool", content.as_bytes())
                .unwrap();
            tar.into_inner().unwrap().finish().unwrap()
        }
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("apps");
        let state = dir.path().join("state");
        let root = base.join("tool");
        let mut executor = AppRecipeExecutor::new(&base, &state);
        let capabilities = crate::detect_final_computer_capabilities_sync();
        let context = AppRecipeExecutionContext {
            pinned: false,
            app_id: "tool".into(),
            capabilities: capabilities.clone(),
            on_phase: None,
            on_command: None,
            on_output: None,
        };
        let recipe = |bytes: &[u8]| InstallRecipe::Archive {
            platforms: vec![capabilities.platform],
            arches: Some(vec![capabilities.arch]),
            privilege: None,
            url: "https://fixtures.invalid/tool.tar.gz".into(),
            sha256: hex::encode(Sha256::digest(bytes)),
            format: "tar.gz".into(),
            install_root: "tool".into(),
        };
        let first = artifact("first");
        executor.archive_fixture = Some(first.clone());
        executor
            .execute(AppManagementOperation::Install, &recipe(&first), &context)
            .await
            .unwrap();
        fs::write(root.join("user"), "preserve").unwrap();
        let next = artifact("next");
        executor.archive_fixture = Some(next.clone());
        assert_eq!(
            executor
                .execute(AppManagementOperation::Update, &recipe(&first), &context)
                .await
                .unwrap_err()
                .code,
            "checksum_mismatch"
        );
        assert_eq!(fs::read_to_string(root.join("bin/tool")).unwrap(), "first");
        executor
            .execute(AppManagementOperation::Update, &recipe(&next), &context)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(root.join("bin/tool")).unwrap(), "next");
        let ownership = InstallRecipe::ArchiveOwnership {
            platforms: vec![capabilities.platform],
            arches: None,
            privilege: None,
            install_root: "tool".into(),
        };
        executor
            .execute(AppManagementOperation::Uninstall, &ownership, &context)
            .await
            .unwrap();
        assert!(!root.join("bin/tool").exists());
        assert!(!manifest_path(&state, "tool").exists());
        assert!(executor
            .execute(AppManagementOperation::Install, &ownership, &context)
            .await
            .is_err());
        executor
            .execute(AppManagementOperation::Install, &recipe(&next), &context)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(root.join("user")).unwrap(), "preserve");
        assert!(manifest_path(&state, "tool").exists());
        assert!(!crate::archive_transaction::pending(&state, "tool"));
    }
    #[test]
    fn native_package_metadata_validates_sri_urls_and_launcher_paths() {
        let integrity = NativePackageIntegrity::parse(
            "sha512-FotDc7bVHwaommtsdDP8PPrH0a5IwC/t8H/LhdEcH4EBqgeYFRCtptiHcuwgvNRCLbTbOyFE/Ur6GzYCljgaSQ==",
        )
        .expect("sha512 integrity");
        assert!(matches!(integrity, NativePackageIntegrity::Sha512(_)));
        assert!(NativePackageIntegrity::parse("sha512-not-base64!").is_none());
        assert!(NativePackageIntegrity::parse("md5-AAAA").is_none());
        assert_eq!(
            npm_tarball_url(
                Some("https://registry.example.test/"),
                "@openai/codex",
                "0.165.0-linux-x64"
            )
            .as_deref(),
            Some("https://registry.example.test/@openai/codex/-/codex-0.165.0-linux-x64.tgz")
        );
        assert!(npm_tarball_url(Some("http://registry.example.test"), "codex", "1.0.0").is_none());
        assert!(valid_native_launch_path("vendor/bin/codex"));
        assert!(!valid_native_launch_path("../codex"));
        assert!(!valid_native_launch_path("vendor\\codex"));
        assert!(!valid_native_launch_path("/usr/bin/codex"));
    }

    #[test]
    fn native_package_sources_prefer_the_policy_then_use_official_and_china_fallbacks() {
        let env = BTreeMap::new();
        assert_eq!(
            npm_registry_candidates(Some("https://registry.example.test/npm/"), &env),
            vec![
                "https://registry.example.test/npm".to_string(),
                "https://registry.npmjs.org".to_string(),
                "https://registry.npmmirror.com".to_string(),
            ]
        );
        assert_eq!(
            npm_registry_candidates(Some("https://registry.npmmirror.com"), &env),
            vec![
                "https://registry.npmmirror.com".to_string(),
                "https://registry.npmjs.org".to_string(),
            ]
        );
        assert_eq!(
            npm_registry_candidates(Some("https://registry.npmjs.org"), &env),
            vec![
                "https://registry.npmjs.org".to_string(),
                "https://registry.npmmirror.com".to_string(),
            ]
        );
    }

    #[test]
    fn native_package_sources_use_the_environment_before_builtin_fallbacks() {
        let env = BTreeMap::from([
            (
                "npm_config_registry".to_string(),
                "https://registry.example.test/team/".to_string(),
            ),
            (
                "unrelated".to_string(),
                "https://registry.example.test/ignored".to_string(),
            ),
        ]);
        assert_eq!(
            npm_registry_candidates(None, &env),
            vec![
                "https://registry.example.test/team".to_string(),
                "https://registry.npmjs.org".to_string(),
                "https://registry.npmmirror.com".to_string(),
            ]
        );
        assert_eq!(
            npm_registry_candidates(None, &BTreeMap::new()),
            vec![
                "https://registry.npmjs.org".to_string(),
                "https://registry.npmmirror.com".to_string(),
            ]
        );
    }

    #[test]
    fn native_package_sources_reject_non_https_or_credentialed_registries() {
        for value in [
            "http://registry.example.test",
            "https://user:secret@registry.example.test",
            "https://registry.example.test/path?token=secret",
            "https://registry.example.test/path#fragment",
        ] {
            assert!(normalized_npm_registry(value).is_none(), "{value}");
        }
        assert_eq!(
            normalized_npm_registry("https://registry.example.test/path/").as_deref(),
            Some("https://registry.example.test/path")
        );
    }

    #[test]
    fn artifact_redirects_must_remain_https_and_bounded() {
        assert!(artifact_redirect_allowed(
            &Url::parse("https://registry.example.test/package.tgz").unwrap(),
            0
        ));
        assert!(!artifact_redirect_allowed(
            &Url::parse("http://registry.example.test/package.tgz").unwrap(),
            0
        ));
        assert!(!artifact_redirect_allowed(
            &Url::parse("https://registry.example.test/package.tgz").unwrap(),
            MAX_ARTIFACT_REDIRECTS
        ));
        for value in [
            "https://user:secret@registry.example.test/package.tgz",
            "https://registry.example.test/package.tgz?token=secret",
            "https://registry.example.test/package.tgz#fragment",
        ] {
            assert!(
                !artifact_redirect_allowed(&Url::parse(value).unwrap(), 0),
                "{value}"
            );
        }
    }

    #[tokio::test]
    async fn native_package_uninstall_requires_a_strict_ownership_manifest() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let target = managed_native_app_root(temporary.path(), "native-tool");
        let launcher = target.join("vendor/bin/tool");
        fs::create_dir_all(launcher.parent().expect("launcher parent")).expect("launcher parent");
        fs::write(&launcher, "#!/bin/sh\nexit 0\n").expect("launcher");
        let manifest_path = target.join("managed-app.json");
        let manifest = |install_root: &str, files: serde_json::Value| {
            serde_json::json!({
                "schemaVersion": 1,
                "appId": "native-tool",
                "version": "1.2.3",
                "package": "native-tool",
                "packageVersion": "1.2.3-linux-x64",
                "integrity": "sha512-FotDc7bVHwaommtsdDP8PPrH0a5IwC/t8H/LhdEcH4EBqgeYFRCtptiHcuwgvNRCLbTbOyFE/Ur6GzYCljgaSQ==",
                "installRoot": install_root,
                "launchPath": "vendor/bin/tool",
                "files": files,
            })
            .to_string()
        };
        let recipe = InstallRecipe::NativePackage {
            platforms: vec![FinalComputerPlatform::Linux],
            arches: Some(vec![FinalComputerArch::X64]),
            privilege: Some(AppInstallPrivilege::User),
            libc: None,
            package: "native-tool".to_string(),
            package_version: "1.2.3-linux-x64".to_string(),
            version: "1.2.3".to_string(),
            integrity: "sha512-FotDc7bVHwaommtsdDP8PPrH0a5IwC/t8H/LhdEcH4EBqgeYFRCtptiHcuwgvNRCLbTbOyFE/Ur6GzYCljgaSQ==".to_string(),
            launch_path: "vendor/bin/tool".to_string(),
            tarball_url: None,
        };
        let context = AppRecipeExecutionContext {
            pinned: false,
            app_id: "native-tool".to_string(),
            capabilities: FinalComputerCapabilities {
                platform: FinalComputerPlatform::Linux,
                arch: FinalComputerArch::X64,
                installers: Vec::new(),
                privilege: AppInstallPrivilege::User,
                installer_access: None,
            },
            on_phase: None,
            on_command: None,
            on_output: None,
        };
        let executor = AppRecipeExecutor::new(temporary.path(), temporary.path().join("state"));
        for invalid in [
            manifest("native/native-tool", serde_json::json!(["vendor/bin/tool"])),
            manifest(
                target.to_string_lossy().as_ref(),
                serde_json::json!(["vendor/bin/tool", "../escape"]),
            ),
        ] {
            fs::write(&manifest_path, invalid).expect("manifest");
            let error = executor
                .execute(AppManagementOperation::Uninstall, &recipe, &context)
                .await
                .expect_err("unsafe manifest must not uninstall");
            assert_eq!(error.code, "ownership_manifest_missing");
            assert!(launcher.is_file());
        }
    }

    #[test]
    fn npm_tarballs_strip_one_package_root_and_reject_links_and_escape_paths() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let archive = temporary.path().join("package.tgz");
        write_native_tarball(&archive, &[("package/bin/tool", b"#!/bin/sh\n")], false);
        inspect_native_tarball(&archive).expect("valid package");
        let extracted = temporary.path().join("root");
        fs::create_dir_all(&extracted).expect("extract root");
        extract_native_tarball(&archive, &extracted).expect("extract");
        assert_eq!(
            fs::read_to_string(extracted.join("bin/tool")).expect("launcher"),
            "#!/bin/sh\n"
        );
        let launcher = verify_native_package(&extracted, "bin/tool").expect("verified launcher");
        assert_eq!(
            launcher,
            fs::canonicalize(extracted.join("bin/tool")).unwrap()
        );

        let escaped = temporary.path().join("escaped.tgz");
        write_native_tarball(&escaped, &[("outside/bin/tool", b"#!/bin/sh\n")], false);
        assert_eq!(
            inspect_native_tarball(&escaped)
                .expect_err("outside package root")
                .code,
            "unsafe_archive"
        );

        let linked = temporary.path().join("linked.tgz");
        write_native_tarball(&linked, &[("package/bin/tool", b"#!/bin/sh\n")], true);
        assert_eq!(
            inspect_native_tarball(&linked)
                .expect_err("archive link")
                .code,
            "unsafe_archive"
        );
    }

    #[test]
    fn node_package_names_and_archive_paths_reject_unsafe_values() {
        assert!(valid_node_version("0.165.0"));
        assert!(valid_node_version("1.18.30"));
        assert!(!valid_node_version(""));
        assert!(!valid_node_version("0.165.0;touch-pwned"));
        assert!(valid_node_package("@task-handoff/thctl"));
        assert!(valid_node_package("OpenAI.Codex"));
        assert!(!valid_node_package("@scope"));
        assert!(!valid_node_package("@scope/"));
        assert!(!valid_node_package("@scope/.hidden"));
        assert!(!valid_node_package("package/extra"));
        assert!(!valid_node_package("../thctl"));
        assert!(validate_archive_paths([("bin/thctl", false)]).is_ok());
        assert!(validate_archive_paths([("../escape", false)]).is_err());
        assert!(validate_archive_paths([("link", true)]).is_err());
    }

    #[test]
    fn archive_staging_is_created_beside_the_install_root() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let install_root = temporary.path().join("apps").join("example");
        let staging = create_archive_staging(&install_root, "example").expect("staging directory");
        assert_eq!(staging.parent(), install_root.parent());
        assert!(staging.is_dir());
    }

    #[test]
    fn managed_node_package_command_uses_a_local_prefix_and_pinned_version() {
        let capabilities = FinalComputerCapabilities {
            platform: FinalComputerPlatform::Linux,
            arch: FinalComputerArch::X64,
            installers: vec![AppInstaller::Npm],
            privilege: AppInstallPrivilege::User,
            installer_access: None,
        };
        let command = node_package_command(
            AppManagementOperation::Install,
            &["@openai/codex".to_string()],
            Some("0.165.0"),
            Some(Path::new("/tmp/managed/codex")),
            AppInstallPrivilege::User,
            &capabilities,
            &BTreeMap::new(),
        )
        .expect("command");
        assert!(!command.args.iter().any(|arg| arg == "--global"));
        assert!(command.args.iter().any(|arg| arg == "--prefix"));
        assert!(command.args.iter().any(|arg| arg == "--no-save"));
        assert!(command.args.iter().any(|arg| arg == "--include=optional"));
        assert!(command
            .args
            .iter()
            .any(|arg| arg == "@openai/codex@0.165.0"));
    }

    #[test]
    fn windows_npm_commands_are_wrapped_by_the_command_interpreter() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let npm = temporary.path().join("npm.cmd");
        std::fs::write(&npm, "@echo off\r\n").expect("npm shim");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o700))
                .expect("permissions");
        }
        let environment = BTreeMap::from([
            ("PATH".to_string(), temporary.path().display().to_string()),
            ("ComSpec".to_string(), "cmd.exe".to_string()),
        ]);

        let command = resolved_command(
            "npm",
            vec!["install".to_string(), "example".to_string()],
            &environment,
            PACKAGE_COMMAND_TIMEOUT,
            FinalComputerPlatform::Win32,
            true,
        )
        .expect("wrapped npm command");

        assert_eq!(command.executable, "cmd.exe");
        assert_eq!(&command.args[..4], ["/d", "/s", "/c", "call"]);
        assert!(command.args[4].eq_ignore_ascii_case(npm.to_str().expect("npm path")));
        assert_eq!(command.args[5..], ["install", "example"]);
    }

    #[test]
    fn npm_retirement_detection_matches_the_node_diagnostics() {
        let stderr = "npm ERR! code ENOTEMPTY\nnpm ERR! path /usr/lib/node_modules/@task-handoff/thctl\nnpm ERR! dest /usr/lib/node_modules/@task-handoff/.thctl-AbC123\n";
        let directory = npm_retirement_directory(stderr, &["@task-handoff/thctl".to_string()]);
        assert_eq!(
            directory.as_deref(),
            Some(Path::new(
                "/usr/lib/node_modules/@task-handoff/.thctl-AbC123"
            ))
        );
    }

    #[cfg(unix)]
    #[test]
    fn staged_node_package_requires_an_owned_executable_launcher() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = tempfile::tempdir().expect("tempdir");
        let stage = root.path().join("stage");
        let package = stage.join("node_modules/@openai/codex");
        fs::create_dir_all(&package).expect("package");
        fs::write(
            package.join("package.json"),
            r#"{"bin":{"codex":"cli.js"}}"#,
        )
        .expect("manifest");
        let cli = package.join("cli.js");
        fs::write(&cli, "#!/bin/sh\nexit 0\n").expect("cli");
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).expect("chmod");
        let packages = vec!["@openai/codex".to_string()];
        assert_eq!(
            verify_managed_node_package(&stage, &packages, "codex")
                .expect_err("missing launcher")
                .code,
            "postcondition_failed"
        );
        let bin = stage.join("node_modules/.bin/codex");
        fs::create_dir_all(bin.parent().expect("bin parent")).expect("bin");
        let external = root.path().join("global-codex");
        fs::copy(&cli, &external).expect("host command");
        symlink(&external, &bin).expect("external link");
        assert!(verify_managed_node_package(&stage, &packages, "codex").is_err());
        fs::remove_file(&bin).expect("remove link");
        symlink("../@openai/codex/cli.js", &bin).expect("owned link");
        verify_managed_node_package(&stage, &packages, "codex").expect("valid private launcher");
    }

    #[test]
    fn managed_node_package_sources_prefer_configuration_then_public_mirrors() {
        let env = BTreeMap::new();
        assert_eq!(
            node_package_registry_attempts(Some("https://registry.example.test/npm/"), &env),
            vec![
                Some("https://registry.example.test/npm".to_string()),
                Some("https://registry.npmjs.org".to_string()),
                Some("https://registry.npmmirror.com".to_string()),
            ]
        );
        assert_eq!(
            node_package_registry_attempts(Some("https://registry.npmmirror.com"), &env),
            vec![
                Some("https://registry.npmmirror.com".to_string()),
                Some("https://registry.npmjs.org".to_string()),
            ]
        );
        assert_eq!(
            node_package_registry_attempts(None, &env),
            vec![
                None,
                Some("https://registry.npmjs.org".to_string()),
                Some("https://registry.npmmirror.com".to_string()),
            ]
        );
    }

    #[test]
    fn managed_node_package_sources_use_the_environment_registry() {
        let env = BTreeMap::from([(
            "npm_config_registry".to_string(),
            "https://registry.example.test/team/".to_string(),
        )]);
        assert_eq!(
            node_package_registry_attempts(None, &env),
            vec![
                Some("https://registry.example.test/team".to_string()),
                Some("https://registry.npmjs.org".to_string()),
                Some("https://registry.npmmirror.com".to_string()),
            ]
        );
        assert_eq!(
            npm_package_version_url(
                "https://registry.example.test/npm/",
                "@openai/codex",
                "0.165.0"
            ),
            Some("https://registry.example.test/npm/@openai/codex/0.165.0".to_string())
        );
        assert_eq!(
            npm_package_version_url("http://registry.example.test", "codex", "1.0.0"),
            None
        );
    }

    #[test]
    fn npm_transport_failures_are_retryable_but_package_failures_are_not() {
        for diagnostic in [
            "npm ERR! code ETIMEDOUT\nnpm ERR! network request to https://registry.example.test failed",
            "npm ERR! code EAI_AGAIN\nnpm ERR! network timeout at: https://registry.example.test",
            "npm ERR! code ECONNREFUSED",
            "npm ERR! code E503",
        ] {
            assert!(npm_failure_is_network(diagnostic), "{diagnostic}");
        }
        for diagnostic in [
            "npm ERR! code E404\nnpm ERR! 404 Not Found",
            "npm ERR! code EINTEGRITY",
            "npm ERR! code EPERM",
            "npm ERR! code ENOTEMPTY",
            "npm ERR! code ETARGET",
            "",
        ] {
            assert!(!npm_failure_is_network(diagnostic), "{diagnostic}");
        }
    }

    #[cfg(unix)]
    fn write_fake_npm(root: &Path) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let bin = root.join("bin");
        fs::create_dir_all(&bin).expect("fake npm dir");
        let npm = bin.join("npm");
        fs::write(
            &npm,
            r#"#!/bin/sh
printf '%s\n' "${npm_config_registry:-unset}" >> "$FAKE_NPM_LOG"
if [ "${npm_config_registry:-}" = "https://unreachable.example.test" ]; then
  printf 'npm ERR! code ETIMEDOUT\nnpm ERR! network request to https://unreachable.example.test/@openai/codex failed, reason: connect ETIMEDOUT\n' >&2
  exit 1
fi
if [ "${npm_config_registry:-}" = "https://broken.example.test" ]; then
  printf 'npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://broken.example.test/@openai/codex\n' >&2
  exit 1
fi
prefix=""
previous=""
for arg in "$@"; do
  if [ "$previous" = "--prefix" ]; then prefix="$arg"; fi
  previous="$arg"
done
mkdir -p "$prefix/node_modules/@openai/codex/bin" "$prefix/node_modules/.bin"
printf '{"bin":{"codex":"bin/codex.js"}}\n' > "$prefix/node_modules/@openai/codex/package.json"
printf '#!/bin/sh\nexit 0\n' > "$prefix/node_modules/@openai/codex/bin/codex.js"
chmod 755 "$prefix/node_modules/@openai/codex/bin/codex.js"
ln -sfn "../@openai/codex/bin/codex.js" "$prefix/node_modules/.bin/codex"
echo installed
"#,
        )
        .expect("fake npm");
        fs::set_permissions(&npm, fs::Permissions::from_mode(0o755)).expect("chmod");
        bin
    }

    #[cfg(unix)]
    fn managed_node_context(
        output: Option<Arc<dyn Fn(&str, &str) + Send + Sync>>,
    ) -> AppRecipeExecutionContext {
        AppRecipeExecutionContext {
            pinned: false,
            app_id: "codex".into(),
            capabilities: FinalComputerCapabilities {
                platform: FinalComputerPlatform::Linux,
                arch: FinalComputerArch::X64,
                installers: vec![AppInstaller::Npm],
                privilege: AppInstallPrivilege::User,
                installer_access: None,
            },
            on_phase: None,
            on_command: None,
            on_output: output,
        }
    }

    #[cfg(unix)]
    fn managed_node_recipe() -> InstallRecipe {
        InstallRecipe::NodePackage {
            platforms: vec![FinalComputerPlatform::Linux],
            arches: Some(vec![FinalComputerArch::X64]),
            privilege: Some(AppInstallPrivilege::User),
            installer: AppInstaller::Npm,
            packages: vec!["@openai/codex".to_string()],
            managed: true,
            version: Some("0.165.0".to_string()),
            bin_name: Some("codex".to_string()),
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn managed_node_package_falls_back_after_a_transport_failure() {
        let root = tempfile::tempdir().expect("tempdir");
        let bin = write_fake_npm(root.path());
        let log = root.path().join("npm.log");
        let mut executor =
            AppRecipeExecutor::new(root.path().join("apps"), root.path().join("state"))
                .with_npm_source_probe(Arc::new(|_registry: &str| Ok(())));
        executor.env.insert(
            "PATH".to_string(),
            format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", bin.display()),
        );
        executor.env.insert(
            "npm_config_registry".to_string(),
            "https://unreachable.example.test".to_string(),
        );
        executor.env.insert(
            "NPM_CONFIG_REGISTRY".to_string(),
            "https://unreachable.example.test".to_string(),
        );
        executor
            .env
            .insert("FAKE_NPM_LOG".to_string(), log.display().to_string());
        let output = Arc::new(std::sync::Mutex::new(String::new()));
        let captured = output.clone();
        let context = managed_node_context(Some(Arc::new(move |_, chunk: &str| {
            captured.lock().expect("output").push_str(chunk);
        })));

        executor
            .execute(
                AppManagementOperation::Install,
                &managed_node_recipe(),
                &context,
            )
            .await
            .expect("fallback install");

        let registries = fs::read_to_string(&log).expect("npm log");
        assert_eq!(
            registries.lines().collect::<Vec<_>>(),
            vec![
                "https://unreachable.example.test",
                "https://registry.npmjs.org"
            ]
        );
        assert!(root
            .path()
            .join("apps/node-package/codex/node_modules/@openai/codex/package.json")
            .exists());
        let output = output.lock().expect("output").clone();
        assert!(output.contains("Using fallback npm source https://registry.npmjs.org"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn managed_node_package_keeps_the_source_for_package_content_failures() {
        let root = tempfile::tempdir().expect("tempdir");
        let bin = write_fake_npm(root.path());
        let log = root.path().join("npm.log");
        let mut executor =
            AppRecipeExecutor::new(root.path().join("apps"), root.path().join("state"))
                .with_npm_source_probe(Arc::new(|_registry: &str| Ok(())));
        executor.env.insert(
            "PATH".to_string(),
            format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", bin.display()),
        );
        executor.env.insert(
            "npm_config_registry".to_string(),
            "https://broken.example.test".to_string(),
        );
        executor.env.insert(
            "NPM_CONFIG_REGISTRY".to_string(),
            "https://broken.example.test".to_string(),
        );
        executor
            .env
            .insert("FAKE_NPM_LOG".to_string(), log.display().to_string());

        let error = executor
            .execute(
                AppManagementOperation::Install,
                &managed_node_recipe(),
                &managed_node_context(None),
            )
            .await
            .expect_err("package content failure");

        assert_eq!(error.code, "package_manager_failed");
        assert_eq!(
            fs::read_to_string(&log)
                .expect("npm log")
                .lines()
                .collect::<Vec<_>>(),
            vec!["https://broken.example.test"]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn managed_node_package_reports_unreachable_sources_and_preserves_the_previous_install() {
        let root = tempfile::tempdir().expect("tempdir");
        let bin = write_fake_npm(root.path());
        let log = root.path().join("npm.log");
        let target = root.path().join("apps/node-package/codex");
        fs::create_dir_all(&target).expect("previous install");
        fs::write(
            target.join("managed-app.json"),
            r#"{"appId":"codex","packages":{"@openai/codex":"0.164.0"}}"#,
        )
        .expect("previous manifest");
        let mut executor =
            AppRecipeExecutor::new(root.path().join("apps"), root.path().join("state"))
                .with_npm_source_probe(Arc::new(|registry: &str| {
                    Err(format!("unreachable {registry}"))
                }));
        executor.env.insert(
            "PATH".to_string(),
            format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", bin.display()),
        );
        executor.env.insert(
            "npm_config_registry".to_string(),
            "https://unreachable.example.test".to_string(),
        );
        executor.env.insert(
            "NPM_CONFIG_REGISTRY".to_string(),
            "https://unreachable.example.test".to_string(),
        );
        executor
            .env
            .insert("FAKE_NPM_LOG".to_string(), log.display().to_string());

        let error = executor
            .execute(
                AppManagementOperation::Update,
                &managed_node_recipe(),
                &managed_node_context(None),
            )
            .await
            .expect_err("offline sources");

        assert_eq!(error.code, "npm_registry_unavailable");
        assert!(error.retryable);
        assert!(error.message.contains("https://registry.npmjs.org"));
        assert!(error.message.contains("https://registry.npmmirror.com"));
        assert!(!log.exists(), "npm must not run without a reachable source");
        assert!(fs::read_to_string(target.join("managed-app.json"))
            .expect("previous manifest")
            .contains("0.164.0"));
    }
}
