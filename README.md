# CR6606 LEDE / Tomato 风格管理界面

本工程用于 Xiaomi CR6606 的 LEDE 无 LuCI 固件基线，以及独立重写的 Tomato 风格管理界面第一阶段实验。不是 FreshTomato 官方固件，不包含其 ASP/httpd 页面源码。第一阶段仅含登录、系统总览、主机名设置；完整替代 LuCI 尚未完成。

- [管理界面实验说明及验收边界](MANAGER.zh-CN.md)
- [基线工程说明与上游许可记录](README.zh-CN.md)
- [GitHub Actions 操作说明](GITHUB-ACTIONS.zh-CN.md)

Actions 手动触发 `CR6606 LEDE without LuCI`，`with_manager=false` 构建 SSH 基线；`true` 包含管理界面。编译成功也不代表已经过设备启动、刷写或网络隔离验收。首次管理先 SSH 设置 root 密码，再重启 tomato-manager 服务，使用 LAN IPv4 HTTPS 地址访问。请勿把未经设备布局确认的实验镜像直接刷入运行中的路由器。

`Manager host checks` 提供主机端及模拟设备 RPC 的浏览器测试；接口真实鉴权和重启持久化仍需路由器验证。已完成/未完成检查以具体 Actions 运行结果与产物 STATUS.txt 为准。
