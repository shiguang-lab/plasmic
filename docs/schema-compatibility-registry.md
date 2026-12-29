# Schema 兼容性临时代码登记表

本文件专门登记为平滑过渡而保留的**临时跨版本兼容逻辑**。所有条目都必须写明：
- 登记日期与计划回收日期（默认不超过 **2 个月**）
- 涉及的文件与符号
- 可回收的前置条件（例如线上旧客户端版本已淘汰）
- 回收时的具体清理动作与验收测试

> **原则**：只保留“永久通用机制”（`BREAKING_SCHEMA_VERSION` + `Bundler` 未知字段透传 + `x-plasmic-schema-protocol` 协商）。针对具体历史版本的点对点兼容 shim 到期后必须清理回收，避免长期堆积。

---

## 登记中的临时兼容项

### 1. `261` 旧客户端投影 / 保存保留 shim（为 `262-add-export-settings` 零中断上线保留）

- **状态**：启用中（待回收）
- **登记日期**：2026-12-29
- **计划回收日期**：**2027-02-28**（2 个月后复查清理）
- **背景**：线上已发布的桌面端 `<= 1.0.8`（bundle `261-add-arena-frame-source-frame`，`modelSchemaHash = -1060402839`）不包含 `x-plasmic-schema-protocol: 2`，且本地写死了严格 `modelSchemaHash ===` 检查。若不保留此 shim，服务端升级到 `262` 后旧版 App 打开项目会弹「Plasmic 有可用更新」并变为只读。
- **涉及代码**：
  1. `platform/wab/src/wab/shared/model/bundle-schema.ts`
     - `LEGACY_261_BUNDLE_VERSION`
     - `LEGACY_261_SCHEMA_HASH`
     - `FIELDS_ADDED_AFTER_261`
     - `stripFieldsAddedAfter261FromRecord`
     - `projectBundleForLegacy261`
     - `preserveFieldsAddedAfter261`
     - `getBundleSchemaHash` 中的 `exportSettingsSchema` → `arenaFrameSourceFrameSchema` 分支
     - `supportsExportSettings`（确认全部客户端升级后可直接移除分支）
  2. `platform/wab/src/wab/shared/bundler.ts`
     - `arenaForBundleVersion` 中 `if (!supportsExportSettings(version))` 分支
  3. `platform/wab/src/wab/server/routes/projects.ts`
     - `readSaveBundle` 中 `modelSchemaHash === LEGACY_261_SCHEMA_HASH` 放行与 `isLegacy261Client` 返回
     - `saveProjectRev` 全量保存中的 `if (isLegacy261Client)` → `preserveFieldsAddedAfter261`
     - `getProjectRevData` / `getProjectRevision` / `getModelUpdates` 中 `!isProtocol2` 时对 `rev.data`、`data`、`depPkgs` 调用 `projectBundleForLegacy261`
     - `getLatestBundleVersion` 中 `!isProtocol2` 返回 `LEGACY_261_BUNDLE_VERSION`
  4. `platform/wab/src/wab/server/routes/project-startup.ts`
     - `!isProtocol2` 返回 `LEGACY_261_BUNDLE_VERSION`
  5. `platform/wab/src/wab/server/routes/projects-socket.ts`
     - `!isProtocol2` 分支下发 `LEGACY_261_SCHEMA_HASH` / `LEGACY_261_BUNDLE_VERSION`
  6. `platform/wab/src/wab/client/components/sidebar-tabs/export-helpers.ts` & `ExportSection.tsx`
     - `!isServerExportSettingsSupported` 的 `localStorage` 本地回退逻辑
- **回收前置条件**：
  1. 服务端已稳定部署包含 `262-add-export-settings` 及 `x-plasmic-schema-protocol: 2` 的版本。
  2. 活跃桌面端已升级到包含协议 2 的版本（`<= 1.0.8` 活跃占比降至可忽略或已强制升级）。
- **回收动作**：
  - 删除上述 `261` 投影、保存合并与 `localStorage` 回退代码；
  - 将 `readSaveBundle` / `initServerInfo` 收敛为只走 `breakingSchemaVersion` 校验（并拒绝旧版无协议头请求提示升级）；
  - 更新 `platform/wab/src/wab/shared/bundler.test.ts` 中针对 `261` 投影/合并的用例，保留 `unknownFields` 通用透传测试；
  - 在下方「已回收记录」中归档。

---

### 2. 既有历史条目（待一并评估回收）

- **状态**：历史遗留（待复查）
- **登记日期**：2026-12-29（补录）
- **计划回收日期**：**2027-02-28**
- **涉及代码**：
  1. `platform/wab/src/wab/shared/model/bundle-schema.ts`
     - `arenaFrameSizeModesSchema` / `arenaMetadataSchema` / `schema258`
     - `supportsArenaMetadata` / `supportsArenaFrameSizeModes`
  2. `platform/wab/src/wab/shared/bundler.ts`
     - `arenaForBundleVersion` 中 `Arena.metadata` 与 `ArenaFrame.widthMode`/`heightMode` 剥离分支
  3. `platform/wab/src/wab/client/copilot/index.ts` & `platform/wab/src/wab/client/components/sidebar-tabs/ProjectPanel/ArenaContextMenu.tsx`
     - `supportsArenaMetadata(...)` 调用点
- **回收前置条件**：确认线上已无 `<= 260` 客户端连接。

---

## 长期保留的通用机制（不要回收）

以下机制是以后**不再反复打点对点补丁**的基础设施，不属于临时 shim：

- `WIRE_PROTOCOL_HEADER` (`x-plasmic-schema-protocol`) 与 `CURRENT_WIRE_PROTOCOL`
- `BREAKING_SCHEMA_VERSION`（仅在删字段、改类型、重命名、新增 `__type` 类等破坏性变更时递增）
- `Bundler._unknownFieldsByAddr` 未知可选字段 round-trip（`unbundle` 捕获、`bundle` / `fastBundle` 透传）
- `checkBundleFields(..., { allowUnknownFields: true })`

---

## 已回收记录

（暂无）
