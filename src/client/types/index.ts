/* ============================================
   API Contract Types — 前后端唯一契约源
   ============================================

   本文件严格镜像 `backend/src/lib/dto.js` 中各 `toXxx()` 序列化函数的输出
   形状。`frontend/tests/contract.test.js` 会在 CI 中校验前后端是否漂移。

   规则：
   1. 所有实体主键都是**字符串**（后端用 nanoid 生成 TEXT 主键），不是数字。
   2. 字段名与后端 JSON 完全一致（snake_case），不做前端重命名。
   3. 词表（status / role / asset_type / scopes）必须与后端白名单完全一致。
   4. 不允许出现后端 DTO 中不存在的字段（那会让前端读到 undefined）。

   后端 DTO 字段数校验：toAsset 35 键 / toUser 10 / toApiKey 10 / toTag 6 /
   toCategory 7 / toWebhook 7 / toPage 5。
   ============================================ */

/* --------------------------------------------------------------------------
   资源类型与状态词表
   -------------------------------------------------------------------------- */

/** `detectAssetType()` 依据 MIME 推导：image | video | other。 */
export type AssetType = 'image' | 'video' | 'audio' | 'other'

/** `ASSET_STATUSES` 白名单。`deleted` 表示已软删除（进回收站）。 */
export type AssetStatus = 'ready' | 'processing' | 'failed' | 'deleted'

/** 用户角色白名单。 */
export type UserRole = 'admin' | 'editor' | 'viewer' | 'superadmin'

/** 用户状态：后端由 `is_active` 派生，只有 active / disabled 两态。 */
export type UserStatus = 'active' | 'disabled'

/** API Key 权限白名单（`KNOWN_SCOPES`）。`*` 表示全权限。 */
export type ApiKeyScope = 'read' | 'upload' | 'delete' | 'write' | '*'

/**
 * Webhook 事件词表（`WEBHOOK_EVENTS`，后端 `backend/src/lib/webhook.js`）。
 *
 * 订阅列表为空表示「订阅全部事件」——这是后端的语义，前端不再自己发明。
 */
export type WebhookEvent =
  | 'asset.created'
  | 'asset.updated'
  | 'asset.deleted'
  | 'asset.restored'
  | 'asset.metadata_updated'
  | 'tenant.created'
  | 'tenant.updated'

/* --------------------------------------------------------------------------
   Asset — 镜像 toAsset()
   -------------------------------------------------------------------------- */

export interface Asset {
  id: string
  /** 资产归属的租户 id；平台管理员跨租户查看时用它标明来源。 */
  tenant_id: string | null
  title: string
  description: string | null
  /** 落盘文件名（`<id>.<ext>`）。 */
  filename: string
  /** 用户上传时的原始文件名。 */
  original_name: string
  mime_type: string
  file_size: number
  file_hash: string
  asset_type: AssetType
  category_id: string | null
  width: number | null
  height: number | null
  duration: number | null
  /** 相对 STORAGE_DIR 的存储路径，如 `originals/abc.png`。 */
  storage_path: string
  thumbnail_path: string | null
  /** 浏览器可访问的缩略图地址 `/storage/...`，无缩略图时为 null。 */
  thumbnail_url: string | null
  /** 预览地址：优先缩略图，缺省回落到原图。 */
  preview_url: string | null
  /** 原图地址 `/storage/...`。 */
  original_url: string | null
  status: AssetStatus
  /** 软删除时间；非回收站资产为 null。 */
  deleted_at: string | null
  /** 上传者用户 id。 */
  uploaded_by: string | null
  /** 内容归属的个人 id —— 接入的内容进个人库，租户管理员可审核进公司库。 */
  owner_user_id: number | null
  /** personal = 个人库；company = 已进入公司资产库。 */
  library_kind: 'personal' | 'company'
  /** 内容过期时间；null 表示由所属个人/租户策略决定。 */
  expires_at: string | null
  /** 写入时使用的存储后端；切换后端不会改变已有文件的读取位置。 */
  storage_backend: 'local' | 's3' | 'azure' | 'baidu'
  source: string
  source_tool: string | null
  prompt: string | null
  seed: number | null
  model_name: string | null
  job_id: string | null
  /** 推送这条资产的 ComfyUI 节点。`null` 表示没有标注：老节点包不发这个字段。 */
  node_key: string | null
  /** 原始元数据的 JSON 字符串（未解析）。 */
  metadata_json: string | null
  /** 是否带有 ComfyUI 工作流。工作流本身是一份文档，按需下载，不随列表返回。 */
  has_workflow: boolean
  /** 资产绑定的标签名数组。 */
  tag_names: string[]
  created_at: string
  updated_at: string
}

/** `PUT /assets/:id` 可接受的字段白名单（与后端 `updateAsset` 对齐）。 */
export interface AssetUpdatePayload {
  title?: string
  description?: string | null
  category_id?: string | null
  /**
   * 标签名，逗号分隔。
   *
   * 线上的格式是**一个字符串**，不是数组——后端 `replaceTags` 把它
   * `split(',')` 拆开（`String(tagNames || '')`）。数组也能凑巧走通，
   * 因为 `String(['a','b'])` 正好是 `"a,b"`，但那只是碰巧：接口说明上
   * 写的是字符串，类型就照着写。
   */
  tag_names?: string
  status?: Exclude<AssetStatus, 'deleted'>
  /** 原始生成参数；后端按原文存进 `metadata_json`，不传则保持原值。 */
  metadata?: unknown
}

/** `GET /assets/:id/manifest` 的响应形状。 */
export interface AssetManifest {
  id: string
  title: string
  asset_type: AssetType
  source_tool: string | null
  job_id: string | null
  prompt: string | null
  seed: number | null
  model_name: string | null
  metadata: Record<string, unknown> | null
  original_path: string
  thumbnail_path: string | null
  public_url: string
  created_at: string
}

/** `GET /manifest` 的一条资产索引。 */
export interface AssetManifestEntry {
  id: string
  tenant_id: string | null
  title: string
  asset_type: AssetType
  file_size: number
  original_name: string
  mime_type: string
  width: number | null
  height: number | null
  duration: number | null
  source_tool: string | null
  prompt: string | null
  seed: number | null
  model_name: string | null
  job_id: string | null
  metadata: Record<string, unknown> | null
  status: string
  original_path: string
  thumbnail_path: string | null
  created_at: string
  updated_at: string
}

/** `GET /manifest` 的响应。 */
export interface AssetManifestPage {
  version: number
  updated_at: string
  count: number
  total: number
  page: number
  page_size: number
  assets: AssetManifestEntry[]
}

/** `POST /assets/:id/download` 的响应形状。 */
export interface AssetDownloadTicket {
  download_url: string
  filename: string
  size: number
  mime_type: string
}

/** `POST /assets/upload` 的响应形状。 */
export interface AssetUploadResult {
  items: Asset[]
  count: number
}

/** `GET /assets` 的查询参数（后端 query 词表）。 */
export interface AssetListParams {
  /** 前端叫 keyword，后端参数名是 `q`，见 `assetsApi.list`。 */
  keyword?: string
  asset_type?: AssetType
  category_id?: string
  tag_names?: string
  uploader_id?: string
  /** 来源工具（comfyui / manual / admin / mcp …），对应后端的 `source_tool`。 */
  source_tool?: string
  /** 只看某个人的个人库内容。 */
  owner_user_id?: number
  /** personal = 个人库，company = 公司资产库。 */
  library_kind?: 'personal' | 'company'
  /**
   * 按 ComfyUI 任务 id 精确查找。
   *
   * `q` 查的是标题、描述和原始文件名——**不含**任务 id。所以「按任务
   * 反查」必须用这个参数，把 id 塞进 `q` 是查不到的。
   */
  job_id?: string
  /**
   * 按推送它的 ComfyUI 节点筛选。
   *
   * `unattributed` 不是节点名，是一个问题：「哪些内容来自没有标注自己的
   * 节点」——老节点包不发 `node_key`，那些行就落在这里。
   */
  node_key?: string
  status?: AssetStatus
  include_deleted?: boolean
  order_by?: string
  page?: number
  page_size?: number
}

/* --------------------------------------------------------------------------
   User — 镜像 toUser()
   -------------------------------------------------------------------------- */

export interface User {
  /** MySQL 自增用户编号，从 1 开始。 */
  id: number
  username: string
  email: string | null
  display_name: string | null
  role: UserRole
  status: UserStatus
  /** 账号管理自己的租户。租户最后一个管理员不能被删除。 */
  is_tenant_admin: boolean
  /** 账号管理所有租户。它住在租户之上，不出现在任何租户的用户列表里。 */
  is_platform_admin: boolean
  /** @deprecated `is_tenant_admin` 的旧别名，一个版本后删除。 */
  is_superuser: boolean
  /** 用户所属租户；平台超管的租户为 `*`。 */
  tenant_id: string | null
  /** 个人空间配额（字节）；null 表示沿用租户默认。 */
  quota_bytes: number | null
  last_login_at: string | null
  created_at: string
}

/**
 * `GET /auth/profile` —— 调用者**自己**的资料：账号、个人内容和个人配额。
 *
 * 这不是管理员接口：租户管理员本身也是用户，也有个人库和个人配额。
 */
export interface UserProfile extends User {
  content: ProfileContent
  quota: ProfileQuota
  usage: ProfileUsage
}

/** 一个人的内容，按库的统计方式计数。 */
export interface ProfileContent {
  /** 名下资产总数（含回收站）。 */
  assets: number
  /** 回收站里的数量。 */
  trashed_assets: number
  /** 个人库中的数量。 */
  personal_assets: number
  /** 已进入公司库的数量。 */
  company_assets: number
  /** 占用字节（不含回收站）。 */
  storage_bytes: number
  /** 可用 API Key 数。 */
  api_keys: number
  /** MCP 令牌数。 */
  mcp_tokens: number
  /** 个人工作流数。 */
  workflows: number
}

/** 配额数字；`null` 表示不限。 */
export interface ProfileQuota {
  tenant_used_bytes: number
  tenant_quota_bytes: number | null
  user_used_bytes: number
  user_quota_bytes: number | null
}

/** 占用构成里按媒体类型的一行。 */
export interface ProfileUsageType {
  /** `assets.asset_type` 的原值，页面自己翻译成中文。 */
  key: string
  files: number
  bytes: number
}

/** 占用构成里按顶层目录的一行。 */
export interface ProfileUsageFolder {
  /** 顶层目录 id；未分类为 `null`。 */
  category_id: string | null
  name: string
  files: number
  bytes: number
  /** 折叠出来的「其余 N 个目录」这一行。 */
  is_other?: boolean
}

/** 空间被什么占着：按媒体类型，以及按顶层目录。 */
export interface ProfileUsage {
  by_type: ProfileUsageType[]
  by_folder: ProfileUsageFolder[]
}

/** `PUT /auth/profile` 的请求体：只带要改的字段，缺省的不动。 */
export interface ProfileUpdatePayload {
  display_name?: string | null
  email?: string | null
}

/** `POST /users` 的请求体。 */
export interface UserCreatePayload {
  username: string
  email?: string | null
  password: string
  display_name?: string | null
  role: UserRole
  /** 以字节计；留空沿用租户默认。 */
  quota_bytes?: number | null
}

/** `PUT /users/:id` 的请求体。 */
export interface UserUpdatePayload {
  email?: string | null
  display_name?: string | null
  role?: UserRole
  status?: UserStatus
  password?: string
  quota_bytes?: number | null
}

/** `GET /users` 的查询参数。 */
export interface UserListParams {
  keyword?: string
  role?: UserRole
  status?: UserStatus
  page?: number
  page_size?: number
}

/* --------------------------------------------------------------------------
   Tenant — 镜像 toTenant()
   -------------------------------------------------------------------------- */

/**
 * 一个租户。
 *
 * 平台管理员用它决定「当前在哪个租户里行事」：选中之后，请求带上
 * `X-Tenant: <id>`，后端把这次请求的读写都收窄到这个租户。
 */
export interface Tenant {
  id: string
  name: string
  slug: string
  status: string
  /** 租户总空间配额（字节）；null 表示不限。 */
  quota_bytes: number | null
  /** 租户内每个成员的默认空间（字节）。 */
  default_user_quota_bytes: number | null
  created_at: string
  /** 租户里有多少资产 —— 停用或删除之前，平台管理员先看这个。 */
  asset_count: number
  /** 租户里有多少账号。 */
  user_count: number
  /** 租户占用的存储字节数（不含回收站）。 */
  storage_bytes: number
  /** 分类数量。 */
  category_count: number
  /** 标签数量。 */
  tag_count: number
  /** 该租户的管理员（最多 3 个），用于直接联系负责人。 */
  admins: TenantAdminSummary[]
  /** 每种存储后端是否可用，以及当前写入用的是哪一个。 */
  storage_backends: TenantStorageBackend[]
}

/** 租户列表里的一颗存储状态点。 */
export interface TenantStorageBackend {
  backend: 'local' | 's3' | 'azure' | 'baidu'
  label: string
  /** 凭据齐全、可以写入。 */
  enabled: boolean
  /** 新上传**实际**写入这个后端；凭据不全时会回退到平台存储。 */
  active: boolean
  /** 设置页里选中的是这一个（可能还没配完）。 */
  requested: boolean
}

/** 租户列表里的管理员摘要。 */
export interface TenantAdminSummary {
  username: string
  email: string | null
  is_active: boolean
}

/** `GET /tenants` 的响应。 */
export interface TenantListResponse {
  items: Tenant[]
}

/**
 * 新建租户时一并创建的管理员。
 *
 * `password` 只在服务端随机生成时、且只在创建响应里出现一次；之后任何读取
 * 接口都不会再返回它。
 */
export interface CreatedTenantAdmin {
  username: string
  email: string | null
  password: string | null
  generated: boolean
  notification: 'sent' | 'failed' | 'skipped'
}

/** 新建 / 修改租户时提交的东西。 */
export interface TenantInput {
  name: string
  slug?: string
  id?: string
  status?: 'active' | 'suspended'
  quota_bytes?: number | null
  default_user_quota_bytes?: number | null
  /** 一并创建的租户管理员；留空则不创建。 */
  admin_username?: string
  admin_email?: string
  admin_password?: string
  admin_display_name?: string
  /** 邮件里登录地址的前缀。 */
  login_url?: string
}

/**
 * 登录页能看到的租户。
 *
 * 这是**公开**目录：还没有会话的人也要能选一个租户登录，所以它只有 id、
 * 名称和状态——租户里的资产、账号、计数，在登录之前不关别人的事。
 */
export interface TenantDirectoryEntry {
  id: string
  name: string
  status: string
}

/** `GET /auth/tenants` 的响应。 */
export interface TenantDirectoryResponse {
  items: TenantDirectoryEntry[]
}

/* --------------------------------------------------------------------------
   Platform — 平台层：在所有租户之上的那一层
   -------------------------------------------------------------------------- */

/** 平台的总账：跨租户算出来的一次。 */
export interface PlatformStats {
  /** 租户总数。 */
  tenants: number
  /** 其中还开着的租户数。 */
  active_tenants: number
  /** 全平台的账号数。 */
  accounts: number
  /** 能进平台门的账号数。 */
  platform_administrators: number
  /** 全平台的资产数（不含回收站）。 */
  assets: number
  /** 回收站里的资产数。 */
  trashed_assets: number
  /** 全平台占用的存储字节数。 */
  storage_bytes: number
  categories: number
  tags: number
  /** 最近 24 小时的请求数。 */
  requests_24h: number
  /** 最近 24 小时进来的字节数。 */
  bytes_in_24h: number
  /** 最近 24 小时出去的字节数。 */
  bytes_out_24h: number
  /** 最近 24 小时里出错（4xx / 5xx）的请求数。 */
  errors_24h: number
  /** 最近 24 小时经接入通道（ingest / delivery）进来的请求数。 */
  imports_24h: number
  /** 最近 24 小时经接入通道进来的字节数。 */
  import_bytes_24h: number
  /** 最近 24 小时新入库的资产数。 */
  uploads_24h: number
  /** 最近 24 小时有过活动的账号数。 */
  active_accounts_24h: number
  /** 启用中的 API Key 数。 */
  api_keys_active: number
  /** MCP 令牌总数。 */
  mcp_tokens: number
  /** 待审批的 MCP 令牌数。 */
  mcp_tokens_pending: number
  /** 已启用且已批准的 MCP 令牌数。 */
  mcp_tokens_active: number
  /** 启用中的 Webhook 数。 */
  webhooks_active: number
  /** 注册过的 ComfyUI 节点数。 */
  comfy_nodes: number
  /** 15 分钟内有心跳的节点数。 */
  comfy_nodes_online: number
  /** 个人工作流 JSON 数量。 */
  workflows: number
  /** 个人工作流 JSON 占用字节数。 */
  workflow_bytes: number
  /** 各存储后端的租户数量。 */
  storage_backends: {
    local: number
    s3: number
    azure: number
    baidu: number
  }
  /** 占用空间最多的租户（最多 5 个）。 */
  top_tenants: Array<{
    id: string
    name: string
    storage_backend: 'local' | 's3' | 'azure' | 'baidu'
    assets: number
    storage_bytes: number
  }>
  /**
   * 每个租户的规模：多少人、其中多少个启用，多少把 API Key、其中多少把可用。
   * 平台管理员用它回答「这个租户是谁、里头有多少人」。
   */
  tenant_scale: PlatformTenantScale[]
}

/** 总览里的一行租户规模。 */
export interface PlatformTenantScale {
  id: string
  name: string
  slug: string
  status: string
  /** 该租户的账号总数。 */
  users: number
  /** 其中启用的账号数。 */
  users_active: number
  /** 该租户签发过的 API Key 总数（含已撤销）。 */
  api_keys: number
  /** 其中仍然可用的 API Key 数。 */
  api_keys_active: number
}

/** 平台层看到的账号——跨租户。 */
export interface PlatformAccount {
  id: string
  username: string
  email: string | null
  display_name: string | null
  role: UserRole
  status: UserStatus
  /** 账号所属的租户；平台超管是 `*`。 */
  tenant_id: string
  /** 租户的名字；平台超管是 `null`。改动账号时后端才会带上。 */
  tenant_name?: string | null
  /** 个人空间配额（字节）；null 表示沿用租户默认。 */
  quota_bytes?: number | null
  /** 账号过期时间；null 表示不过期。 */
  expires_at?: string | null
  last_login_at: string | null
  created_at: string
}

/** `GET /platform/accounts` 的响应。 */
export interface PlatformAccountListResponse {
  items: PlatformAccount[]
  total: number
}

/** 平台层做过的一件事。 */
export interface PlatformAuditEntry {
  id: string
  tenant_id: string
  user_id: string | null
  /** 做事的人的用户名。 */
  username: string | null
  action: string
  resource_type: string
  resource_id: string | null
  /** JSON 文本，形状随 action 而定。 */
  details: string | null
  ip_address: string | null
  created_at: string
}

/** `GET /platform/audit` 的响应。 */
export interface PlatformAuditListResponse {
  items: PlatformAuditEntry[]
  /** 一共有多少条记录。 */
  total: number
}

/** 租户里有人改过的一件事。 */
export interface AuditEntry {
  id: string
  /** 这件事属于哪个租户；平台层自己的动作记在 `*`。 */
  tenant_id: string
  user_id: string | null
  /** 做事的人的用户名。 */
  username: string | null
  /** 动作名，比如 `asset.created`。 */
  action: string
  resource_type: string
  resource_id: string | null
  /** JSON 文本，形状随 action 而定。 */
  details: string | null
  ip_address: string | null
  created_at: string
}

/** `GET /audit` 的响应。 */
export interface AuditListResponse {
  items: AuditEntry[]
  /** 一共有多少条记录。 */
  total: number
}

/** 一次 API 调用——流量日志里的一行。 */
export interface PlatformRequest {
  id: string
  /** 这次调用说的是哪个租户；没有租户的调用记在 `*`。 */
  tenant_id: string
  user_id: string | null
  /** 调用人的用户名；没有凭证的调用是 `null`。 */
  username: string | null
  method: string
  /** 实际请求的路径。 */
  path: string
  /** 命中的路由样式，比如 `/assets/:id`。 */
  route: string
  status: number
  duration_ms: number
  bytes_in: number
  bytes_out: number
  ip_address: string | null
  created_at: string
}

/** `GET /platform/requests` 的响应。 */
export interface PlatformRequestListResponse {
  items: PlatformRequest[]
  total: number
}

/** 一个时间窗里的流量总数。 */
export interface PlatformTrafficSummary {
  /** 这个窗口有多长（小时）。 */
  window_hours: number
  requests: number
  bytes_in: number
  bytes_out: number
  errors: number
  server_errors: number
  /** 出错的请求占比，0–1。 */
  error_rate: number
  avg_duration_ms: number
}

/** 流量曲线上的一个桶（一个小时）。 */
export interface PlatformTrafficBucket {
  /** 桶的起点，形如 `2026-11-16 04:00:00`。 */
  bucket: string
  requests: number
  bytes_in: number
  bytes_out: number
  errors: number
}

/** 流量最重的几个路由。 */
export interface PlatformTrafficRoute {
  route: string
  requests: number
  bytes_out: number
  avg_duration_ms: number
}

/** `GET /platform/traffic` 的响应。 */
export interface PlatformTrafficReport {
  summary: PlatformTrafficSummary
  buckets: PlatformTrafficBucket[]
  routes: PlatformTrafficRoute[]
}

/**
 * 实例自己的设置。
 *
 * `access_domain` 是这个实例对外的地址 —— 服务端生成的绝对链接、界面上的
 * 「API 基础地址」都从它来。`cors_origins` 是允许跨域调用这个实例的来源；
 * 访问域名本身永远在允许之列，因为界面就是从那里来的。
 */
export interface PlatformSettings {
  /** 对外地址，例如 `https://dam.example.com`。留空表示按请求推导。 */
  access_domain: string
  /** 允许跨域调用的来源。 */
  cors_origins: string[]
  /** 平台名称，用于界面与通知邮件标题。 */
  platform_name: string
  smtp_host: string
  smtp_port: number
  smtp_secure: boolean
  smtp_user: string
  /** 只读标志：密码是否配置过；明文永不回传给浏览器。 */
  smtp_password_set: boolean
  smtp_from: string
  /** 接收租户注册审批通知的平台管理员邮箱。 */
  admin_emails: string[]
  /** 最后一次修改时间。 */
  updated_at: string | null
}

/** SMTP 试发结果。`ok` 只表示服务器已接收，不等于已进入收件箱。 */
export interface SmtpTestResult {
  ok: boolean
  reason?: string
  accepted?: string[]
  rejected?: string[]
  messageId?: string
}

/** 平台设置的写入载荷；不传的字段保持原值。 */
export interface PlatformSettingsUpdate {
  access_domain?: string
  cors_origins?: string[]
  platform_name?: string
  smtp_host?: string
  smtp_port?: number
  smtp_secure?: boolean
  smtp_user?: string
  /** 留空串表示清除已保存的密码；不传表示保持原值。 */
  smtp_password?: string
  smtp_from?: string
  admin_emails?: string[]
}

/**
 * 每个登录账号都能读到的那部分实例设置。
 *
 * 只有对外地址：跨域白名单是平台管理员的事，而且它说的是「谁可以调用这个
 * 实例」，不是「这个实例在哪里」。
 */
export interface InstanceSettings {
  access_domain: string
}

/** 租户注册申请的审批状态。 */
export type TenantRegistrationStatus = 'pending' | 'approved' | 'rejected'

/**
 * 一条租户注册申请。
 *
 * 未登录的人提交申请，平台管理员批准之后才会真正建出租户。审批前 `tenant_id`
 * 为空，审批后指向建出的租户；被拒绝时 `reject_reason` 记下原因。
 */
export interface TenantRegistration {
  id: string
  name: string
  slug: string
  /** 申请人的账号名。 */
  admin_username: string
  /** 申请人的邮箱，用于接收审批结果。 */
  admin_email: string
  status: TenantRegistrationStatus
  /** 拒绝原因；未被拒绝时为 null。 */
  reject_reason: string | null
  /** 批准后建出的租户 id；未批准时为 null。 */
  tenant_id: string | null
  created_at: string
  /** 审批时间；尚未审批时为 null。 */
  reviewed_at: string | null
}

/** `GET /platform/tenant-registrations` 的响应。 */
export interface TenantRegistrationListResponse {
  items: TenantRegistration[]
}

/* --------------------------------------------------------------------------
   MCP — 每个账户的 AI 接入凭证
   -------------------------------------------------------------------------- */

/** MCP 令牌能做的事。角色决定上限，令牌只能更少。 */
export type McpScope = 'read' | 'write' | 'delete' | 'manage' | 'platform'

/**
 * 一个 MCP 令牌。
 *
 * 令牌属于一个账户，代表那个账户说话：它的租户和角色就是账户的租户和
 * 角色。清单里只有前缀 —— 明文只在签发的那一次出现。
 */
export type McpTokenStatus = 'pending' | 'approved' | 'rejected'

export interface McpToken {
  id: string
  name: string
  token_prefix: string
  token_masked: string
  scopes: McpScope[]
  is_active: boolean
  /** 审批状态：申请、已批准、已拒绝。pending 的令牌不能使用。 */
  status: McpTokenStatus
  approved_by: number | null
  approved_at: string | null
  reject_reason: string | null
  /** 审批列表里带着申请人信息。 */
  user_name: string | null
  user_role: UserRole | null
  last_used_at: string | null
  created_at: string
  /** 令牌绑定的自增用户编号；可据此反查账号。 */
  user_id: number | null
  tenant_id: string | null
}

/** 提交申请的回答：此时还没有明文令牌。 */
export interface McpTokenCreated extends McpToken {
  warning: string
}

/** 批准之后由本人领取一次明文令牌的回答。 */
export interface McpTokenRevealed {
  token: string
}

/** `GET /mcp/tokens` 与审批列表的响应。 */
export interface McpTokenListResponse {
  items: McpToken[]
}

/** `POST /mcp/tokens/resolve` 的响应：Token 反向绑定的账号。 */
export interface McpTokenBinding {
  token_id: string
  user_id: number
  username: string
  role: UserRole
  tenant_id: string
  scopes: McpScope[]
  status: McpTokenStatus
}

/**
 * 一个 MCP 工具。
 *
 * 工具名是模型看到的那一个；`title` 是界面上的名字；`scope` 是它需要哪个
 * 权限；`description` 是写给模型看的——它说这个工具做什么。
 */
export interface McpTool {
  name: string
  title: string
  scope: McpScope
  description: string
}

/**
 * `GET /mcp/tools` 的响应。
 *
 * `scopes` 是这个账号能拿的权限上限——令牌可以要得更少，绝不能更多。
 */
export interface McpToolCatalogue {
  tools: McpTool[]
  scopes: McpScope[]
  role: string
}

/* --------------------------------------------------------------------------
   Auth — 镜像 issueTokenPair()
   -------------------------------------------------------------------------- */

export interface TokenPair {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
}

/** `POST /auth/login` 的响应 = TokenPair + 当前用户。 */
export interface LoginResponse extends TokenPair {
  user: User
}

/**
 * `POST /auth/tenant-register` 的请求体 —— 公开的租户申请，没有会话。
 *
 * 这不是开户：提交后只登记一份待审申请，由平台管理员审核。
 */
export interface TenantRegisterPayload {
  name: string
  slug: string
  admin_username: string
  admin_email: string
  password: string
}

/** `POST /auth/tenant-register` 的响应 —— 只登记申请，不签发令牌。 */
export interface TenantRegisterResponse {
  ok: boolean
  status: 'pending'
  id: string
  /** 查询进度的私密凭证，只返回这一次；服务端只存摘要。 */
  status_token: string
  message: string
  /** 邮件通知是否送出；邮件故障不影响申请的登记。 */
  notification: 'sent' | 'failed'
}

/** `POST /auth/tenant-registration/status` 的进度结果。 */
export interface TenantRegistrationStatusView {
  id: string
  name: string
  slug: string
  status: 'pending' | 'approved' | 'rejected'
  reject_reason: string | null
  tenant_id: string | null
  created_at: string
  reviewed_at: string | null
}

/** 租户存储后端；四选一，密钥只写，读取只回是否配置过。 */
export interface StorageSettings {
  storage_backend: 'local' | 's3' | 'azure' | 'baidu'
  /** 新上传**实际**写入的后端；选了云端但凭据没填全时是 `local`。 */
  effective_backend: 'local' | 's3' | 'azure' | 'baidu'
  /** 选中的后端凭据是否齐全。 */
  backend_configured: boolean
  s3_endpoint: string
  s3_bucket: string
  s3_region: string
  s3_prefix: string
  s3_access_key_set: boolean
  s3_secret_key_set: boolean
  s3_path_style: boolean
  azure_account: string
  azure_container: string
  azure_suffix: string
  azure_prefix: string
  azure_key_set: boolean
  baidu_app_name: string
  baidu_app_key: string
  baidu_prefix: string
  baidu_app_secret_set: boolean
  baidu_refresh_token_set: boolean
}

/** `toWorkflow()` —— ComfyUI 节点提交的个人工作流 JSON 记录。 */
export interface Workflow {
  id: string
  tenant_id: string | null
  /** 提交它的个人账号；租户管理员可查看本租户所有人的记录。 */
  user_id: number | null
  job_id: string
  name: string
  file_size: number
  /** 写入时使用的存储后端。 */
  storage_backend: 'local' | 's3' | 'azure' | 'baidu'
  /** 签名下载地址，浏览器可直接打开。 */
  file_url: string
  created_at: string
  /** 公开到租户的工作流广场后，本租户任何人都能读它、拉它。 */
  is_public: boolean
  /** 公开的时刻；没公开过为 `null`。 */
  published_at: string | null
  /** 这条工作流是用哪个模型跑的；广场的搜索按它和名称一起找。 */
  model_name: string | null
  /** 这一条是从哪条复制来的（从广场拉取时）；自己提交的是 `null`。 */
  source_workflow_id: string | null
}

/** 工作流广场的一页。 */
export interface WorkflowPage {
  items: Workflow[]
  total: number
  page: number
  page_size: number
  total_pages: number
}

/* --------------------------------------------------------------------------
   Tag — 镜像 toTag()
   -------------------------------------------------------------------------- */

export interface Tag {
  id: string
  name: string
  slug: string
  /** 所属租户；平台管理员跨租户查看时用它区分同名标签。 */
  tenant_id: string | null
  color: string | null
  description: string | null
  usage_count: number
  created_at: string
}

/** `PUT /tags/:id` 接受 name、color 与 description。 */
export interface TagUpdatePayload {
  name?: string
  color?: string | null
  description?: string | null
}

/* --------------------------------------------------------------------------
   Category — 镜像 toCategory()
   -------------------------------------------------------------------------- */

export interface Category {
  id: string
  name: string
  slug: string
  /** 所属租户；平台管理员跨租户查看时用它区分同名分类。 */
  tenant_id: string | null
  parent_id: string | null
  description: string | null
  sort_order: number
  created_at: string
  /** 前端在 `categoriesApi.tree()` 中派生的子节点，后端不返回该字段。 */
  children?: Category[]
}

/** `PUT /categories/:id` 可接受的字段。 */
export interface CategoryUpdatePayload {
  name?: string
  description?: string | null
  parent_id?: string | null
  sort_order?: number
}

/* --------------------------------------------------------------------------
   ApiKey — 镜像 toApiKey()
   -------------------------------------------------------------------------- */

export interface ApiKey {
  id: string
  name: string
  key_prefix: string
  /** 掩码后的密钥，仅供展示。 */
  key_masked: string
  /** 持有这个 Key 的个人账号 id；接入层归个人。 */
  user_id: number | null
  /**
   * 该账号的用户名。租户管理员能看到本租户所有人的 Key，需要知道每一把
   * 是谁的；普通成员只看得到自己的。
   */
  owner_username: string | null
  scopes: ApiKeyScope[]
  /** 这个 Key 是干什么用的——「渲染农场用的」「CI 流水线用的」。 */
  description: string | null
  is_active: boolean
  /**
   * `active` 可用，`pending` 等待审批，`rejected` 被拒绝。
   * 不是 `active` 的 Key 无法通过认证。
   */
  status?: 'active' | 'pending' | 'rejected'
  /** 申请被决定的时间。 */
  decided_at?: string | null
  /** 拒绝时管理员留下的说明，申请人能看到。 */
  decision_note?: string | null
  last_used_at: string | null
  expires_at: string | null
  created_at: string
}

/**
 * `POST /api-keys` 的响应 —— 明文密钥只在创建时返回一次。
 *
 * 注意字段名是 `key`，不是 `api_key`。
 */
export interface ApiKeyCreated {
  id: string
  name: string
  /** 明文 Key。只有 `status === 'active'` 时才有；待审批的申请没有。 */
  key?: string
  key_prefix: string
  user_id: number | null
  scopes: ApiKeyScope[]
  description: string | null
  expires_at: string | null
  /** `active` = 立刻可用；`pending` = 已提交，等租户管理员审批。 */
  status?: 'active' | 'pending' | 'rejected'
  warning: string
}

/** `PUT /api-keys/:id` 可接受的字段。 */
export interface ApiKeyUpdatePayload {
  name?: string
  scopes?: ApiKeyScope[]
  description?: string | null
  expires_at?: string | null
  is_active?: boolean
}

/* --------------------------------------------------------------------------
   Webhook — 镜像 toWebhook()
   -------------------------------------------------------------------------- */

export interface WebhookEndpoint {
  id: string
  name: string
  url: string
  /** 配置这个端点的个人账号 id。 */
  user_id: number | null
  is_active: boolean
  /** 订阅的事件列表；空数组表示订阅全部事件。 */
  events: WebhookEvent[]
  created_at: string
}

/** `POST /webhooks` 的响应 —— secret 只在创建时返回一次。 */
export interface WebhookCreated {
  id: string
  name: string
  url: string
  secret: string
  events: WebhookEvent[]
  warning: string
}

/** `PUT /webhooks/:id` 可接受的字段。 */
export interface WebhookUpdatePayload {
  name?: string
  url?: string
  events?: WebhookEvent[]
  is_active?: boolean
}

/* --------------------------------------------------------------------------
   分片上传 — 镜像 backend/src/routes/upload.js
   -------------------------------------------------------------------------- */

/** `POST /upload/init` 的响应。 */
export interface UploadSession {
  session_id: string
  chunk_size: number
  total_chunks: number
  received_chunks: number[]
  expires_at: string
}

/** `PUT /upload/chunk/:session_id` 的响应。 */
export interface UploadChunkResult {
  received_chunks: number[]
  received: number
  total_chunks: number
}

/** `POST /upload/init` 的请求体。 */
export interface UploadInitPayload {
  filename: string
  file_size: number
  mime_type?: string
  file_hash?: string
  chunk_size?: number
  title?: string
  description?: string
  category_id?: string
  tag_names?: string
}

/** `POST /upload/complete` 的请求体。 */
export interface UploadCompletePayload {
  session_id: string
  title?: string
  description?: string
  category_id?: string
  tag_names?: string
  /**
   * The remaining metadata the one-shot door writes.
   *
   * The session only stores the four fields above — they have to be known
   * before the bytes start moving. Everything else describes the *asset*,
   * so it travels with the request that closes the upload.
   */
  prompt?: string
  seed?: number | null
  model_name?: string
  job_id?: string
  source_tool?: string
  /** 原始元数据的 JSON 字符串。 */
  metadata_json?: string
}

/* --------------------------------------------------------------------------
   统计
   -------------------------------------------------------------------------- */

/** `GET /stats` 的响应。 */
export interface AssetStats {
  total: number
  images: number
  videos: number
  total_size: number
  recent: Asset[]
}

/** `GET /stats/dashboard` 的响应。 */
export interface DashboardData {
  summary: {
    total_assets: number
    image_count: number
    video_count: number
    total_size_bytes: number
    storage_used_gb: number
    today_uploads: number
    week_uploads: number
    month_uploads: number
    tag_count: number
    category_count: number
    user_count: number
  }
  upload_trend: { date: string; count: number }[]
  recent_assets: Asset[]
}

/* --------------------------------------------------------------------------
   ComfyUI 节点 — 镜像 toComfyNode()
   -------------------------------------------------------------------------- */

/**
 * 一台向本平台推送资产的 ComfyUI 安装。
 *
 * 节点自己登记、自己续期：平台不发放节点，它只是被节点认领的一行记录。
 */
export interface ComfyNode {
  id: string
  /** 节点自报的唯一标识，同一台 ComfyUI 永远是同一个。 */
  node_key: string
  name: string
  /** 节点包自身的版本号。 */
  version: string | null
  /** 节点所跑的 ComfyUI 版本号。 */
  comfyui_version: string | null
  /** 机器与操作系统。 */
  platform: string | null
  /** 在线与否：按最后一次开口的时间算，不是一列写死的状态。 */
  status: 'online' | 'offline'
  /** 最后一次开口的时间（也就是最近一次连接）。 */
  last_seen_at: string | null
  created_at: string
  updated_at: string
}

/**
 * 一台节点推过什么。
 *
 * 与 `ComfyNode` 分开：那是「机器还在不在」的事实，这是「它送来了什么」的
 * 统计。两者由不同的查询回答，页面也要分开显示。
 */
export interface ComfyNodePushSummary {
  /** 推送它的节点；`null` 表示这些内容来自没有标注自己的节点。 */
  node_key: string | null
  /** 推送条数（不含回收站里的）。 */
  pushed_count: number
  /** 推送内容的总字节数。 */
  pushed_bytes: number
  /** 最近一次推送的时间。 */
  last_pushed_at: string | null
}

/* --------------------------------------------------------------------------
   分页信封 — 镜像 toPage()
   -------------------------------------------------------------------------- */

export interface PageResponse<T> {
  items: T[]
  total: number
  page: number
  page_size: number
  total_pages: number
}
