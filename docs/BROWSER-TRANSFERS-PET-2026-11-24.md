# 内置浏览器传输验证与宠物拖动修复

日期：2026-11-24

## 已完成

- 宠物恢复应用窗口内拖动；5px 阈值区分点击与拖动，拖动松手不误开提醒。位置保存在开发配置的 localStorage，刷新保留；窗口缩小时重新限制位置。保留原提醒入口及面板。
- 内置 browser_execute_action 支持 upload：对项目内普通文件校验真实路径，拒绝越界及软链接逃逸；通过原生 CDP 选择文件并验证名称、大小。选中文件的回执不表示网站已接收，需要后续提交并确认网页响应。
- 支持 download：监听当前页面相关下载的开始、进度及完成/取消事件，用 frame、链接/重定向地址及 guid 关联；超时明确返回未确认。保留浏览器原保存提示和目录，不推断磁盘路径或内容哈希。
- 保留原 browser_execute_action 权限链。没有修改安装版或真实数据库。

## 主要实现

- src/main/runtime/browser-file-transfers.mjs：可读传输实现。
- scripts/patch-browser-transfers.mjs：对打包 MCP 做小范围生成适配并同步类型/能力说明，纳入 apply-dev-transforms。
- src/renderer/assets/dev-pet-drag.mjs 和 scripts/patch-pet-drag.mjs：在原宠物组件绑定拖动，纳入 apply-dev-transforms。

## 验证证据

真实隔离 Electron + 本地 HTTP/SSE 模型夹具，通过实际 call_mcp_tool 调用，未调用真实外部模型。

最终报告：.test-data/browser-transfer-7vsGtL/report.json

五项全部通过，errors=[]：

1. petMovesWithoutOpening
2. petPositionSurvivesReload
3. uploadReachesServerWithExactBytes
4. downloadLandsWithExactBytes
5. actualMcpTransferToolsVerified

上传和下载测试均核对 38 字节文件的精确内容；下载测试只在隔离实例用 will-download 指定测试保存目录，产品实现没有更改保存行为。

定向单元测试：test/browser-transfers.test.mjs + test/pet-drag.test.mjs，6/6 通过；包含越界/软链接、取消、超时、重定向和非目标事件、补丁幂等及窗口缩小。

npm run verify 通过：2064 文件、outputMatchesSource=true，构建 SHA256 d3c5af8fd8e5b980d9c14541a500b7c3acf99b290f9a067b18fbf12c6fa48269。

npm run check 已运行，单元测试、构建一致性、基础桌面、云移除、Codex 检查通过；停止在 smoke:local 的既有 1.5 秒 IPC 响应门槛。初次 maxIpcMs=2674；单独复测 maxIpcMs=1772，仍失败。不得报告全量回归通过。日志 .test-data/browser-pet-final-check.utf8.log 和 .test-data/browser-pet-local-retry.utf8.log。

随后独立运行 smoke:editor、smoke:approval、smoke:appearance-channels，均通过。

## 运行状态与边界

原开发预览 PID23696 仍保留；其日志曾记录内部 CDP21033 无监听，后续端口不可达，无法读取在内存中的会话状态。因此没有强制关闭或重启用户原窗口。新构建需要重新打开开发版加载。此次真实验证使用独立实例。

实际产品下载回执仅证明浏览器报告完成，不证明目标文件内容完整或网站业务正确；任意外部网站的登录、验证码、跨域文件控件及保存对话框未纳入本轮验证。上传限当前项目内文件；跨域 iframe 仍需原有受支持的目标连接方式。
