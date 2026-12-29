import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../src/api/client.ts";
import { translateApiError } from "../src/i18n/apiError.ts";
import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";

const english = createControlPlaneI18nForTest("en-US").global.t;
const chinese = createControlPlaneI18nForTest("zh-CN").global.t;

test("known ApiError codes use localized messages instead of the server message", () => {
  const error = new ApiError("server diagnostic must not be classified", "AUTH_LOGIN_FAILED", 401);
  assert.equal(translateApiError(error, english), "The username or password is incorrect.");
  assert.equal(translateApiError(error, chinese), "用户名或密码不正确。");
});

test("a cloud binding recovery error tells the user where to unblock sign-in", () => {
  const error = new ApiError("internal close reason", "CLOUD_REMOTE_BINDING_EXISTS", 409);
  assert.equal(
    translateApiError(error, english),
    "This Control Plane is still bound in the cloud. Disconnect or unbind it in the cloud platform, then sign in again.",
  );
  assert.equal(
    translateApiError(error, chinese),
    "此控制面板在云平台仍有绑定。请前往云平台断开或解绑该控制面板，然后重新登录。",
  );
});

test("cloud registration failures use distinct actionable messages", () => {
  const cases = [
    [
      "CLOUD_BINDING_OWNER_CONFLICT",
      "The current user could not be verified as the original binding administrator. Sign in as that administrator, or disconnect the relay binding before binding again.",
      "无法确认当前用户是原绑定管理员。请使用原管理员登录；如需更换管理员，请先断开中转绑定，再重新绑定。",
    ],
    [
      "CLOUD_CLOCK_SKEW",
      "Your computer's clock differs too much from the cloud platform, so cloud registration was rejected. Turn on automatic date and time, then retry.",
      "本机时间与云平台相差较大，云平台拒绝了注册。请开启系统自动时间同步，校准时间后重试。",
    ],
    [
      "CLOUD_BINDING_CREDENTIAL_REQUIRED",
      "This Control Plane's saved binding is missing its cloud credential. Sign in again and complete the binding to restore it.",
      "本地绑定缺少云端凭据，无法恢复注册。请重新登录并完成绑定。",
    ],
    [
      "CLOUD_CONTROL_REGISTRATION_RETRY_REQUIRED",
      "The cloud registration challenge expired or is no longer valid. Start the sign-in or binding again.",
      "云端注册验证已过期或失效，请重新发起登录或绑定。",
    ],
    [
      "CLOUD_CONTROL_REGISTRATION_REJECTED",
      "The cloud platform rejected this Control Plane's registration. Check the cloud binding and try again.",
      "云平台拒绝了此控制面板的注册，请检查云端绑定状态后重试。",
    ],
  ];

  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }

  const clockSkew = translateApiError({ code: "CLOUD_CLOCK_SKEW" }, english);
  const clockSkewChinese = translateApiError({ code: "CLOUD_CLOCK_SKEW" }, chinese);
  assert.doesNotMatch(clockSkew, /unbind/i);
  assert.doesNotMatch(clockSkewChinese, /解绑/);
});

test("remote desktop failures use actionable localized messages", () => {
  const cases = [
    ["REMOTE_DESKTOP_TURN_UNAVAILABLE", "Remote desktop relay configuration is unavailable. Check the TURN service and its clock health, then try again.", "远程桌面中继配置不可用。请检查 TURN 服务和时钟健康状态后重试。"],
    ["REMOTE_DESKTOP_SIGNAL_ORIGIN", "The remote desktop signaling connection was rejected. Use the configured HTTPS address, or ask an administrator to enable private-network HTTP access.", "远程桌面信令连接被拒绝，请使用配置的 HTTPS 地址，或由管理员启用局域网 HTTP 访问。"],
    ["REMOTE_DESKTOP_NOT_INSTALLED", "The remote desktop component is not installed on this instance.", "此实例尚未安装远程桌面组件。"],
    ["REMOTE_DESKTOP_PROTOCOL_MISMATCH", "The remote desktop component uses an incompatible protocol. Update the component, then try again.", "远程桌面组件协议不兼容，请更新组件后重试。"],
    ["REMOTE_DESKTOP_WINDOW_UNAVAILABLE", "The selected window was closed or is no longer available. Switch to another view, then reconnect.", "所选窗口已关闭或已不可用，请切换其他画面后重新连接。"],
  ];

  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }
});

test("stable instance, node, and model errors have localized messages", () => {
  const cases = [
    ["DOCKER_LOCAL_DAEMON_REQUIRED", "Connect the Node Agent to a Docker daemon on the same machine.", "请将节点代理的 Docker 连接切换到同一台设备上的 Docker 服务。"],
    ["DOCKER_MOUNT_PROBE_UNAVAILABLE", "Checking directory sharing requires a local image. Pull a Docker image on this node, then try again.", "验证目录共享需要本地镜像。请先在该节点拉取一个 Docker 镜像，再重试。"],
    ["DOCKER_MOUNTS_UNAVAILABLE", "Docker mounts could not be verified. Check that the Node Agent configuration, startup, and communication directories are shared with Docker.", "无法验证 Docker 挂载。请检查节点代理的配置、启动文件和通信目录是否已共享给 Docker。"],
    ["LOCAL_FOLDER_REQUIRES_INSTANCE_NODE", "Select a local folder owned by the instance node.", "请选择实例所属节点上的本地文件夹。"],
    ["APP_CWD_REQUIRES_LOCAL_FOLDER_SOURCE", "A custom app working directory requires a local folder instance source.", "自定义 App 工作目录需要使用本地文件夹实例来源。"],
    ["NODE_LOCAL_FOLDER_ALREADY_EXISTS", "This project already exists on the node. Select the existing project instead.", "节点上已存在该项目，请直接选择已有项目。"],
    ["NODE_LOCAL_FOLDER_NOT_FOUND", "The selected local folder was not found on the node.", "节点上不存在所选本地文件夹。"],
    ["NODE_FOLDER_PATH_NOT_FOUND", "The folder path does not exist on the node.", "节点上不存在该文件夹路径。"],
    ["NODE_FOLDER_PATH_NOT_DIRECTORY", "The selected path is not a folder.", "所选路径不是文件夹。"],
    ["NODE_FOLDER_PATH_UNREADABLE", "The folder cannot be accessed by the node agent.", "节点代理无法访问该文件夹。"],
    ["LOCAL_NODE_CANNOT_BE_DELETED", "The built-in local node cannot be deleted.", "无法删除内置本地节点。"],
    ["APP_CWD_OUTSIDE_WORKSPACE", "The app working directory must be inside the instance workspace.", "App 工作目录必须位于实例工作区内。"],
    ["MODEL_NOT_FOUND", "The selected model was not found.", "未找到所选模型。"],
    ["MODEL_MERGE_NOTHING_TO_MERGE", "This model has no node copy that can be merged. Nothing was changed.", "该模型没有可合并的节点副本，未做任何改动。"],
    ["MODEL_DISABLED", "The selected model is disabled.", "所选模型已停用。"],
    ["MODEL_APP_MISMATCH", "The selected model is not compatible with this app.", "所选模型与此 App 不兼容。"],
    ["NODE_MODEL_NOT_FOUND", "The selected model was not found on the node.", "节点上不存在所选模型。"],
    ["NODE_MODEL_DISABLED", "The selected model is disabled on the node.", "所选模型已在节点上停用。"],
    ["NODE_MODEL_APP_MISMATCH", "The selected node model is not compatible with this app.", "所选节点模型与此 App 不兼容。"],
    ["NODE_MODEL_SELECTION_MISMATCH", "The model selection does not match the node assignment.", "模型选择与节点分配不一致。"],
    ["NODE_MODEL_HASH_INVALID", "The stored node model does not match its configuration.", "节点上存储的模型与其配置不一致。"],
    ["NODE_MODEL_MIGRATION_REQUIRED", "The instance model configuration requires manual migration.", "实例模型配置需要手动迁移。"],
    ["AI_SESSION_MODEL_CATALOG_UNAVAILABLE", "The instance has not loaded its model configuration. Restart the instance to apply it.", "实例尚未加载模型配置，请重启实例使配置生效。"],
    ["AI_SESSION_MODEL_TARGET_UNAVAILABLE", "The selected model has not taken effect in this running instance. Try again in a moment, or restart the instance to apply the latest model configuration.", "所选模型尚未在当前实例中生效，请稍后重试，或重启实例以应用最新模型配置。"],
    ["AI_SESSION_MODEL_ENTITY_UNAVAILABLE", "The model previously selected for this session is no longer available. Select another model to continue.", "此会话之前使用的模型已不可用，请切换其他模型后继续。"],
    ["AI_SESSION_MODEL_NAME_UNAVAILABLE", "The model previously selected for this session is no longer available. Select another model to continue.", "此会话之前使用的模型已不可用，请切换其他模型后继续。"],
  ];

  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }
});

test("AI session launch failures keep their own code instead of a repository message", () => {
  const cases = [
    ["AI_SESSION_CONTROL_NOT_CONNECTED", "The instance's AI service is not connected. Try again in a moment, or restart the instance.", "实例的 AI 服务未连接，请稍后重试，或重启实例。"],
    ["AI_SESSION_CONTROL_FAILED", "The AI session action failed. Try again.", "AI 会话操作失败，请重试。"],
    ["AI_SESSION_CREATE_UNSUPPORTED", "This agent does not support starting an AI session directly.", "此 agent 不支持直接创建 AI 会话。"],
    ["AI_SESSION_CREATE_INVALID_RESPONSE", "The AI provider returned an invalid session identity. Try again.", "AI provider 返回了无效的会话标识，请重试。"],
    ["AI_SESSION_MATERIALIZATION_FAILED", "The AI session was created but its first message failed. Try again.", "AI 会话已创建，但首条消息发送失败，请重试。"],
    ["AI_SESSION_MODEL_SELECTION_INVALID", "The selected model is unavailable. Select another model to continue.", "所选模型不可用，请切换其他模型后继续。"],
    ["AI_SESSION_CREATE_REQUEST_CONFLICT", "This request ID was already used with different session settings. Start the session again to get a new request ID.", "此请求 ID 已用于不同的会话设置，请重新发起会话以获取新的请求 ID。"],
  ];

  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }
});

test("TH Mini App store failures use localized actionable messages", () => {
  const cases = [
    ["TH_MINI_APP_CATALOG_SOURCE_NOT_FOUND", "The catalog source was not found.", "未找到该目录来源。"],
    ["TH_MINI_APP_CATALOG_SOURCE_DUPLICATE", "That catalog source is already configured.", "该目录来源已配置。"],
    ["TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE", "The official catalog source cannot be changed or removed.", "官方目录来源不可修改或移除。"],
    ["TH_MINI_APP_CATALOG_SOURCE_INVALID", "The catalog source URL is invalid. Use an HTTPS URL without credentials or private addresses.", "目录来源地址无效。请使用不含凭据或私网地址的 HTTPS 地址。"],
    ["TH_MINI_APP_CATALOG_REFRESH_FAILED", "The catalog source could not be refreshed. Check the URL and try again.", "无法刷新该目录来源，请检查地址后重试。"],
    ["TH_MINI_APP_STORE_ENTRY_NOT_FOUND", "This TH Mini App is no longer available in the configured catalogs.", "配置的目录中已不存在该 TH 小程序。"],
    ["TH_MINI_APP_STORE_ENTRY_CONFLICT", "The catalogs disagree about this TH Mini App version, so it cannot be installed or updated.", "多个目录对同一版本的小程序信息不一致，当前无法安装或更新。"],
    ["TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE", "This instance does not support installing TH Mini Apps from the store. Update the node agent and controlled instance first.", "此实例不支持从商店安装 TH 小程序，请先更新节点代理和受控实例。"],
    ["TH_MINI_APP_STORE_DOWNLOAD_FAILED", "The node agent could not download the TH Mini App package.", "节点代理无法下载该 TH 小程序包。"],
    ["TH_MINI_APP_STORE_DOWNLOAD_DIGEST_MISMATCH", "The downloaded package does not match the catalog digest. Installation was stopped.", "下载的小程序包摘要与目录声明不一致，已停止安装。"],
    ["TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH", "The downloaded package size does not match the catalog. Installation was stopped.", "下载的小程序包大小与目录声明不一致，已停止安装。"],
    ["TH_MINI_APP_STORE_MANIFEST_MISMATCH", "The package manifest does not match the catalog entry. Installation was stopped.", "小程序包的 manifest 与目录条目不一致，已停止安装。"],
    ["TH_MINI_APP_STORE_DOWNGRADE", "This version is older than the installed version, and downgrades are not allowed.", "该版本低于已安装版本，不允许降级安装。"],
    ["TH_MINI_APP_STORE_VERSION_CONFLICT", "The installed TH Mini App has a different version than expected. Refresh and try again.", "已安装的小程序版本与预期不一致，请刷新后重试。"],
    ["TH_MINI_APP_STORE_LOCAL_MODIFICATIONS", "This TH Mini App has local modifications. Confirm that you want to overwrite them before updating.", "该 TH 小程序存在本地修改，请先确认覆盖这些修改再更新。"],
    ["TH_MINI_APP_STORE_OPERATION_CONFLICT", "Another store operation is already running for this TH Mini App. Wait for it to finish and try again.", "该 TH 小程序已有商店操作正在进行，请等待完成后重试。"],
  ];

  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }
});

test("validation errors preserve the server field path and reason", () => {
  const message = "name: Invalid input: expected string, received number";
  const error = new ApiError(message, "VALIDATION_ERROR", 400);
  assert.equal(translateApiError(error, english), message);
  assert.equal(translateApiError(error, chinese), message);
});

test("known structured errors interpolate allowlisted detail parameters", () => {
  const error = {
    code: "CONTROLLED_INSTANCE_NOT_FOUND",
    message: "original diagnostic",
    details: { id: "instance-42", ignored: "not displayed" },
  };
  assert.equal(translateApiError(error, english), "Controlled instance instance-42 was not found.");
  assert.equal(translateApiError(error, chinese), "未找到受控实例 instance-42。");
});

test("unknown codes preserve their non-empty server message verbatim", () => {
  const message = "Remote provider returned opaque diagnostic #42.";
  assert.equal(translateApiError({ code: "FUTURE_ERROR", message }, english), message);
  assert.equal(translateApiError({ code: "FUTURE_ERROR", message }, chinese), message);
});

test("runtime filesystem failures use localized messages", () => {
  const cases = [
    ["RUNTIME_FILES_REQUEST_INVALID", "The file manager request is invalid.", "文件管理器请求无效。"],
    ["RUNTIME_FILES_PATH_INVALID", "The path does not identify a directory or regular file.", "该路径不是有效的目录或普通文件。"],
    ["RUNTIME_FILES_UNSUPPORTED", "This file type cannot be opened in the editor.", "编辑器不支持打开此类型的文件。"],
    ["RUNTIME_FILES_PARENT_MISSING", "The destination folder no longer exists.", "目标目录已不存在。"],
    ["RUNTIME_FILES_FILE_EXISTS", "A file already exists at the destination.", "目标位置已存在同名文件。"],
    ["RUNTIME_FILES_FILE_STALE", "The file changed before the operation completed. Refresh and try again.", "文件在操作完成前发生了变化，请刷新后重试。"],
    ["RUNTIME_FILES_STATE_STALE", "The folder changed before the operation completed. Refresh and try again.", "目录在操作完成前发生了变化，请刷新后重试。"],
    ["RUNTIME_FILES_FILE_TOO_LARGE", "The file exceeds the editor size limit.", "文件超过编辑器大小限制。"],
    ["RUNTIME_FILES_FILE_BINARY", "Binary files cannot be opened in the text editor.", "二进制文件无法在文本编辑器中打开。"],
    ["RUNTIME_FILES_BASE_INACCESSIBLE", "The instance working directory is inaccessible.", "实例工作目录不可访问。"],
    ["RUNTIME_FILES_PATH_INACCESSIBLE", "The instance user cannot access this path.", "当前实例用户无法访问此路径。"],
    ["RUNTIME_FILES_FILE_NOT_FOUND", "The requested file or folder was not found.", "未找到指定的文件或目录。"],
    ["RUNTIME_FILES_OPERATION_FAILED", "The instance filesystem operation failed.", "实例文件系统操作失败。"],
  ];
  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }
});

test("runtime path failures use localized messages", () => {
  const cases = [
    ["RUNTIME_PATH_REQUIRED", "A runtime path is required.", "需要提供运行时路径。"],
    ["RUNTIME_PATH_TOO_LONG", "The runtime path is too long.", "运行时路径过长。"],
    ["RUNTIME_PATH_INVALID", "The runtime path contains an invalid character.", "运行时路径包含无效字符。"],
    ["RUNTIME_PATH_NOT_FOUND", "Runtime path does not exist.", "运行时路径不存在。"],
    ["RUNTIME_PATH_INACCESSIBLE", "Runtime path is not accessible.", "运行时路径不可访问。"],
    ["RUNTIME_PATH_SCOPE_DENIED", "Runtime path is outside the permitted instance file access scope.", "运行时路径超出实例允许访问的文件范围。"],
  ];
  for (const [code, englishMessage, chineseMessage] of cases) {
    const error = { code, message: `raw server diagnostic for ${code}` };
    assert.equal(translateApiError(error, english), englishMessage);
    assert.equal(translateApiError(error, chinese), chineseMessage);
  }
});

test("unknown 5xx errors never render the server diagnostic", () => {
  const error = {
    code: "FUTURE_INTERNAL_ERROR",
    message: "insert into cp_cloud_device_pins values ($1) failed for tok_secret",
    status: 500,
  };
  assert.equal(translateApiError(error, english), "The Control Plane could not complete the request.");
  assert.equal(translateApiError(error, chinese), "控制面板无法完成此请求。");
});

test("unknown 5xx errors show only the safe request reference", () => {
  const error = new ApiError(
    "raw PostgreSQL query and bind values",
    "FUTURE_INTERNAL_ERROR",
    503,
    { query: "select secret" },
    undefined,
    "req_safe_123",
  );
  assert.equal(
    translateApiError(error, english),
    "The Control Plane could not complete the request. Reference: req_safe_123.",
  );
  assert.equal(
    translateApiError(error, chinese),
    "控制面板无法完成此请求。错误参考号：req_safe_123。",
  );
});

test("a message without a code is preserved verbatim", () => {
  const message = "原始服务端诊断";
  assert.equal(translateApiError({ message }, english), message);
  assert.equal(translateApiError(new Error(message), chinese), message);
  assert.equal(translateApiError(new ApiError(message), english), message);
});

test("errors without display information use localized unknown fallback", () => {
  assert.equal(translateApiError({}, english), "Something went wrong.");
  assert.equal(translateApiError(null, chinese), "发生了未知错误。");
  assert.equal(translateApiError({ code: "FUTURE_ERROR", message: "   " }, english), "Something went wrong.");
});

test("an explicit contextual fallback is used only when the error has no message", () => {
  assert.equal(translateApiError(undefined, english, "Could not save settings."), "Could not save settings.");
  assert.equal(
    translateApiError({ code: "FUTURE_ERROR", message: "raw diagnostic" }, english, "Could not save settings."),
    "raw diagnostic",
  );
});
