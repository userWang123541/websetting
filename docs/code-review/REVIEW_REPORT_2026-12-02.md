# 全量代码审查报告 · 2026-12-02

> 范围：`src/`（主进程 / preload / shared / renderer）、`server/`、`scripts/`、根配置，约 11,200 行源码。
> 方法：三路并行逐文件审查（主进程链路、渲染层链路、服务端与共享层）→ 逐条核实 → 增量修改 → 构建与自检验证。

## 一、总体结论

项目整体架构是清晰的：Electron 多窗口 + hash 路由 + IPC 代理本地鉴权服务。主要问题不是"写得烂"，而是**长期迭代积累的残留**：

1. 已废弃的实现没有删除（假退出协议、直通包装器、死 IPC 通道、旧版 UI 样式）。
2. IPC 边界缺少运行时校验，依赖 TS 类型约束渲染层输入。
3. 类型检查存在盲区：`tsc` 不解析 `.vue`，渲染层长期处于"无类型检查"状态。
4. 本地鉴权服务有几处边界 bug（心跳清资料、UTC 签到、密码可置空、query token）。

本次共修改 **24 个文件**：净删除约 337 行代码（新增 756 / 删除 1093，其中含用户既有 WIP 与一行模式改动）；源码总量 11,206 → 10,742 行。

## 二、已修复问题（🔴 / 🟡）

### 主进程 / IPC
| 问题 | 位置 | 处理 |
| --- | --- | --- |
| 心跳 `/api/user/timer` 返回字段不含 account/nick_name，每小时清空界面账号资料 | `src/main/auth.ts:46-60` | `applyUserData` 用 `state.*` 兜底 |
| `serverStarting` 在 spawn 前置位，spawn 同步抛错后永久为 true | `src/main/auth.ts` | try/catch 包裹 spawn，异常复位标志 |
| `windowOpen(kind)` / `panelNavigate(path)` 无运行时校验，非法值导致 NaN 坐标 | `src/main/ipc.ts` | 白名单 Set 校验，非法值直接返回 |
| `fetchTitle` 可请求任意内网地址（SSRF） | `src/main/ipc.ts` | URL 解析 + 环回/私网/链路本地/IPv6 映射地址拦截 |
| 鼠标钩子助手的 stdin "quit" 是假实现（消息循环永不退出，实际靠 kill） | `src/main/mousehook.ts` | 删除 C# `StdinLoop`、TS `helperSend`，改为直接 kill |
| `withHookSuspended()` 是纯直通包装（独立进程方案后已无意义），约 20 处调用 | `mousehook.ts`/`windows.ts`/`ipc.ts` | 全部解开，删除导出与 import |
| `toggleWindow()` 零引用 | `src/main/windows.ts` | 删除 |

### 渲染层
| 问题 | 位置 | 处理 |
| --- | --- | --- |
| `LineInfo` 上不存在的 `overlayTop/overlayBottom`，运行时恒 0（旧像素找行残留，因 tsc 不查 .vue 而一直存在） | `WebView.vue` | 调用改为传 `0, 0`，加注释 |
| `onDomReady` 的 3 个 setTimeout 未在卸载时清理，销毁后仍操作 webview | `WebView.vue` | 收集 timer id，`onUnmounted` 统一清理 |
| `flash()` 每次新建 timer 不清理，连点堆积 | `src/renderer/src/store.ts` | 先 clear 再建 |
| `compactWeb` 恒为 false 的无效条件（连带无用的 resize 监听） | `App.vue` | 删除，简化 `showTabs` |
| `checkIsVip()` / `oneLineModeActive` / 启动日志 / v12 版本日志 / `WindowChrome` 死接口 | 多文件 | 删除 |
| 构建残留 `src/renderer/.scratch/` | — | 删除整个目录 |

### 服务端 / 脚本
| 问题 | 位置 | 处理 |
| --- | --- | --- |
| 签到用 UTC 日期，中国时区晚间跨日错判 | `server/index.cjs` | 改本地日期拼接 |
| `check_token` 仍从 query 读 token，敏感信息入 URL | `server/index.cjs` | 只保留 header/body |
| 改密码不校验长度，可置空 | `server/index.cjs` | 非空且 trim 后 ≥ 6 |
| 兑换码发货未判空用户，抛 500 | `server/index.cjs` | 判空并返回明确错误 |
| selftest 重启子进程异常时遗留孤儿进程占用端口 | `server/selftest.cjs` | 统一登记 + `finally` 清理 |
| selftest 断言按 30 天月卡，实际 180 天半年卡 | `server/selftest.cjs` | 修正口径 |
| `need-build.ps1` 漏比对 server/*.cjs、配置与 package.json | `scripts/need-build.ps1` | 补齐输入 |
| `styles.css` 旧 UI 残留 428 行、14 个失效变量 | `src/renderer/src/styles.css` | 逐类 grep 验证零引用后删除（保留 `<Transition name="toolbar">` 动态类） |

## 三、梳理后的关键链路

1. **启动**：`main/index.ts` → 单实例锁 → IPC 注册 → 鉴权初始化（读盘 → 探活/起服务 → check_token）→ 鼠标助手 → 托盘 → 默认窗口。
2. **配置**：`settings.setSettings` → sanitize/迁移 → `subscribe` 广播 → 重设透明度/置顶 → `settingsChanged` → renderer `store.ts` 乐观更新（序号防回弹）。
3. **鉴权**：renderer `authApi()` → preload `IPC.api` → main `apiCall()`（白名单 + Bearer 注入 + 失败清态）→ 本地 HTTP 服务。
4. **窗口**：tray/shortcuts 直接调 `windows.ts`；renderer 通过 `windowOpen/panelNavigate/windowControl/resize*`；点击窗口外由独立 C# 钩子进程上报物理坐标 → DPI 换算 → 延迟 45ms 隐藏。
5. **阅读增强**：`WebView.vue` 注入脚本量行距 → DOM 优先、像素兜底 → `lineSnap` 整行吸附 / `oneLineFit` 请求主进程压缩窗口高度 / `autoScroll` 按行速滚动。

已删除 4 条**渲染层零调用**的死链路：`hideAll`/`showAll`/`toggleBoss` IPC、`openAccount` IPC、`show-home` 命令、`checkIsVip`。

## 四、未改项与遗留风险（需决策）

| 项 | 原因 |
| --- | --- |
| `main/index.ts` 约 450 行内嵌自检块 | `debug-selftest.bat` 仍在使用；建议后续抽成独立模块按需加载 |
| `fetchTitle` 仅校验初始 URL，`redirect:'follow'` 可被公网站点 302 到内网 | 逐跳校验会改变现有行为，建议单独评估 |
| DNS rebinding（域名解析到内网 IP） | 需请求层固定解析结果，成本高 |
| `HomeView.vue` 未挂 `<ResizeEdges />` | 涉及拖动/缩放热区，三路由行为不一致；需你确认是否有意为之 |
| `/api/admin/*` 管理员密钥明文打印 stdout | 本地工具场景，改动会影响取密钥流程；建议改为写入受保护文件 |
| Origin 白名单放行任意 `127.0.0.1:*` | 本地网页可调用鉴权接口；收紧需确认所有调用来源 |
| `vue-tsc` 未引入 | 需要新增 devDependency 与 CI 步骤，建议下个迭代落地 |
| `dev.cjs` / `start.cjs` 同构未合并 | 日常启动依赖，收益小于风险 |

## 五、验证结果

- `npm run typecheck`：✅ 通过（注意：不覆盖 `.vue`）
- `npx electron-vite build --outDir %TEMP%/websetting-review-verify`：✅ main/preload/renderer 全部构建成功；未触碰运行中的 `out/`
- `node server/selftest.cjs`：✅ 23 项鉴权自检全通过；额外探针确认 query token 被拒、空/短密码被拒、合法密码可改；无残留端口占用
- `git diff --check`：✅ 无空白错误

## 六、重要提示：工作区并发改动

审查期间工作区存在**你方并发编辑**（"纯文字模式 → 去背景"功能重构、`textOnlyMode`/背景色配置移除、一行模式尺寸联动等），集中在 `shared/index.ts`、`settings.ts`、`SettingView.vue`、`App.vue`、`WebView.vue`、`windows.ts`。这些改动**不是本次审查产生，也未被回退或覆盖**；本次所有修改均为增量叠加。合并/提交时请留意区分两类改动。

## 七、后续建议

1. 将 `CODE_REVIEW_STANDARD.md` 纳入仓库协作规范，下个 PR 起按 🔴/🟡/💭 执行。
2. 优先引入 `vue-tsc` 补上 `.vue` 类型检查盲区。
3. 抽离主进程内嵌自检块，降低入口文件体积与维护成本。
4. 为 IPC 白名单、SSRF 拦截、心跳字段兜底补上自动化回归测试。
